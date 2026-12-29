// Wagon Chassis mode: the furniture editor's second kind of document. The header switch swaps the furniture being
// edited for the game's wagon chassis (config/vehicles/wagon-chassis.json), with its own undo history; each keeps its
// edits while the other is open. Its own Chassis tab marks surfaces as seats, cargo spots and the walkable bed, and
// moves the invisible attachment points (seats, cargo, wheels, hitch, shafts) the game builds the wagon around.
(() => {
  'use strict';
  const CHASSIS_URL = '../../config/vehicles/wagon-chassis.json';
  const TABS = ['wagon', 'parts', 'io'];
  const el = id => document.getElementById(id);
  let mode = 'furniture', busy = false, reference = null;
  const parked = { furniture: null, wagon: null }; // The document not on screen, with its undo history.

  const park = () => {
    commitUndoHistory('edit');
    return { payload: historyStatePayload(), stack: undoHistory.stack, redo: undoHistory.redoStack, current: undoHistory.current };
  };
  function unpark(doc) {
    clearTimeout(undoHistory.timer);
    restoreHistoryPayload(doc.payload);
    Object.assign(undoHistory, { stack: doc.stack, redoStack: doc.redo, current: doc.current });
    updateHistoryButtons();
  }

  async function openChassis() {
    const response = await fetch(CHASSIS_URL, { cache: 'no-store' });
    if (!response.ok) throw new Error(`${response.status} ${CHASSIS_URL}`);
    const data = await response.json();
    loadData({ ...data, avatar: { ...state.avatar, visible: false } });
    state.id = data.id;
    state.tileBase.visible = false;
    syncControlsFromState();
    rebuildAll();
    frameFurniture();
    resetUndoBaseline();
  }

  // The rest of the wagon, for scale. It sits outside the edited root, so it cannot be picked, moved or exported.
  function showReference(on) {
    if (on && !reference) {
      reference = window.WagonPrototype.buildShowroom(null, window.VehicleDefs.wagon.hitchToAnimal, undefined, { chassis: false });
      reference.name = 'wagonReference';
    }
    if (!reference) return;
    if (on) scene.add(reference); else scene.remove(reference);
  }

  function chrome() {
    const wagon = mode === 'wagon';
    for (const [id, active] of [['modeFurnitureBtn', !wagon], ['modeWagonBtn', wagon]]) {
      el(id).classList.toggle('active', active);
      el(id).setAttribute('aria-pressed', String(active));
    }
    document.querySelectorAll('[data-left-tab]').forEach(tab => tab.classList.toggle('hidden', wagon ? !TABS.includes(tab.dataset.leftTab) : tab.dataset.leftTab === 'wagon'));
    if (window.__hobunjiFoliageFurniture?.root) window.__hobunjiFoliageFurniture.root.visible = !wagon;
    if (!wagon) { showReference(false); arm(null); }
    setEditorMode(wagon ? 'wagon' : 'parts');
    refreshPoints();
    syncRole();
  }

  async function setMode(next) {
    if (busy || next === mode) return;
    busy = true;
    try {
      setEditorMode('parts');
      clearCurrentSelection();
      parked[mode] = park();
      if (next === 'wagon' && !parked.wagon) await openChassis();
      else unpark(parked[next]);
      mode = next;
      chrome();
      log(mode === 'wagon' ? 'Wagon Chassis mode.' : 'Furniture mode.');
    } catch (error) {
      unpark(parked[mode]);
      log(`Could not open the wagon chassis: ${error.message}`, 'error');
    } finally { busy = false; }
  }

  // ── What each piece is to the game ───────────────────────────────
  function syncRole() {
    if (mode !== 'wagon') return;
    const part = state.selectedType === 'part' ? selectedPart() : null;
    for (const id of ['wagonGroupSelect', 'wagonSideSelect', 'wagonFinishCheck']) el(id).disabled = !part;
    el('wagonGroupSelect').value = part?.wagonGroup || (part?.wagonSide ? 'sides' : 'bed');
    el('wagonSideSelect').value = part?.wagonSide || '';
    el('wagonFinishCheck').checked = !!part && part.wagonFinish !== false;
  }
  function writeRole(change) {
    const part = state.selectedType === 'part' ? selectedPart() : null;
    if (!part) return;
    change(part);
    queueUndoHistory('wagon piece');
  }
  el('wagonGroupSelect').onchange = event => writeRole(part => { part.wagonGroup = event.target.value; });
  el('wagonSideSelect').onchange = event => writeRole(part => {
    if (event.target.value) part.wagonSide = event.target.value; else delete part.wagonSide;
  });
  el('wagonFinishCheck').onchange = event => writeRole(part => {
    if (event.target.checked) delete part.wagonFinish; else part.wagonFinish = false;
  });

  // ── Attachment points and the walkable area ──────────────────────
  // Markers live outside the edited root (never exported as geometry) and draw through it.
  const COLORS = { seat: 0x4fd1ff, driver: 0xffd24f, cargo: 0xc08bff, wheel: 0x7dff8a, hitch: 0xff6b6b, shaft: 0xff9f43 };
  const NAMES = { cargo: 'Cargo spot', wheel: 'Wheel pair (other side mirrors)', hitch: 'Hitch hinge', shaft: 'Shaft (sets the gap)' };
  const MARKABLE = { driver: 'a driver seat', seat: 'a passenger seat', cargo: 'a cargo spot', bed: 'the walkable bed floor' };
  const markers = new THREE.Group();
  markers.name = 'wagonAttachmentMarkers';
  let selectedId = null, arming = null;
  const points = () => state.wagonAttachments || [];
  const selected = () => points().find(point => point.id === selectedId) || null;
  const nameOf = point => point.type === 'seat' ? `${point.drives ? 'Driver' : 'Seat'}: ${point.label || point.id}` : point.label || NAMES[point.type] || point.type;
  const markerFor = id => markers.children.find(child => child.userData.pointId === id);

  function shape(point) {
    const color = point.type === 'seat' && point.drives ? COLORS.driver : COLORS[point.type];
    const material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, depthTest: false });
    const group = new THREE.Group();
    const add = (geometry, x = 0, y = 0, z = 0) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(x, y, z);
      mesh.renderOrder = 999;
      group.add(mesh);
      return mesh;
    };
    if (point.type === 'seat') { // A pad, a back and a nose pointing the way the rider faces.
      add(new THREE.BoxGeometry(0.22, 0.03, 0.22), 0, 0.015, 0);
      add(new THREE.BoxGeometry(0.04, 0.24, 0.22), -0.11, 0.13, 0);
      add(new THREE.ConeGeometry(0.05, 0.12, 8), 0.17, 0.03, 0).rotation.z = -Math.PI / 2;
    } else if (point.type === 'cargo') add(new THREE.BoxGeometry(0.3, 0.3, 0.3), 0, 0.15, 0).material = Object.assign(material.clone(), { wireframe: true });
    else if (point.type === 'wheel') add(new THREE.TorusGeometry(window.VehicleDefs.wagon.wheel.radius, 0.015, 6, 28));
    else add(new THREE.SphereGeometry(0.08, 12, 8));
    group.userData.pointId = point.id;
    group.position.set(point.x, point.y, point.z);
    group.rotation.y = (Number(point.yaw) || 0) * Math.PI / 180; // The seat's nose shows which way the sitter faces.
    return group;
  }
  function disposeAll(group) {
    for (const child of [...group.children]) {
      group.remove(child);
      child.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
    }
  }
  let bedPlane = null;
  function drawBed() {
    if (bedPlane) { markers.remove(bedPlane); bedPlane.geometry.dispose(); bedPlane.material.dispose(); bedPlane = null; }
    const area = state.wagonWalkArea;
    if (!area) return;
    bedPlane = new THREE.Mesh(new THREE.PlaneGeometry(Math.max(0.01, area.maxU - area.minU), Math.max(0.01, area.halfW * 2)).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x4fd1ff, transparent: true, opacity: 0.25, depthWrite: false, side: THREE.DoubleSide }));
    bedPlane.position.set((area.minU + area.maxU) / 2, area.top + 0.006, 0);
    markers.add(bedPlane);
  }
  // The wheels, hinge and shafts shown for scale follow the points.
  function redrawReference() {
    if (reference) { window.WagonPrototype.disposeShowroom(reference); reference = null; }
    window.WagonPrototype.setChassis({ parts: [], attachments: points(), walkArea: state.wagonWalkArea });
    showReference(true);
  }

  function refreshPoints() {
    if (transform.object && markers.children.includes(transform.object)) transform.detach();
    disposeAll(markers);
    bedPlane = null;
    if (mode !== 'wagon') { scene.remove(markers); return; }
    scene.add(markers);
    for (const point of points()) markers.add(shape(point));
    drawBed();
    redrawReference();
    if (!selected()) selectedId = null;
    else if (!state.selectedType) transform.attach(markerFor(selectedId));
    syncPanel();
  }

  function syncPanel() {
    const list = el('wagonPointList');
    list.replaceChildren(...points().map(point => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = nameOf(point);
      button.classList.toggle('active', point.id === selectedId);
      button.onclick = () => select(point.id);
      return button;
    }));
    const point = selected(), put = (id, value) => { if (document.activeElement !== el(id)) el(id).value = value; };
    for (const axis of ['X', 'Y', 'Z']) { el(`wagonPoint${axis}`).disabled = !point; put(`wagonPoint${axis}`, point ? point[axis.toLowerCase()] : ''); }
    el('wagonPointLabel').disabled = el('wagonPointDrives').disabled = point?.type !== 'seat';
    put('wagonPointLabel', point?.label || '');
    el('wagonPointYaw').disabled = point?.type !== 'seat';
    put('wagonPointYaw', point?.type === 'seat' ? point.yaw || 0 : '');
    el('wagonPointDrives').checked = !!point?.drives;
    // The rig needs its hitch, its shaft and at least one wheel pair.
    const spareWheel = point?.type === 'wheel' && points().filter(p => p.type === 'wheel').length > 1;
    el('wagonPointDelete').disabled = !point || !(spareWheel || ['seat', 'cargo'].includes(point.type));
    for (const [id, key] of [['wagonBedMinU', 'minU'], ['wagonBedMaxU', 'maxU'], ['wagonBedHalfW', 'halfW'], ['wagonBedTop', 'top']]) put(id, state.wagonWalkArea?.[key] ?? '');
  }

  function select(id) {
    if (state.selectedType) clearCurrentSelection();
    selectedId = id;
    const marker = markerFor(id);
    if (marker) { setTransformMode('translate'); transform.setSpace?.('world'); transform.attach(marker); }
    syncPanel();
  }
  // Keep a moved point on the axes that mean something for it.
  function constrain(point) {
    const round = value => +(+value || 0).toFixed(3);
    point.x = round(point.x); point.y = round(point.y); point.z = round(point.z);
    if (point.type === 'wheel') point.y = window.VehicleDefs.wagon.wheel.radius + 0.05; // The rim stays on the ground.
    if (point.type === 'hitch') point.z = 0;
  }
  function moved() {
    const marker = transform.object, point = marker && points().find(p => p.id === marker.userData.pointId);
    if (!point) return;
    Object.assign(point, { x: marker.position.x, y: marker.position.y, z: marker.position.z });
    constrain(point);
    marker.position.set(point.x, point.y, point.z);
    syncPanel();
  }
  transform.addEventListener?.('objectChange', moved);
  transform.addEventListener?.('dragging-changed', event => { if (!event.value && markers.children.includes(transform.object)) redrawReference(); });

  function changed(label) { queueUndoHistory(label); refreshPoints(); }
  for (const axis of ['X', 'Y', 'Z']) el(`wagonPoint${axis}`).onchange = event => {
    const point = selected();
    if (!point) return;
    point[axis.toLowerCase()] = event.target.value;
    constrain(point);
    changed('move point');
  };
  el('wagonPointLabel').onchange = event => { const point = selected(); if (point) { point.label = event.target.value; changed('seat name'); } };
  el('wagonPointYaw').onchange = event => {
    const point = selected();
    if (!point) return;
    const yaw = Math.round(+event.target.value || 0) % 360;
    if (yaw) point.yaw = yaw; else delete point.yaw;
    changed('seat facing');
  };
  el('wagonAddWheels').onclick = () => {
    const rearmost = points().filter(p => p.type === 'wheel').reduce((last, p) => !last || p.x < last.x ? p : last, null);
    let n = 1;
    while (points().some(point => point.id === `wheel${n}`)) n++;
    const point = { id: `wheel${n}`, type: 'wheel', x: (rearmost?.x ?? 0) - 1, y: 0, z: rearmost?.z ?? 0.76, label: `Wheel pair ${n + 1}` };
    constrain(point);
    state.wagonAttachments = [...points(), point];
    selectedId = point.id;
    clearCurrentSelection();
    changed('add wheel pair');
  };
  el('wagonPointDrives').onchange = event => { const point = selected(); if (point) { point.drives = event.target.checked; changed('seat reins'); } };
  el('wagonPointDelete').onclick = () => {
    state.wagonAttachments = points().filter(point => point.id !== selectedId);
    selectedId = null;
    changed('delete point');
  };
  for (const [id, key] of [['wagonBedMinU', 'minU'], ['wagonBedMaxU', 'maxU'], ['wagonBedHalfW', 'halfW'], ['wagonBedTop', 'top']]) el(id).onchange = event => {
    state.wagonWalkArea = { ...state.wagonWalkArea, [key]: +event.target.value || 0 };
    changed('bed area');
  };

  // ── Marking a surface, and picking markers in the view ───────────
  function arm(kind) {
    arming = kind;
    document.querySelectorAll('[data-wagon-mark]').forEach(button => button.classList.toggle('active', button.dataset.wagonMark === kind));
    el('wagonMarkStatus').textContent = kind ? `Tap the top of a piece to make it ${MARKABLE[kind]}.` : '';
  }
  document.querySelectorAll('[data-wagon-mark]').forEach(button => { button.onclick = () => arm(arming === button.dataset.wagonMark ? null : button.dataset.wagonMark); });

  // `box` is the marked piece's world bounds, `at` where it was tapped.
  function mark(kind, box, at) {
    const round = value => +value.toFixed(3);
    if (kind === 'bed') { // Inside the boards, not on top of them.
      state.wagonWalkArea = { top: round(box.max.y), minU: round(box.min.x + 0.22), maxU: round(box.max.x - 0.22), halfW: round(Math.max(0.05, (box.max.z - box.min.z) / 2 - 0.205)) };
    } else {
      const type = kind === 'cargo' ? 'cargo' : 'seat';
      let n = 1;
      while (points().some(point => point.id === `${type}${n}`)) n++;
      const point = { id: `${type}${n}`, type, x: round(at.x), y: round(box.max.y), z: round(at.z), ...(type === 'seat' ? { label: `Seat ${n}`, drives: kind === 'driver' } : {}) };
      state.wagonAttachments = [...points(), point];
      selectedId = point.id;
    }
    arm(null);
    clearCurrentSelection();
    changed(`mark ${kind}`);
  }

  const raycaster = new THREE.Raycaster();
  renderer.domElement.parentElement.addEventListener('pointerdown', event => {
    if (mode !== 'wagon' || event.target !== renderer.domElement || transform.axis || transformDragging) return;
    const rect = renderer.domElement.getBoundingClientRect();
    raycaster.setFromCamera(new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2), camera);
    if (arming) {
      const hit = raycaster.intersectObjects([...meshes.values()], true)[0];
      const up = hit?.face && hit.face.normal.clone().transformDirection(hit.object.matrixWorld).y > 0.7;
      if (up) mark(arming, new THREE.Box3().setFromObject(hit.object), hit.point);
      else el('wagonMarkStatus').textContent = 'That is not the top of a piece. Tap an upward face.';
    } else {
      const hit = raycaster.intersectObjects(markers.children.filter(child => child !== bedPlane), true)[0];
      if (!hit) return; // An ordinary tap on a piece, or on the gizmo.
      let object = hit.object;
      while (object && !object.userData.pointId) object = object.parent;
      if (object) select(object.userData.pointId);
    }
    event.stopPropagation();
    suppressCanvasSelectionUntil = performance.now() + 350;
  }, true);

  // ── The document itself ──────────────────────────────────────────
  const originalExport = exportData, originalLoad = loadData, originalRebuild = rebuildAll;
  exportData = function exportWagonOrFurniture() {
    const data = originalExport();
    return state.wagonAttachments ? { ...data, attachments: cloneJson(state.wagonAttachments), walkArea: cloneJson(state.wagonWalkArea) } : data;
  };
  loadData = function loadWagonOrFurniture(data) {
    if (Array.isArray(data?.attachments)) { state.wagonAttachments = cloneJson(data.attachments); state.wagonWalkArea = cloneJson(data.walkArea || null); }
    else { delete state.wagonAttachments; delete state.wagonWalkArea; }
    const result = originalLoad(data);
    if (mode === 'wagon') refreshPoints();
    return result;
  };
  rebuildAll = function rebuildWagonOrFurniture() { originalRebuild(); if (mode === 'wagon') refreshPoints(); }; // Undo and redo.

  const originalRefresh = refreshSelectionUI;
  refreshSelectionUI = function refreshWagonSelection() {
    originalRefresh();
    if (mode === 'wagon' && state.selectedType && selectedId) { selectedId = null; syncPanel(); } // A piece took the gizmo.
    syncRole();
  };

  const download_ = el('downloadJsonBtn').onclick;
  el('downloadJsonBtn').onclick = event => {
    if (mode !== 'wagon') return download_.call(el('downloadJsonBtn'), event);
    download('wagon-chassis.json', new Blob([JSON.stringify(exportData(), null, 2) + '\n'], { type: 'application/json' }));
  };
  el('modeFurnitureBtn').onclick = () => setMode('furniture');
  el('modeWagonBtn').onclick = () => setMode('wagon');
  window.HobunjiWagonChassisAuthor = { setMode, get mode() { return mode; } };
})();
