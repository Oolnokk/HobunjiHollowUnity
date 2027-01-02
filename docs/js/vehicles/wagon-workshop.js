// The wagon's 3D editor, laid out like a vehicle mod shop: the wagon and its draft animal stand in an empty timber
// barn, a menu runs down the left, moving through it previews each option on the wagon and choosing it applies it,
// and an orbit camera swings round to the part being worked on. The barn is an ordinary interior-editor map
// (config/maps/map_i_wagon_barn.json) built into a scene of its own; no building in the world leads to it.
// Wagon state and rules stay in wagon-garage.js, the wagon's meshes in wagon-prototype.js.
(() => {
  'use strict';
  const BARN_URL = 'config/maps/map_i_wagon_barn.json';
  let deps = null;
  let barn = null;        // Promise of { scene, center }, built on first use and kept.
  let stage = null;       // The barn once built.
  let ui = null;
  let open = false;
  let wagonId = null;
  let returnPanel = null;
  let stack = [];         // Menu path: [{ id, index }]; the last entry is the page on screen.
  let rows = [];          // Rows of the current page.
  let change = null;      // Previewed, unbought change.
  let previewAnimalId = null;
  let shown = null;       // { key, group } on screen.
  let pending = null;     // { key, group } still being painted.
  let syncTimer = 0;
  let animal = null;
  let lastAt = 0;
  let savedCamera = null;
  let confirmDeleteId = null, confirmOverwriteId = null, currentView = 'wagon'; // Liveries delete/overwrite are two-press confirms, keyed by livery id.
  let covered = null;     // Pixels of the picture's left edge behind the menu; null until measured.

  // Orbit camera. Targets are wagon-local (axle at 0, +X forward); yaw 0 looks back from the front, PI/2 from the right.
  const VIEWS = {
    wagon: { at: [1.0, 0.8, 0], yaw: 0.95, pitch: 0.3, dist: 7.2 },
    animal: { at: [2.4, 0.9, 0], yaw: 1.3, pitch: 0.18, dist: 5.2 },
    sides: { at: [0, 0.8, 0], yaw: 2.2, pitch: 0.32, dist: 4.6 },
    bed: { at: [0, 0.65, 0], yaw: 2.2, pitch: 0.85, dist: 4.2 },
    hull: { at: [0, 0.55, 0], yaw: 1.9, pitch: 0.06, dist: 3.9 },
    wheels: { at: [-0.15, 0.55, 0.7], yaw: 1.6, pitch: 0.12, dist: 3.1 },
    hitch: { at: [1.25, 0.6, 0], yaw: 1.1, pitch: 0.55, dist: 3.2 },
    shafts: { at: [1.9, 0.6, 0], yaw: 1.55, pitch: 0.7, dist: 3.8 },
    front: { at: [0.9, 0.8, 0], yaw: 0.35, pitch: 0.55, dist: 3.6 },
    back: { at: [-0.9, 0.8, 0], yaw: Math.PI, pitch: 0.2, dist: 3.4 },
    left: { at: [0, 0.8, -0.6], yaw: -Math.PI / 2, pitch: 0.18, dist: 3.8 },
    right: { at: [0, 0.8, 0.6], yaw: Math.PI / 2, pitch: 0.18, dist: 3.8 },
  };
  const cam = { x: 0, y: 1, z: 0, yaw: VIEWS.wagon.yaw, pitch: VIEWS.wagon.pitch, dist: VIEWS.wagon.dist };
  const goal = { ...cam };
  let viewName = '';

  const garage = () => window.WagonGarage;
  const wagon = () => garage().get(wagonId);
  const portrait = () => window.matchMedia('(orientation: portrait)').matches; // The menu sits under the picture.
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  // ── Barn ─────────────────────────────────────────────────────────
  async function buildBarn() {
    const THREE = window.THREE, Builder = window.InteriorSceneBuilder;
    const map = await (await fetch(BARN_URL)).json();
    const scene = new THREE.Scene();
    scene.name = 'wagon_workshop';
    scene.background = new THREE.Color(0x120d09);
    const floor = new Set(map.floor.map(([c, r]) => `${c},${r}`));
    const xs = map.floor.map(t => t[0]), zs = map.floor.map(t => t[1]);
    const min = [Math.min(...xs), Math.min(...zs)], max = [Math.max(...xs) + 1, Math.max(...zs) + 1];
    const width = max[0] - min[0], depth = max[1] - min[1];
    const center = { x: (min[0] + max[0]) / 2, z: (min[1] + max[1]) / 2 };
    // One slab for the whole floor, its boards repeating once a tile like the game's per-tile floors.
    const slab = new THREE.BoxGeometry(width, 0.1, depth);
    const uv = slab.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * width / 2, uv.getY(i) * depth / 2);
    const ground = new THREE.Mesh(slab, Builder.buildFloorMaterial(THREE, map.wallStyle, 'assets/'));
    ground.position.set(center.x, -0.05, center.z);
    ground.receiveShadow = true;
    scene.add(ground);
    const panels = Builder.buildWallPanels(floor, new Set(), map.wallHeight);
    const walls = Builder.buildWallGroup(THREE, deps.wallBuilder, panels, map.wallStyle, { logWall: map.logWall || {} });
    deps.markOutline(walls);
    scene.add(walls);
    const roof = window.InteriorCeilings.buildCeilingGroup(THREE, {
      floor, wallHeight: map.wallHeight, ceiling: map.ceiling, wallStyle: map.wallStyle, logWall: map.logWall || {}, texturesBasePath: 'assets/',
    });
    const gableLogs = roof.getObjectByName('InteriorGableLogs');
    if (gableLogs) deps.markOutline(gableLogs);
    scene.add(roof);
    scene.add(new THREE.HemisphereLight(0xfff0d8, 0x8a6a4c, 1.1));
    // One warm light from each diagonal, so no wall of the barn falls into shadow.
    for (const [dx, dz, strength] of [[1, 1, 0.55], [-1, -1, 0.4]]) {
      const light = new THREE.DirectionalLight(0xfff1d6, strength);
      light.position.set(center.x + dx * 6, 8, center.z + dz * 6);
      light.target.position.set(center.x, 0, center.z);
      scene.add(light, light.target);
    }
    return { scene, center, halfWidth: width / 2, halfDepth: depth / 2, wallHeight: map.wallHeight };
  }

  // ── Showroom wagon and animal ────────────────────────────────────
  const origin = () => ({ x: stage.center.x - 0.8, z: stage.center.z });

  function releaseAnimal() {
    if (animal) deps.despawnCreature(animal);
    animal = null;
  }
  function makeAnimal(owned) {
    releaseAnimal();
    if (!owned) return;
    const grid = Array.from({ length: 40 }, () => Array.from({ length: 40 }, () => ({ type: 'grass' })));
    animal = deps.makeCreatureEntity(owned.kind, 20 * deps.TILE, 20 * deps.TILE, {
      genotype: owned.genotype ? structuredClone(owned.genotype) : null, state: 'idle', stableRole: 'mount',
      scene: stage.scene, grid, cols: 40, rows: 40, areaId: 'wagon-workshop',
    });
    if (animal?._ringHud) animal._ringHud.visible = false;
  }
  function placeAnimal(lead) {
    const group = animal?.avatarRef?.group;
    if (!group) return;
    const at = origin();
    const x = at.x + window.VehicleDefs.wagon.hitchToAxle + lead;
    group.position.set(x, animal.groundLift ?? animal.halfHeight, at.z);
    group.rotation.set(0, Math.PI / 2, 0); // Side on to the wagon, facing +X.
    group.visible = true;
    animal.groundShadow?.position.set(x, 0.01, at.z);
  }
  const leadOf = () => Math.max(0.7, (animal?.visualModelWidth || 2) * 0.42); // As wagon-prototype.js harnesses it.

  function removeModel() {
    dropPending();
    if (shown) window.WagonPrototype.disposeShowroom(shown.group);
    shown = null;
  }
  // A repainted wagon is built off screen and swapped in once its patterns are ready, so the old one stays up
  // meanwhile instead of flashing back to bare wood.
  function dropPending() {
    if (pending) window.WagonPrototype.disposeShowroom(pending.group);
    pending = null;
    ui?.busy.classList.remove('on');
  }
  function show(next) {
    if (shown) window.WagonPrototype.disposeShowroom(shown.group);
    stage.scene.add(next.group);
    shown = next;
  }
  function buildNext(key, preview, lead, radius) {
    dropPending();
    const group = window.WagonPrototype.buildShowroom(preview, lead, radius);
    const at = origin();
    group.position.set(at.x, 0, at.z);
    const settled = [];
    group.traverse(o => { if (o.userData?.patternSettled) settled.push(o.userData.patternSettled); });
    const next = { key, group };
    if (!shown) { show(next); return; } // Nothing to keep up yet: watch it being painted.
    pending = next;
    if (settled.length) ui.busy.classList.add('on');
    Promise.all(settled).then(() => {
      if (pending !== next) return; // Superseded or closed.
      pending = null;
      ui.busy.classList.remove('on');
      show(next);
    });
  }
  // Scrolling down a list should not paint every row on the way.
  function syncSoon() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncModel, 180);
  }
  // Rebuilds only what the previewed state actually changed.
  function syncModel() {
    clearTimeout(syncTimer);
    if (!open || !stage) return;
    const record = wagon();
    if (!record) { close(); return; }
    const preview = garage().preview(record, change);
    const owned = (previewAnimalId !== null
      ? garage().candidates().find(entry => entry.id === previewAnimalId)
      : garage().animalFor(record)) || null;
    if ((animal?.workshopId || null) !== (owned?.id || null)) {
      makeAnimal(owned);
      if (animal) animal.workshopId = owned.id;
    }
    const lead = animal ? leadOf() : window.VehicleDefs.wagon.hitchToAnimal;
    const radius = window.WagonPrototype.wheelRadius(animal);
    const key = JSON.stringify([preview.finish, preview.paint, preview.overpass, lead, radius]);
    if (shown?.key === key) dropPending(); // Back to what is already up.
    else if (pending?.key !== key) buildNext(key, preview, lead, radius);
    placeAnimal(lead);
  }

  // ── Menu ─────────────────────────────────────────────────────────
  const ownedDyes = () => { window.DyeSystem?.ensureCollection?.(); return window.DyeSystem?.getCatalog?.().filter(dye => window.DyeSystem.owns(dye.id)) || []; };
  const dyeLabel = id => garage().dye(id)?.label || id;
  const patterns = () => window.PatternLibrary?.listAvailable?.() || [];
  const patternLabel = id => patterns().find(entry => entry.id === id)?.label || 'Current pattern';
  const partLabel = id => [...garage().PARTS, ...garage().SIDES].find(entry => entry.id === id)?.label || id;

  // Every page is derived from the saved wagon, so it is always current after a purchase or a rename elsewhere.
  function page(id) {
    const record = wagon();
    const [kind, a, b] = id.split(':');
    if (kind === 'root') {
      const harnessed = garage().animalFor(record);
      return {
        title: 'Categories', view: 'wagon', rows: [
          ...(garage().list().length > 1 ? [{ label: 'Wagon', value: record.name, to: 'wagons', help: 'Pick which of your wagons to work on.' }] : []),
          { label: 'Draft Animal', value: harnessed?.name || 'None', to: 'animals', view: 'animal', help: 'Any Large mount can stand between the shafts.' },
          { label: 'Liveries', value: `${window.WagonLiveries.count()} / ${window.WagonLiveries.MAX_SLOTS}`, to: 'liveries', help: 'Saved finish-and-paint presets from your own collection. The wagon’s manually edited look is its current livery.' },
          ...garage().PARTS.map(part => ({ label: part.label, to: `part:${part.id}`, view: part.id, help: 'Varnish or paint it, or add a painted pattern.' })),
          { label: 'Overpass Patterns', to: 'sides', view: 'right', help: 'Patterns painted on the four outer sides.' },
          { label: 'Upgrades', value: `${window.WagonUpgrades?.appliedIds(record).length || 0} installed`, to: 'upgrades', view: 'wagon', help: 'Blueprint upgrades: cargo, handling, speed, jump, plating.' },
        ],
      };
    }
    if (kind === 'upgrades') {
      const U = window.WagonUpgrades, known = garage().knownBlueprints(), applied = new Set(U.appliedIds(record));
      const itemLabel = key => key === 'gold' ? 'ganang'
        : key.replace(/^(bar|ore)_/, '').replace(/([a-z])([A-Z])/g, '$1-$2')
          .replace(/^./, c => c.toUpperCase()) + (key.startsWith('bar_') ? ' bars' : ' ore');
      return { title: 'Upgrades', view: 'wagon', rows: U.CATALOG.map(entry => {
        const cost = U.costFor(entry.id, record);
        const costText = Object.entries(cost).map(([k, v]) => `${v.toLocaleString()} ${itemLabel(k)}`).join(', ');
        const desc = U.describeUpgrade(entry.id, record);
        return { label: `${entry.label} (Tier ${entry.tier + 1})`, installed: applied.has(entry.id),
          value: applied.has(entry.id) ? 'Installed' : known.has(entry.id) ? costText : 'Blueprint not learned',
          help: applied.has(entry.id) ? `${desc} Already installed on this wagon.`
            : known.has(entry.id) ? `${desc} Install for ${costText} (gold rises +100% of the original price per other tier ${entry.tier + 1} upgrade already on this wagon; materials fixed).`
            : `${desc} Blueprint not learned on this farm yet — read it from your Pack or choose this row while carrying it. Installing would cost ${costText}.`,
          apply: () => applied.has(entry.id) ? { ok: false, message: 'Already installed.' }
            : known.has(entry.id) ? garage().applyUpgrade(wagonId, entry.id)
            : garage().readBlueprint(U.blueprintKey(entry.id)) };
      }) };
    }
    if (kind === 'wagons') {
      return {
        title: 'Wagon', view: 'wagon', rows: garage().list().map(entry => ({
          label: entry.name, installed: entry.id === wagonId, help: 'Work on this wagon.',
          apply: () => { wagonId = entry.id; return { ok: true }; },
        })),
      };
    }
    if (kind === 'animals') {
      const current = garage().animalFor(record)?.id || '';
      const taken = new Map(garage().list().filter(other => other.id !== wagonId && other.livestockId).map(other => [other.livestockId, other.name]));
      return {
        title: 'Draft Animal', view: 'animal', rows: [
          { label: 'No animal', installed: !current, animalId: '', help: 'Leave the shafts empty.', apply: () => garage().assign(wagonId, null) },
          ...garage().candidates().map(entry => ({
            label: entry.name, value: garage().draftOf(entry).label, installed: current === entry.id, animalId: entry.id,
            help: taken.has(entry.id) ? `Currently pulling ${taken.get(entry.id)}; choosing it moves it here.` : 'Put this animal between the shafts.',
            apply: () => garage().assign(wagonId, entry.id),
          })),
        ],
        empty: 'No Large mounts among your livestock yet.',
      };
    }
    if (kind === 'liveries') {
      const collection = window.WagonLiveries.collection();
      const full = window.WagonLiveries.firstFreeSlot(collection) < 0;
      const manage = garage().canManage();
      return {
        title: 'Liveries', view: 'wagon', rows: [
          { label: 'Current livery', installed: true, help: 'The finish and paint edited by hand on this wagon. Saving a livery copies this look; it does not change it.' },
          { label: 'Save current as livery…', action: true, value: full ? 'Full' : '',
            help: !manage ? 'Only the farm’s owner (or a granted farmhand) can copy this wagon’s look into a collection.'
              : full ? `You already have ${window.WagonLiveries.MAX_SLOTS} liveries. Overwrite or delete one first.` : 'Save this wagon’s current finish and paint to your collection.',
            apply: () => manage ? window.WagonLiveries.saveCurrent(record) : { ok: false, message: 'Only the farm’s owner (or a granted farmhand) can copy this wagon’s look.' } },
          ...collection.slots.map((livery, slot) => livery ? {
            label: livery.name, to: `livery:${slot}`, change: { livery },
            swatch: window.WagonLiveries.swatches(livery, dyeId => garage().dye(dyeId)?.hex)[0],
            help: `Preview “${livery.name}” on this wagon.`,
          } : { label: `Empty slot ${slot + 1}`, help: 'Save the current livery to fill this slot.' }),
        ],
      };
    }
    if (kind === 'livery') {
      const slot = Number(a);
      const livery = window.WagonLiveries.collection().slots[slot];
      if (!livery) return { title: 'Livery', view: 'wagon', rows: [{ label: 'That livery is gone.', help: 'Go back to the liveries list.' }] };
      const manage = garage().canManage();
      // CRUD resolves the slot by livery id at press time, so a stale row
      // can never edit whatever later moved into its slot.
      const slotOf = () => window.WagonLiveries.collection().slots.findIndex(entry => entry?.id === livery.id);
      const gone = { ok: false, message: 'That livery is gone.' };
      return {
        title: livery.name, view: 'wagon', rows: [
          { label: 'Apply as current livery', change: { livery }, help: 'Make this the wagon’s own finish and paint (permanent, owner/farmhand only). From the reins it can also be worn temporarily.',
            apply: () => { const result = garage().applyLivery(wagonId, livery); return result.ok ? { ok: true, message: `“${livery.name}” is now the current livery.` } : result; } },
          { label: confirmOverwriteId === livery.id ? 'Press again to overwrite' : 'Overwrite with current livery', action: true,
            help: manage ? 'Replace this saved look with the wagon’s current finish and paint.' : 'Only the farm’s owner (or a granted farmhand) can copy this wagon’s look into a collection.',
            apply: () => {
              if (!manage) return { ok: false, message: 'Only the farm’s owner (or a granted farmhand) can copy this wagon’s look.' };
              if (confirmOverwriteId !== livery.id) { confirmOverwriteId = livery.id; return { ok: true, message: `Overwrite “${livery.name}” with the current livery? Choose again to confirm.` }; }
              confirmOverwriteId = null;
              const at = slotOf(); return at < 0 ? gone : window.WagonLiveries.overwrite(at, record);
            } },
          { label: 'Rename…', action: true, help: 'Rename this livery in your collection.',
            apply: () => { const name = window.prompt?.('Livery name', livery.name); if (name == null) return { ok: true }; const at = slotOf(); return at < 0 ? gone : window.WagonLiveries.rename(at, name); } },
          { label: 'Duplicate', action: true, help: 'Copy this livery into a free slot.',
            apply: () => { const at = slotOf(); return at < 0 ? gone : window.WagonLiveries.duplicate(at); } },
          { label: confirmDeleteId === livery.id ? 'Press again to delete' : 'Delete', action: true, help: 'Remove this livery from your collection.',
            apply: () => { if (confirmDeleteId !== livery.id) { confirmDeleteId = livery.id; return { ok: true, message: `Delete “${livery.name}”? Choose Delete again to confirm.` }; } confirmDeleteId = null; const at = slotOf(); return at < 0 ? gone : window.WagonLiveries.remove(at); } },
        ],
      };
    }
    if (kind === 'sides') {
      return {
        title: 'Overpass Patterns', view: 'right', rows: garage().SIDES.map(side => ({
          label: side.label, value: record.overpass?.[side.id] ? patternLabel(record.overpass[side.id].patternId) : 'None',
          to: `decal:overpass:${side.id}`, view: side.id, help: 'Painted over the outer boards of this side.',
        })),
      };
    }
    if (kind === 'part') {
      return {
        title: partLabel(a), view: a, rows: [
          { label: 'Wood Finish', value: record.finish?.[a] ? dyeLabel(record.finish[a]) : 'Bare timber', to: `finish:${a}`, help: 'A varnish or one of your paint dyes.' },
          { label: 'Painted Pattern', value: record.paint?.[a] ? patternLabel(record.paint[a].patternId) : 'None', to: `decal:paint:${a}`, help: 'A pattern from your collection.' },
        ],
      };
    }
    if (kind === 'finish') {
      const current = record.finish?.[a] || '';
      const option = (dyeId, label, group) => ({
        label, value: group, paletteId: dyeId, installed: current === dyeId, change: { field: 'finish', key: a, dyeId: dyeId || null },
        swatch: dyeId ? garage().dye(dyeId)?.hex : '#8a5a32', help: `${label} on the ${partLabel(a).toLowerCase()}.`,
        apply: () => garage().setFinish(wagonId, a, dyeId || null),
      });
      const owned = ownedDyes();
      const list = [option('', 'Bare timber'),
        ...owned.filter(dye => dye.group === 'varnish').map(dye => option(dye.id, dye.label, 'Varnish')),
        ...owned.filter(dye => dye.group !== 'varnish').map(dye => option(dye.id, dye.label, 'Paint'))];
      // A shade another player applied stays listed, so the list shows what is really on the wagon.
      if (current && !owned.some(dye => dye.id === current)) list.push(option(current, dyeLabel(current), 'On this wagon'));
      return { title: `${partLabel(a)} · Finish`, view: a, rows: list };
    }
    // decal:<paint|overpass>:<part or side>, and its ink:<field>:<key>.
    const current = record[a]?.[b];
    const decal = choice => ({ field: a, key: b, choice });
    if (kind === 'decal') {
      const list = patterns().map(entry => ({ id: entry.id, label: entry.label }));
      if (current && !list.some(entry => entry.id === current.patternId)) list.push({ id: current.patternId, label: 'Current pattern' });
      return {
        title: `${partLabel(b)} · Pattern`, view: b, rows: [
          ...(current ? [
            { label: 'Ink Colour', value: current.dyeId ? dyeLabel(current.dyeId) : 'Dark ink', to: `ink:${a}:${b}`, help: 'The colour the pattern is painted in.' },
            { label: 'Pattern Size', value: sizeLabel(current.size || 1), to: `size:${a}:${b}`, help: 'How large the motif is painted.' },
            { label: 'Randomize Framing', action: true, help: 'Crop and turn the motif a different way. Take it again for another.', apply: () => randomizeFraming(a, b) },
            { label: 'Reset Framing', action: true, help: 'Back to the pattern as it was drawn.', apply: () => garage().setDecal(wagonId, a, b, { patternId: current.patternId, pattern: null }) },
          ] : []),
          { label: current ? 'Edit in Pattern Editor' : 'Draw a New Pattern', action: true, help: 'Open the pattern editor.', apply: () => openPatternEditor(a, b) },
          { label: 'Choose Pattern', value: current ? patternLabel(current.patternId) : 'None', action:true, help:'Open the pattern gallery.',
            palette:{kind:'pattern',title:'Choose painted pattern', rows:[
              {label:'None',paletteId:'',installed:!current,change:decal(null),apply:()=>garage().setDecal(wagonId,a,b,null)},
              ...list.map(entry=>({label:entry.label,paletteId:entry.id,installed:current?.patternId===entry.id,
                getPattern:()=>current?.patternId===entry.id && current.pattern || window.PatternLibrary?.getById?.(entry.id),
                change:decal({patternId:entry.id}),apply:()=>garage().setDecal(wagonId,a,b,{patternId:entry.id})})),
            ]} },

        ],
      };
    }
    if (kind === 'size') {
      return {
        title: `${partLabel(b)} · Size`, view: b, rows: SIZES.map(size => ({
          label: sizeLabel(size), installed: (current?.size || 1) === size, change: decal({ patternId: current?.patternId, size }),
          help: `Paint the motif at ${sizeLabel(size)} its usual size.`,
          apply: () => garage().setDecal(wagonId, a, b, { patternId: current?.patternId, size }),
        })),
      };
    }
    const ink = (dyeId, label) => ({
      label, paletteId: dyeId, installed: (current?.dyeId || '') === dyeId, swatch: dyeId ? garage().dye(dyeId)?.hex : '#2a2018',
      change: decal({ patternId: current?.patternId, dyeId: dyeId || null }), help: `Paint the pattern in ${label.toLowerCase()}.`,
      apply: () => garage().setDecal(wagonId, a, b, { patternId: current?.patternId, dyeId: dyeId || null }),
    });
    const owned = ownedDyes();
    const inks = [ink('', 'Dark ink'), ...owned.map(dye => ink(dye.id, dye.label))];
    if (current?.dyeId && !owned.some(dye => dye.id === current.dyeId)) inks.push(ink(current.dyeId, dyeLabel(current.dyeId)));
    return { title: `${partLabel(b)} · Ink`, view: b, rows: inks };
  }

  // ── Pattern options ──────────────────────────────────────────────
  const SIZES = [0.5, 0.75, 1, 1.5, 2, 3];
  const sizeLabel = size => `${size}×`;
  const rerollers = new Map(); // One per painted surface and motif, so repeated rolls never keep shrinking the crop.
  function randomizeFraming(field, key) {
    const current = wagon()[field]?.[key];
    const pattern = current && (current.pattern || window.FurniturePatternSurfaces.resolvePattern({ patternId: current.patternId }));
    if (!pattern) return { ok: false, message: 'That pattern cannot be reframed.' };
    const id = `${wagonId}:${field}:${key}:${current.patternId}`;
    if (!rerollers.has(id)) rerollers.set(id, window.PatternQuickControls.createFrameReroller());
    return garage().setDecal(wagonId, field, key, { patternId: current.patternId, pattern: rerollers.get(id)(pattern) });
  }
  const editorOpen = () => !!document.querySelector('.pa-overlay') || !!window.GameChoicePalette?.isOpen();
  function openPatternEditor(field, key) {
    const surfaces = window.FurniturePatternSurfaces, id = wagonId, current = wagon()[field]?.[key];
    const library = window.PatternLibrary;
    const preview = {
      mode: 'cloth', scale: 0.5, patternId: current?.patternId,
      palette: ['#8a5a32', (current?.dyeId && garage().dye(current.dyeId)?.hex) || '#2a2018'],
    };
    const fail = error => { console.warn('[WagonWorkshop] pattern editor:', error); ui.help.textContent = 'The pattern editor could not open.'; };
    Promise.resolve(current ? surfaces.editablePattern({ patternId: current.patternId, pattern: current.pattern }) : undefined).then(initialPattern => {
      if (!open || wagonId !== id) return;
      window.PatternAuthoring.openEditor({
        title: `${partLabel(key)} pattern`, initialPattern,
        library: library ? {
          list: () => library.listAvailable(), get: entry => library.getById(entry),
          save: (label, data) => library.saveToLibrary(label, data), remove: entry => library.removeSaved(entry),
        } : null,
        renderPreview: pattern => surfaces.renderTile(preview, pattern),
        onSave: (data, libraryId) => surfaces.editablePattern({ pattern: data }).then(pattern => {
          const result = garage().setDecal(id, field, key, { patternId: libraryId || 'custom', pattern });
          render();
          if (result.ok === false) ui.help.textContent = result.message;
        }).catch(fail),
      });
    }).catch(fail);
    return { ok: true };
  }

  function setView(name) {
    if (name === viewName || !VIEWS[name] || !stage) return;
    viewName = name;
    const view = VIEWS[name], at = origin();
    goal.x = at.x + view.at[0]; goal.y = view.at[1]; goal.z = at.z + view.at[2];
    goal.pitch = view.pitch; goal.dist = view.dist;
    goal.yaw = cam.yaw + Math.atan2(Math.sin(view.yaw - cam.yaw), Math.cos(view.yaw - cam.yaw)); // The short way round.
  }

  // Draft animal is cosmetic for stats (upgrades own speed/handling); a stable
  // mount in the shafts still earns mount XP. Show that instead of stat bars.
  function renderStats() {
    const record = wagon();
    const harnessed = record && garage().animalFor(record);
    ui.stats.replaceChildren(el('div', 'ww-stats-title', harnessed ? harnessed.name || 'Draft animal' : 'No draft animal'),
      el('div', 'ww-stats-note', 'Draft animal is cosmetic — wagon upgrades set speed and handling. A stable mount between the shafts still earns mount XP.'));
  }

  function highlight(index) {
    const row = rows[index];
    if (!row) return;
    stack[stack.length - 1].index = index;
    ui.list.querySelectorAll('.ww-row').forEach((node, i) => node.classList.toggle('current', i === index));
    ui.count.textContent = `${index + 1} / ${rows.length}`;
    ui.help.textContent = row.help || '';
    change = row.change || null;
    previewAnimalId = row.animalId !== undefined ? row.animalId : null;
    setView(row.view || currentView);
    renderStats(row.stats);
    syncSoon();
  }

  function choose(index) {
    const row = rows[index];
    if (!row) return;
    stack[stack.length - 1].index = index;
    const picker = window.GameChoicePalette;
    const dyePage = row.to && /^(finish|ink):/.test(row.to) ? page(row.to) : null;
    if (picker && (dyePage || row.palette)) {
      const config = dyePage ? {kind:'dye',title:dyePage.title,rows:dyePage.rows} : row.palette;
      const id = wagonId, pageId = stack[stack.length-1].id; // A closed/replaced workshop never applies a stale picker action.
      const valid = () => open && wagonId===id && stack[stack.length-1]?.id===pageId;
      const entries = () => config.kind==='dye'
        ? picker.dyeEntries(config.rows.filter(option=>option.paletteId).map(option=>option.paletteId),
            config.rows.filter(option=>option.paletteId==='').map(option=>({id:'',label:option.label,hex:option.swatch,group:'Default'})))
        : config.rows.map(option=>({id:option.paletteId,label:option.label,pattern:option.getPattern?.()}));
      const selected=config.rows.find(option=>option.installed);
      picker.open({title:config.title,kind:config.kind,entries,selectedId:selected?.paletteId,currentLabel:selected?.label,currentHex:selected?.swatch,valid,
        onPreview:entry=>{if(valid()){change=config.rows.find(option=>option.paletteId===entry.id)?.change || null;syncSoon();}},
        onCancel:()=>{if(valid()){change=null;syncSoon();}},
        onApply:entry=>{if(!valid())return;const result=config.rows.find(option=>option.paletteId===entry.id)?.apply?.();change=null;render();if(result?.message)ui.help.textContent=result.message;}
      });
      return;
    }
    if (row.to) { stack.push({ id: row.to, index: null }); render(); return; } // A list opens on what is fitted.
    const result = row.apply?.() || { ok: true };
    change = null; previewAnimalId = null;
    render();
    if (result.message) ui.help.textContent = result.message;
  }

  function back() {
    confirmDeleteId = null; confirmOverwriteId = null;
    if (stack.length <= 1) { close(); return; }
    stack.pop();
    render();
  }

  function render() {
    if (!open) return;
    if (!wagon()) { close(); return; }
    const at = stack[stack.length - 1];
    const view = page(at.id);
    currentView = view.view;
    rows = view.rows;
    at.index ??= Math.max(0, rows.findIndex(row => row.installed));
    ui.banner.textContent = wagon().name + (window.WagonPrototype?.tempLiveryFor?.(wagonId) ? ' · temporary livery worn in the world' : '');
    ui.title.textContent = view.title;
    ui.backButton.textContent = stack.length > 1 ? 'Back' : 'Leave';
    const restoreFocusIndex = Math.max(0, Math.min(at.index, rows.length - 1));
    covered = null;
    ui.list.replaceChildren(...rows.map((row, index) => {
      const button = el('button', 'ww-row');
      button.type = 'button';
      if (index === restoreFocusIndex) button.setAttribute('data-ctrl-default', '');
      if (row.swatch) { const swatch = el('i', 'ww-swatch'); swatch.style.background = row.swatch; button.append(swatch); }
      button.append(el('span', 'ww-label', row.label));
      if (row.value) button.append(el('span', 'ww-value', row.value));
      button.append(el('span', 'ww-mark', row.installed ? '✓' : row.to || row.palette ? '›' : ''));
      // A finger has no hover, so its first tap previews a row and the second one takes it.
      let previewTap = false;
      button.addEventListener('pointerdown', event => { previewTap = event.pointerType === 'touch' && !row.to && !row.action && stack[stack.length - 1].index !== index; });
      button.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse') highlight(index); });
      button.addEventListener('focus', () => highlight(index));
      button.addEventListener('click', () => { const only = previewTap; previewTap = false; if (only) highlight(index); else choose(index); });
      return button;
    }));
    if (!rows.length || (view.empty && rows.length === 1)) ui.list.append(el('div', 'ww-empty', view.empty || 'Nothing here yet.'));
    highlight(restoreFocusIndex);
    const current = ui.list.querySelectorAll('.ww-row')[restoreFocusIndex];
    current?.focus({ preventScroll: true });
    current?.scrollIntoView({ block: 'nearest' });
  }

  // ── Screen ───────────────────────────────────────────────────────
  function ensureUi() {
    if (ui) return;
    const root = el('div');
    root.id = 'wagonWorkshop';
    root.setAttribute('data-ctrl-panel', '');
    root.setAttribute('data-ctrl-modal', '');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'Wagon workshop');
    const drag = el('div', 'ww-drag');
    const menu = el('div', 'ww-menu');
    const header = el('div', 'ww-header');
    const banner = el('div', 'ww-banner');
    const backButton = el('button', 'mp-ctrl-btn ww-back');
    backButton.type = 'button';
    backButton.setAttribute('data-ctrl-cancel', '');
    backButton.addEventListener('click', back);
    header.append(el('div', 'ww-shop', '🛞 Wagon Workshop'), banner, backButton);
    const bar = el('div', 'ww-bar-title');
    const title = el('span'), count = el('span');
    bar.append(title, count);
    const list = el('div', 'ww-list');
    list.setAttribute('data-ctrl-scroll', '');
    list.setAttribute('data-ctrl-transparent', '');
    const help = el('div', 'ww-help');
    const busy = el('div', 'ww-busy', 'Painting…');
    menu.append(header, bar, list, busy, help);
    const stats = el('div', 'ww-stats');
    root.append(drag, menu, stats);
    document.body.append(root);
    ui = { root, menu, banner, title, count, list, help, busy, stats, backButton };
    bindCamera(drag);
  }

  // Drag to look round, wheel or pinch to move in and out.
  function bindCamera(surface) {
    const pointers = new Map();
    let pinch = 0;
    const zoom = factor => { goal.dist = Math.max(2.4, Math.min(11, goal.dist * factor)); };
    const spread = () => { const [a, b] = [...pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
    surface.addEventListener('pointerdown', event => {
      surface.setPointerCapture?.(event.pointerId);
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size === 2) pinch = spread();
    });
    surface.addEventListener('pointermove', event => {
      const last = pointers.get(event.pointerId);
      if (!last) return;
      const dx = event.clientX - last.x, dy = event.clientY - last.y;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size > 1) {
        const next = spread();
        if (next > 0 && pinch > 0) zoom(pinch / next);
        pinch = next;
        return;
      }
      goal.yaw += dx * 0.008;
      goal.pitch = Math.max(0.03, Math.min(1.2, goal.pitch + dy * 0.006));
    });
    for (const type of ['pointerup', 'pointercancel']) surface.addEventListener(type, event => pointers.delete(event.pointerId));
    surface.addEventListener('wheel', event => { event.preventDefault(); zoom(Math.exp(event.deltaY * 0.001)); }, { passive: false });
  }

  // Arrows and Enter are ControllerUI's; this adds back and keeps game hotkeys from acting behind the barn.
  function onKey(event) {
    if (!open || editorOpen()) return; // The pattern editor has its own keys, typing included.
    event.stopImmediatePropagation();
    if (event.key === 'Escape' || event.key === 'Backspace') { event.preventDefault(); if (!event.repeat) back(); }
  }

  // ── Open / close / draw ──────────────────────────────────────────
  async function openWorkshop(id, options = {}) {
    if (open) return false;
    if (!garage()?.get(id)) return false;
    ensureUi();
    deps.closeMenu();
    open = true;
    confirmDeleteId = null; confirmOverwriteId = null;
    wagonId = id;
    returnPanel = options.returnPanel || null;
    stack = [{ id: 'root', index: 0 }];
    change = null; previewAnimalId = null; viewName = '';
    deps.holdPlayer();
    ui.root.classList.add('open', 'loading');
    document.body.classList.add('wagon-workshop-open');
    try {
      stage = await (barn ||= buildBarn());
    } catch (error) {
      barn = null;
      console.warn('[WagonWorkshop] the barn could not be built', error);
      deps.showToast('The wagon workshop could not be opened.', false);
      close();
      return false;
    }
    if (!open) return false;
    ui.root.classList.remove('loading');
    const { camera } = deps;
    savedCamera = { fov: camera.fov, near: camera.near, far: camera.far, position: camera.position.clone(), quaternion: camera.quaternion.clone() };
    lastAt = 0;
    render();
    Object.assign(cam, goal);
    return true;
  }

  function close() {
    if (!open) return;
    open = false;
    confirmDeleteId = null; confirmOverwriteId = null;
    removeModel();
    releaseAnimal();
    const { camera } = deps;
    if (savedCamera) {
      camera.clearViewOffset();
      camera.fov = savedCamera.fov; camera.near = savedCamera.near; camera.far = savedCamera.far;
      camera.position.copy(savedCamera.position);
      camera.quaternion.copy(savedCamera.quaternion);
      camera.updateProjectionMatrix();
      savedCamera = null;
    }
    ui.root.classList.remove('open', 'loading');
    document.body.classList.remove('wagon-workshop-open');
    deps.closeMenu(); // Releases the hold.
    if (returnPanel) deps.openMenu(returnPanel);
  }

  // game.js calls this in place of the world render while the workshop is open.
  function renderStage(now) {
    if (!open || !stage || !savedCamera) return;
    const dt = lastAt ? Math.min(0.1, (now - lastAt) / 1000) : 0.016;
    lastAt = now;
    const ease = 1 - Math.exp(-6 * dt);
    for (const key of ['x', 'y', 'z', 'yaw', 'pitch', 'dist']) cam[key] += (goal[key] - cam[key]) * ease;
    const { camera, renderer } = deps;
    const flat = Math.cos(cam.pitch) * cam.dist;
    camera.position.set(cam.x + Math.cos(cam.yaw) * flat, cam.y + Math.sin(cam.pitch) * cam.dist, cam.z + Math.sin(cam.yaw) * flat);
    camera.lookAt(cam.x, cam.y, cam.z);
    const canvas = renderer.domElement, w = canvas.clientWidth || 1, h = canvas.clientHeight || 1;
    camera.fov = 46;
    camera.near = 0.1; camera.far = 200;
    camera.aspect = w / h;
    // Centre the wagon in the part of the picture the menu leaves free.
    if (covered === null) covered = Math.max(0, ui.menu.getBoundingClientRect().right - canvas.getBoundingClientRect().left);
    camera.setViewOffset(w, h, portrait() ? 0 : -covered / 2, 0, w, h);
    if (animal) {
      deps.updateCreatureAnimFrame(animal, dt, false); // Its coat finishes composing a few frames after it appears.
      if (animal._ringHud) animal._ringHud.visible = false;
    }
    deps.renderScene(stage.scene);
  }

  function init(injected) {
    deps = injected;
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', () => { covered = null; });
  }

  window.WagonWorkshop = {
    init, open: openWorkshop, close, render: renderStage,
    get isOpen() { return open; },
    debugSnapshot: () => ({ open, wagonId, page: stack.at(-1)?.id || null, rows: rows.map(row => row.label), change, camera: { ...cam }, animal: animal?.creatureKey || null }),
  };
})();
