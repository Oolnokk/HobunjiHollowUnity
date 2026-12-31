// Messenger Bird Coop: a fixed farm fitting like the Shipping Box (every farm has one; it can be moved, never removed).
// Its mesh is config/furniture-authored/messengerCoop.json (the jail partition shrunk into a cage). The coop's messages
// A pingdort sits on the perch beam, its authored shoulder grip pinned to the beam's top, looking about like a
// shoulder pet (without the inward/outward flip), curled by the same perched deformation. The coop's messages
// are for later uses; today it reaches Taku'a: pick a recipient (compact portrait list), expand them, Hire, then the
// tabbed work panel (Farmwork / Mining, add more in WORK_TABS). Ledger and mining live in js/work-budget.js; who has
// arrived in town is js/newcomer-arrival.js. The panel also opens from Taku'a's command wheel.
// Styled like the main menu (#menuPanel / .mp-tab), with the Relations tab's portrait rows.
(() => {
  'use strict';
  if (window.MessengerCoop) return;

  const ID = 'messenger_coop';
  const FURNITURE_KEY = 'messengerCoop';
  const OLD_DEFAULT_TILE = rows => ({ col: 6, row: rows - 3 }); // Saves that never moved it from here follow the new default.
  const DEFAULT_TILE = () => deps.houseFront?.() || OLD_DEFAULT_TILE(deps.rows()); // By the front door, like a mailbox.
  const PAYMENTS = [50, 200, 500];
  let deps = null;
  let coop = null;
  let panel = null;
  const BIRD = 'pingdort';
  const PERCH_PART = 'coop_perch';
  const BIRD_WIDTH = 0.48, BIRD_ASPECT = 1000 / 1617; // Native pingdort card (js/pingdort-registration.js PRESENTATION).

  // Puts the bird's shoulderGrip rig point exactly on top of the authored perch beam.
  async function seatBird(built, data) {
    const THREE = window.THREE;
    const beam = data.parts.find(part => part.id === PERCH_PART)?.transform;
    const grip = window.HOBUNJI_ATTACHMENT_RIG_PROFILES?.creatures?.[BIRD]?.anchors?.shoulderGrip?.position;
    if (!beam || !grip || !window.PNGPlaneAvatar?.buildAnimalPlaneAvatarModel) return;
    const authored = window.CreatureGeneticsRender?.headRigForKind?.(BIRD) || undefined;
    const headRig = window.PingdortRegistration.shoulderHeadRig(authored); // Same deformable skin a shoulder pet gets.
    const sprite = await window.PingdortRegistration.perchedSpriteUrl(window.PingdortRegistration.MESSENGER_COAT_HEX); // Brown messenger coat.
    const avatarRef = window.PNGPlaneAvatar.buildAnimalPlaneAvatarModel(THREE, sprite, {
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
    const old = OLD_DEFAULT_TILE(deps.rows());
    const moved = Array.isArray(saved) && !(saved[0] === old.col && saved[1] === old.row);
    const wanted = moved ? { col: saved[0], row: saved[1] } : DEFAULT_TILE();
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

  // Who can be sent a message. Each option opens something; add recipients and options here.
  const RECIPIENTS = [{
    id: 'takua_ao_hakaru',
    name: () => deps.getNpcName?.('takua_ao_hakaru') || budget().HIRED_NAME,
    available: () => window.NewcomerArrival?.introduced?.() !== false,
    note: () => budget().isHired(budget().HIRED_ID) ? 'Looking for work' : 'Family',
    options: () => [{ id: 'hire', label: budget().isHired(budget().HIRED_ID) ? '🪙 Hire' : '🧰 Assign work', run: () => { view = 'work'; } }],
  }];
  // The work panel's tabs. `locked` returns why a tab cannot be opened yet, or '' when it can.
  const WORK_TABS = [
    { id: 'farm', label: '🌱 Farmwork', locked: () => '', html: farmHtml },
    { id: 'mine', label: '⛏ Mining', locked: () => budget().mineFloors().length ? '' : 'Build your first mine ladder to unlock mining.', html: miningHtml },
  ];

  let view = 'list', expanded = null, recipient = null, tab = 'farm';
  const portraits = new Map(); // npc id -> chathead data URL ('' while rendering).

  const CSS = `
    #messengerCoopPanel{position:fixed;inset:0;z-index:18000;display:none;align-items:center;justify-content:center;padding:12px;
      background:var(--game-ui-backdrop,rgba(0,0,0,.18));backdrop-filter:blur(1.5px);font-family:var(--gameplay-font-family,'DM Mono',monospace);
      color:var(--text,#f0ffe6);text-shadow:var(--game-ui-text-outline,0 1px 2px #000)}
    #messengerCoopPanel section{width:min(430px,96vw);max-height:88vh;display:flex;flex-direction:column;overflow:hidden;
      background:var(--game-ui-surface,rgba(8,18,13,.42));border:1px solid var(--game-ui-line-bright,rgba(255,255,255,.22));
      border-radius:var(--r,14px);box-shadow:var(--game-ui-shadow,0 10px 34px rgba(0,0,0,.3));backdrop-filter:blur(8px)}
    #messengerCoopPanel header{display:flex;align-items:center;gap:6px;padding:4px 8px;min-height:34px;
      background:rgba(255,255,255,.025);border-bottom:1px solid var(--border,rgba(255,255,255,.13))}
    #messengerCoopPanel h2{margin:0;flex:1;font-size:11px;font-weight:400;letter-spacing:.05em;text-transform:uppercase;color:var(--accent,#f9e28a)}
    #messengerCoopPanel button,#messengerCoopPanel select{font:inherit;font-size:11px;color:inherit;text-shadow:inherit;cursor:pointer;
      background:rgba(255,255,255,.05);border:1px solid var(--border,rgba(255,255,255,.13));border-radius:8px;padding:5px 9px}
    #messengerCoopPanel select{background:rgba(8,18,13,.85)}
    #messengerCoopPanel .mc-body{padding:6px 8px;overflow:auto;min-height:0;font-size:11px}
    #messengerCoopPanel .mc-tabs{display:flex;overflow-x:auto;flex-shrink:0;border-bottom:1px solid var(--border,rgba(255,255,255,.13))}
    #messengerCoopPanel .mc-tabs button{background:none;border:0;border-bottom:2px solid transparent;border-radius:0;white-space:nowrap;
      text-transform:uppercase;letter-spacing:.05em;font-size:10px;color:var(--muted,#8aad8f);padding:7px 10px}
    #messengerCoopPanel .mc-tabs button[aria-selected="true"]{color:var(--accent,#f9e28a);border-bottom-color:var(--accent,#f9e28a)}
    #messengerCoopPanel .mc-tabs button[aria-disabled="true"]{opacity:.45}
    #messengerCoopPanel .mc-person{display:flex;align-items:center;gap:6px;width:100%;text-align:left;padding:3px 5px;margin-bottom:2px}
    #messengerCoopPanel .mc-face{width:26px;height:26px;border-radius:50%;object-fit:cover;flex-shrink:0;display:grid;place-items:center;background:rgba(255,255,255,.06)}
    #messengerCoopPanel .mc-person b{flex:1;font-weight:400;font-size:12px}
    #messengerCoopPanel small,#messengerCoopPanel .mc-muted{color:var(--muted,#8aad8f);font-size:10px}
    #messengerCoopPanel .mc-options{display:flex;flex-wrap:wrap;gap:4px;margin:0 0 4px 37px}
    #messengerCoopPanel p{margin:5px 0}`;

  function ensurePanel() {
    if (panel) return panel;
    panel = document.createElement('div');
    panel.id = 'messengerCoopPanel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('data-ctrl-panel', '');
    panel.innerHTML = `<style>${CSS}</style><section><header><button data-coop="list" data-back aria-label="Back to recipients">‹</button><h2></h2><button data-ctrl-cancel data-close aria-label="Close">✕</button></header><div class="mc-tabs" role="tablist" data-ctrl-tabs></div><div class="mc-body"></div></section>`;
    panel.addEventListener('click', event => {
      if (event.target === panel || event.target.closest?.('[data-close]')) return close();
      const button = event.target.closest?.('[data-coop]');
      if (button) act(...button.dataset.coop.split(':'));
    });
    panel.addEventListener('change', () => {
      const floorSelect = panel.querySelector('[data-coop-floor]');
      if (!floorSelect) return;
      budget().setMining(Number(floorSelect.value) || 0, Number(panel.querySelector('[data-coop-perday]')?.value) || undefined);
      render();
    });
    document.body.appendChild(panel);
    return panel;
  }

  function act(action, value) {
    if (action === 'list') { view = 'list'; recipient = null; }
    else if (action === 'order') {
      const result = window.TradeBarrels.accept(value);
      if (result.ok) close(); // The barrel is on its way: let them see it land.
      return report(result);
    }
    else if (action === 'person') expanded = expanded === value ? null : value;
    else if (action === 'option') {
      const entry = RECIPIENTS.find(item => item.id === expanded);
      const option = entry?.options().find(item => item.id === value);
      if (option && entry.available()) { recipient = entry.id; tab = 'farm'; option.run(); }
    } else if (action === 'tab') {
      const next = WORK_TABS.find(item => item.id === value);
      if (!next) return;
      const why = next.locked();
      if (why) return report({ ok: false, message: why });
      tab = value;
    } else if (action === 'pay') report(budget().deposit(Number(value)));
    else if (action === 'back') report(budget().withdraw());
    else if (action === 'jobs') {
      if (!window.FarmworkUI?.canOpen?.()) return report({ ok: false, message: 'Pay some wages first, then assign jobs from your farm.' });
      close(); window.FarmworkUI.open();
      return;
    }
    render();
  }

  const report = result => deps.showToast?.(result.message, result.ok);

  // Same chathead renderer as the Relations tab; re-renders the list once the portrait is ready.
  function faceHtml(id) {
    const cached = portraits.get(id);
    if (cached) return `<img class="mc-face" src="${cached}" alt="">`;
    const profile = deps.getNpcProfile?.(id);
    if (cached === undefined && profile && window.AmbientDialogue?.renderChatheadImage) {
      portraits.set(id, '');
      const canvas = document.createElement('canvas');
      canvas.width = 64; canvas.height = 64;
      window.AmbientDialogue.renderChatheadImage(canvas, profile, { seatId: id })
        .then(ok => { if (ok) { portraits.set(id, canvas.toDataURL()); render(); } else portraits.delete(id); })
        .catch(() => portraits.delete(id));
    }
    return '<span class="mc-face" role="img" aria-label="">💬</span>';
  }

  function listHtml() {
    const people = RECIPIENTS.filter(entry => entry.available());
    const orders = window.TradeBarrels?.coopHtml?.() || ''; // Barrels asked for by letter can only be accepted from here.
    if (!people.length) return orders || '<p class="mc-muted">There is nobody to send word to yet.</p>';
    return orders + people.map(entry => {
      const open = expanded === entry.id;
      return `<button class="mc-person" data-coop="person:${entry.id}" aria-expanded="${open}">${faceHtml(entry.id)}<b>${esc(entry.name())}</b><small>${esc(entry.note())}</small><small>${open ? '▾' : '▸'}</small></button>`
        + (open ? `<div class="mc-options">${entry.options().map(option => `<button data-coop="option:${option.id}">${esc(option.label)}</button>`).join('')}</div>` : '');
    }).join('');
  }

  // Wages pay for every kind of work, so both tabs start with them. Married to him, there are none.
  function wagesHtml() {
    const work = budget(), name = esc(work.HIRED_NAME);
    if (!work.isHired(work.HIRED_ID)) return `<p>${name} is family now. No wages needed.</p><p>Work points: ${work.remaining(work.HIRED_ID)}/${work.capacity(work.HIRED_ID)} (from meals).</p>`;
    return `<p><b>Wages: ${work.purse()}g</b></p>
      <p>${PAYMENTS.map(gold => `<button data-coop="pay:${gold}">Pay ${gold}g</button>`).join(' ')} <button data-coop="back">Take back</button></p>
      <p class="mc-muted">Paid per finished job (${work.GOLD_PER_POINT}g a work point), from this deposit only. Unspent wages keep until you take them back.</p>`;
  }

  function farmHtml() {
    return `${wagesHtml()}<p><button data-coop="jobs">🌱 Assign farm jobs</button></p>
      <p class="mc-muted">Add him to a plot, livestock or a processor. He takes each job as it turns up, such as a crop the morning it ripens (07:00–20:00).</p>`;
  }

  function miningHtml() {
    const work = budget(), hired = work.isHired(work.HIRED_ID);
    const floors = work.mineFloors(), mining = work.mining();
    return `${wagesHtml()}
      <p><label>Floor <select data-coop-floor><option value="0">Not mining</option>${floors.map(floor => `<option value="${floor}" ${mining?.floor === floor ? 'selected' : ''}>Floor ${floor}</option>`).join('')}</select></label>
      <label>Loads a day <select data-coop-perday>${work.MINE_PER_DAY.map(count => `<option value="${count}" ${(mining?.perDay || work.MINE_PER_DAY[1]) === count ? 'selected' : ''}>${count}</option>`).join('')}</select></label></p>
      <p class="mc-muted">${hired ? work.costOf('mine') * work.GOLD_PER_POINT + 'g' : work.costOf('mine') + ' work points'} a load of ore from that floor, including its upgrade ore. At most one load an hour, between farm jobs. It goes straight to your Pack.</p>`;
  }

  function render() {
    if (!panel || panel.style.display === 'none') return;
    const person = view === 'work' ? RECIPIENTS.find(entry => entry.id === recipient && entry.available()) : null;
    if (!person) view = 'list';
    let active = WORK_TABS.find(item => item.id === tab);
    if (!active || active.locked()) active = WORK_TABS[0];
    tab = active.id;
    panel.querySelector('h2').textContent = person ? person.name() : '🕊️ Send Word';
    panel.querySelector('[data-back]').style.display = person ? '' : 'none';
    const tabs = panel.querySelector('.mc-tabs');
    tabs.style.display = person ? 'flex' : 'none';
    tabs.innerHTML = person ? WORK_TABS.map(item => {
      const why = item.locked();
      return `<button role="tab" data-coop="tab:${item.id}" aria-selected="${item.id === tab}" aria-disabled="${!!why}" title="${esc(why)}">${item.label}${why ? ' 🔒' : ''}</button>`;
    }).join('') : '';
    panel.querySelector('.mc-body').innerHTML = person ? active.html() : listHtml();
  }

  function open(options) {
    view = 'list'; recipient = null;
    expanded = options?.recipient || null;
    ensurePanel().style.display = 'flex';
    document.exitPointerLock?.();
    render();
  }
  function close() { if (panel) panel.style.display = 'none'; }

  function commandOptionsFor(walker) {
    const work = budget();
    if (!work || walker?.rec?.id !== work.HIRED_ID) return [];
    const run = () => open({ recipient: work.HIRED_ID });
    return [work.isHired(work.HIRED_ID) ? { id: 'hire', icon: '🪙', label: 'Hire', run } : { id: 'hire', icon: '🧰', label: 'Work', run }];
  }

  const debugSnapshot = () => coop ? { tile: position(), mesh: coop.mesh, bird: perched?.avatarRef?.group || null } : null; // Headless/dev inspection of the fitting and its perched bird.
  window.MessengerCoop = { init, restore, move, position, piece, open, close, commandOptionsFor, debugSnapshot };
})();
