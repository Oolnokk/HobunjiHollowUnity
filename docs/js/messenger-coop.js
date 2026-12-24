// Messenger Bird Coop: a fixed farm fitting like the Shipping Box (every farm has one; it can be moved, never removed).
// Its mesh is config/furniture-authored/messengerCoop.json (the jail partition shrunk into a cage). The coop's messages
// A pingdort sits on the perch beam, its authored shoulder grip pinned to the beam's top, looking about like a
// shoulder pet (without the inward/outward flip), curled by the same perched deformation. The coop's messages
// are for later uses; today it pays Taku'a: deposit wages, set his mining order, and send him to farm work
// (ledger and mining live in js/work-budget.js). The panel also opens from Taku'a's command wheel.
(() => {
  'use strict';
  if (window.MessengerCoop) return;

  const ID = 'messenger_coop';
  const FURNITURE_KEY = 'messengerCoop';
  const DEFAULT_TILE = col => ({ col: 6, row: col - 3 }); // Beside the Shipping and Supply Boxes.
  const PAYMENTS = [50, 200, 500];
  let deps = null;
  let coop = null;
  let panel = null;
  const BIRD = 'pingdort';
  const PERCH_PART = 'coop_perch';
  const BIRD_WIDTH = 0.48, BIRD_ASPECT = 1000 / 1617; // Native pingdort card (js/pingdort-registration.js PRESENTATION).

  // Puts the bird's shoulderGrip rig point exactly on top of the authored perch beam.
  function seatBird(built, data) {
    const THREE = window.THREE;
    const beam = data.parts.find(part => part.id === PERCH_PART)?.transform;
    const grip = window.HOBUNJI_ATTACHMENT_RIG_PROFILES?.creatures?.[BIRD]?.anchors?.shoulderGrip?.position;
    if (!beam || !grip || !window.PNGPlaneAvatar?.buildAnimalPlaneAvatarModel) return;
    const authored = window.CreatureGeneticsRender?.headRigForKind?.(BIRD) || undefined;
    const headRig = window.PingdortRegistration.shoulderHeadRig(authored); // Same deformable skin a shoulder pet gets.
    const avatarRef = window.PNGPlaneAvatar.buildAnimalPlaneAvatarModel(THREE, window.PingdortRegistration.SPRITES.perched, {
      name: 'messenger_coop_pingdort', creatureId: BIRD, modelWidth: BIRD_WIDTH, modelHeight: BIRD_WIDTH * BIRD_ASPECT,
      headRig,
    });
    const bird = avatarRef.group;
    window.CreatureGenetics.applyCreatureBillboardScale(bird, window.CreatureGenetics.creatureSizeScale(BIRD, 'small')); // Shoulder-pet size.
    bird.rotation.y = -Math.PI / 2; // Side view toward the coop's front, across the beam.
    const offset = new THREE.Vector3(grip.x, grip.y, grip.z).multiply(bird.scale).applyQuaternion(bird.quaternion);
    bird.position.set(beam.x, beam.y + beam.sy / 2, beam.z).sub(offset);
    window.PngPlaneOutlineOccluder?.markPngPlane?.(bird);
    built.add(bird);
    perched = { avatarRef };
    // Perched deformation: the shoulder pet's flight-rig curl (js/flying-shoulder-rest.js), applied to this bird too.
    window.PingdortRegistration.attachShoulderRest({ avatarRef, stableRole: 'shoulderPet', creatureKey: BIRD }, avatarRef, headRig);
  }

  let perched = null; // The pingdort, once seated.
  function animateBird({ deltaMs }) {
    if (perched && deps.getCurrentArea?.() === 'farm') deps.observeAsShoulderPet?.(perched, Math.min(0.1, deltaMs / 1000));
  }

  const budget = () => window.WorkBudget;
  const esc = value => String(value ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

  function init(injected) {
    deps = injected || {};
    window.RuntimeFrameScheduler?.register?.('messenger-coop-bird', animateBird, { owner: 'MessengerCoop', description: 'Head movement of the pingdort perched in the coop.' });
  }

  function makeMesh() {
    const THREE = window.THREE;
    const group = new THREE.Group(); // Stands in while the authored cage loads, and stays if that fails.
    group.name = 'messenger_coop';
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.9, 0.7), new THREE.MeshLambertMaterial({ color: 0x8b6540 }));
    box.position.y = 0.45;
    group.add(box);
    window.AuthoredFurniture?.load?.(FURNITURE_KEY).then(data => {
      if (!data) return;
      const built = window.AuthoredFurniture.buildGroup(data, '#8b6540');
      if (!built.children.length) return;
      group.remove(box); box.geometry.dispose(); box.material.dispose();
      group.add(built);
      seatBird(built, data);
    });
    return group;
  }

  function build() {
    const object = {
      id: ID, type: ID, col: 0, row: 0, label: '🕊️ Messenger Bird Coop', blocksMovement: true, mesh: makeMesh(),
      getButtons: () => [{ icon: '🕊️', label: 'Send Word', action: 'obj_open_coop', style: 'primary', allowed: true }],
      onAction(action) {
        if (action !== 'obj_open_coop') return { ok: false, message: 'Unknown action.' };
        open();
        return { ok: true, message: 'Opened the Messenger Bird Coop.' };
      },
      moveTo(col, row) { put(col, row); },
    };
    deps.scene.add(object.mesh);
    return object;
  }

  function put(col, row) {
    const key = coop.col + ',' + coop.row;
    if (deps.worldObjects.get(key) === coop) deps.worldObjects.delete(key);
    coop.col = col; coop.row = row;
    coop.mesh.position.set(col + 0.5, deps.tileSurfaceY(deps.TileType.GRASS), row + 0.5);
    deps.worldObjects.set(col + ',' + row, coop);
  }

  const free = (col, row) => window.FarmBuildings?.canPlaceAt
    ? window.FarmBuildings.canPlaceAt(col, row, 1, 1, ID)
    : !deps.worldObjects.has(col + ',' + row) || deps.worldObjects.get(col + ',' + row) === coop;
  // The saved tile, else the default; anything built there since pushes the coop to the nearest free tile.
  function nearestFree(col, row) {
    for (let ring = 0; ring <= 12; ring++) {
      for (let dr = -ring; dr <= ring; dr++) for (let dc = -ring; dc <= ring; dc++) {
        if (Math.max(Math.abs(dc), Math.abs(dr)) === ring && free(col + dc, row + dr)) return { col: col + dc, row: row + dr };
      }
    }
    return { col, row };
  }

  // Called once a world's farm layout has been applied, so occupancy is final.
  function restore(saved) {
    if (!deps) return;
    if (!coop) coop = build();
    const fallback = DEFAULT_TILE(deps.rows());
    const wanted = Array.isArray(saved) ? { col: saved[0], row: saved[1] } : fallback;
    const tile = nearestFree(wanted.col, wanted.row);
    put(tile.col, tile.row);
  }

  function move(col, row) {
    if (!coop || !Number.isInteger(col) || !Number.isInteger(row) || !free(col, row)) return { ok: false, message: 'Cannot move the coop there.' };
    put(col, row);
    deps.saveLayout?.();
    return { ok: true, message: 'Messenger Bird Coop moved.' };
  }

  const position = () => coop ? [coop.col, coop.row] : null;
  const piece = () => coop ? { id: ID, kind: 'coop', col: coop.col, row: coop.row, w: 1, h: 1, label: coop.label } : null;

  function ensurePanel() {
    if (panel) return panel;
    panel = document.createElement('div');
    panel.id = 'messengerCoopPanel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('data-ctrl-panel', '');
    panel.style.cssText = 'position:fixed;inset:0;z-index:18000;background:rgba(8,10,13,.82);display:none;align-items:center;justify-content:center;padding:18px;font:14px system-ui;color:#eee';
    panel.innerHTML = '<style>#messengerCoopPanel button,#messengerCoopPanel select{font:inherit;color:#eee;background:#3a3f45;border:1px solid #777;border-radius:8px;padding:7px 11px;margin:0 2px 4px 0;cursor:pointer}</style><section style="width:min(520px,96vw);max-height:88vh;overflow:auto;background:#24272b;border:2px solid #8b6540;border-radius:12px;padding:18px;box-shadow:0 18px 60px #000"><div style="display:flex;align-items:center;gap:12px"><h2 style="margin:0;flex:1">🕊️ Messenger Bird Coop</h2><button data-ctrl-cancel data-close style="font-size:20px">Close</button></div><div data-body></div></section>';
    panel.addEventListener('click', event => {
      if (event.target === panel || event.target.closest?.('[data-close]')) return close();
      const button = event.target.closest?.('[data-coop]');
      if (!button) return;
      const [action, value] = button.dataset.coop.split(':');
      if (action === 'pay') report(budget().deposit(Number(value)));
      else if (action === 'back') report(budget().withdraw());
      else if (action === 'jobs') {
        if (!window.FarmworkUI?.canOpen?.()) return report({ ok: false, message: 'Pay some wages first, then assign jobs from your farm.' });
        close(); window.FarmworkUI.open();
        return;
      }
      render();
    });
    panel.addEventListener('change', () => {
      const floor = Number(panel.querySelector('[data-coop-floor]')?.value) || 0;
      budget().setMining(floor, Number(panel.querySelector('[data-coop-perday]')?.value) || undefined);
      render();
    });
    document.body.appendChild(panel);
    return panel;
  }

  const report = result => deps.showToast?.(result.message, result.ok);

  function render() {
    if (!panel || panel.style.display === 'none') return;
    const work = budget(), name = esc(work.HIRED_NAME), body = panel.querySelector('[data-body]');
    const hired = work.isHired(work.HIRED_ID); // Married to him: no wages, mining spends his work points.
    const floors = work.mineFloors(), mining = work.mining();
    const wages = `
      <h3>${name}'s wages: ${work.purse()}g</h3>
      <p style="opacity:.75">He is paid per finished job (${work.GOLD_PER_POINT}g a work point), from this deposit only. Unspent wages keep until you take them back.</p>
      <p>${PAYMENTS.map(gold => `<button data-coop="pay:${gold}">Pay ${gold}g</button>`).join(' ')} <button data-coop="back">Take back</button></p>
      <p><button data-coop="jobs">🌱 Assign farm jobs</button></p>
      <p style="opacity:.75">Add him to a plot, livestock or a processor. He waits on his wages and takes each job as it turns up, such as a crop the morning it ripens (07:00–20:00).</p>`;
    const family = `<p>${name} is family now — assign him from Farmwork. No wages needed.</p>
      <p>Work points: ${work.remaining(work.HIRED_ID)}/${work.capacity(work.HIRED_ID)} (from meals).</p>`;
    body.innerHTML = `
      ${hired ? wages : family}
      <h3>⛏ Mining</h3>
      ${floors.length ? `<p><label>Floor <select data-coop-floor><option value="0">Not mining</option>${floors.map(floor => `<option value="${floor}" ${mining?.floor === floor ? 'selected' : ''}>Floor ${floor}</option>`).join('')}</select></label>
      <label>Loads a day <select data-coop-perday>${work.MINE_PER_DAY.map(count => `<option value="${count}" ${(mining?.perDay || work.MINE_PER_DAY[1]) === count ? 'selected' : ''}>${count}</option>`).join('')}</select></label></p>
      <p style="opacity:.75">${hired ? work.costOf('mine') * work.GOLD_PER_POINT + 'g' : work.costOf('mine') + ' work points'} a load of random ore, at most one load an hour, between farm jobs. It goes straight to your Pack.</p>`
      : '<p style="opacity:.75">Build a mine ladder first: he only works floors your ladders reach.</p>'}`;
  }

  function open() {
    ensurePanel().style.display = 'flex';
    document.exitPointerLock?.();
    render();
  }
  function close() { if (panel) panel.style.display = 'none'; }

  function commandOptionsFor(walker) {
    const work = budget();
    if (!work || walker?.rec?.id !== work.HIRED_ID) return [];
    return [work.isHired(work.HIRED_ID) ? { id: 'hire', icon: '🪙', label: 'Hire', run: open } : { id: 'hire', icon: '⛏', label: 'Mining', run: open }];
  }

  const debugSnapshot = () => coop ? { tile: position(), mesh: coop.mesh, bird: perched?.avatarRef?.group || null } : null; // Headless/dev inspection of the fitting and its perched bird.
  window.MessengerCoop = { init, restore, move, position, piece, open, close, commandOptionsFor, debugSnapshot };
})();
