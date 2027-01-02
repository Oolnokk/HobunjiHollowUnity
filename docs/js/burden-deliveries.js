// Deliveries: carry a burden from A to B and be paid for it.
//
// Two halves. DELIVERY POINTS are named places with a big gold circle on the road beside them; the circle shows only
// while the player has something for that point, and takes it from their arms, their back or their wagon's bed.
// The DELIVERY QUEST is the reusable quest type on top:
//
//   BurdenDeliveries.start({
//     id: 'tea_for_the_chief', title: 'Tea for the Chief', desc: '...', from: 'Garanki Gabu',
//     pointId: 'omgurkuChief',                 // see POINTS
//     need: 3,                                 // burdens to bring (default 1); each one adds to the count
//     cargo: { label: 'Tea Chest', area: 'town', x: 30.5, z: 20.5 },  // where they are waiting (kind defaults to a crate)
//     reward: { gold: 250, items: { stone: 5 } },
//   });
//
// It lives in the ordinary quest store as progress.kind 'delivery', so it shows in the Quest Log by itself. The cargo
// is saved with the farm (js/persistent-burdens.js) and cannot be lost. onComplete(id, fn) runs story code afterwards.
// Other systems with their own books (trade barrels) add a source instead: registerSource({ id, match, deliver, list }).
(() => {
  'use strict';
  if (window.BurdenDeliveries) return;
  const RADIUS = 1.5;            // Three tiles across.
  const WAGON_REACH = 2.1;       // The cart is long: any cargo spot or either end this close counts as driven in.
  const TICK_S = 0.15;
  const CARGO_KIND = 'deliveryCrate';
  const ROAD_POINT = (zoneId, anchor) => () => {
    const layout = deps.layout(zoneId), at = layout && window.WildernessRoads?.anchors?.(layout)?.[anchor];
    return at ? { area: zoneId, x: at.col + 0.5, z: at.row + 0.5 } : null;
  };
  // The great camps move with the seasons; the road always runs up to whichever ground the chief holds.
  const CHIEF_POINT = tribe => () => {
    const zoneId = window.TribeCamps?.get?.(tribe)?.chiefZoneId?.();
    return zoneId ? ROAD_POINT(zoneId, 'chiefCamp')() : null;
  };
  const points = new Map([
    ['omgurkuChief', { label: 'Omgurku Chief Camp', resolve: CHIEF_POINT('omgurku') }],
    ['porakanekiChief', { label: 'Porakaneki Chief Camp', resolve: CHIEF_POINT('porakaneki') }],
    ['ikmcDepotA', { label: 'IKMC Harugasirri Depot A', resolve: ROAD_POINT('map_northern_cliffs', 'ikmcDepotA') }],
    ['slagothimPost', { label: 'Slagothim Trading Post', resolve: ROAD_POINT('map_southern_cloud_forest', 'slagothimPost') }],
  ]);
  const sources = new Map(), completions = new Map();
  let deps = null, clock = 0, rings = [], ringScene = null, busy = false, refusedAt = 0;
  const debug = { delivered: 0, last: null, lastError: null };

  const store = () => window.QuestProgressStore;
  const saved = () => window.PersistentBurdens;
  const where = pointId => {
    const point = points.get(pointId);
    try { return point?.resolve?.() || null; } catch (error) { debug.lastError = String(error); return null; }
  };
  const label = pointId => points.get(pointId)?.label || pointId;
  function directions(pointId) {
    const at = where(pointId), zone = at && deps.areaLabel(at.area);
    return zone ? `${label(pointId)}, ${zone}` : label(pointId);
  }

  // ── The quest type ───────────────────────────────────────────────────
  const tagFor = id => 'quest:' + id;
  function questFor(record) {
    if (!record?.tag?.startsWith('quest:')) return null;
    const id = record.tag.slice(6), state = store()?.getState?.(id);
    return state?.status === 'available' && state.progress?.kind === 'delivery' ? { id, ...state.progress } : null;
  }
  function start({ id, title, desc = '', from = '', pointId, need = 1, cargo = null, reward = {} }) {
    if (!id || !title || !points.has(pointId) || !store()?.setStatus || store().getState(id).status !== 'not_started') return false;
    const count = Math.max(1, Math.floor(Number(need) || 1));
    if (!store().setStatus(id, 'available', { kind: 'delivery', title, desc, from, pointId, need: count, done: 0,
      reward: { gold: Math.max(0, Math.floor(Number(reward.gold) || 0)), items: { ...reward.items } } })) return false;
    if (cargo) for (let i = 0; i < count; i++) {
      saved().create({ kind: cargo.kind || CARGO_KIND, tag: tagFor(id), label: cargo.label || 'Delivery Crate', data: { ...cargo.data },
        area: cargo.area, x: cargo.x + (i % 3) * 0.9, z: cargo.z + Math.floor(i / 3) * 0.9 }, { save: i === count - 1 });
    }
    return true;
  }
  function deliverQuest(record) {
    const quest = questFor(record);
    if (!quest) return null;
    const done = quest.done + 1, finished = done >= quest.need;
    const inventory = deps.inventory, before = { gold: inventory.gold }, items = finished ? quest.reward?.items || {} : {};
    for (const key of Object.keys(items)) before[key] = inventory[key];
    if (finished) {
      inventory.gold = (Number(inventory.gold) || 0) + (quest.reward?.gold || 0);
      for (const [key, count] of Object.entries(items)) inventory[key] = (Number(inventory[key]) || 0) + count;
    }
    if (!store().setStatus(quest.id, finished ? 'completed' : 'available', { done })) {
      for (const [key, count] of Object.entries(before)) if (count === undefined) delete inventory[key]; else inventory[key] = count;
      return { ok: false, message: 'Could not save the delivery. It is still with you.' };
    }
    saved().remove(record.id);
    deps.refreshInventory();
    if (finished) try { completions.get(quest.id)?.(quest); } catch (error) { console.warn('[deliveries] completion handler failed', error); }
    const gold = quest.reward?.gold ? ` You are paid ${quest.reward.gold}g.` : '';
    return { ok: true, message: finished ? `${quest.title}: delivered.${gold}` : `${quest.title}: ${done}/${quest.need} delivered.` };
  }

  // Which delivery a burden belongs to, whoever keeps the books: { pointId, deliver(), blocked? } or null.
  function deliveryFor(record) {
    const quest = questFor(record);
    if (quest) return { pointId: quest.pointId, deliver: () => deliverQuest(record) };
    for (const source of sources.values()) {
      const match = source.match(record);
      if (match) return { ...match, deliver: () => source.deliver(record) };
    }
    return null;
  }

  // ── What the player has with them ────────────────────────────────────
  // [{ record, delivery, spots: [{x, z, reach}] }]: in the arms or on the back (the player's own spot), or in the bed.
  function carried() {
    const out = [], api = window.Shattercasks, player = deps.playerTile();
    const add = (payloadId, spots) => {
      const record = payloadId && saved()?.get?.(payloadId), delivery = record && deliveryFor(record);
      if (delivery) out.push({ record, delivery, spots });
    };
    add(api?.heldBurdenInfo?.()?.payloadId, [{ ...player, reach: RADIUS }]);
    add(api?.backCarriedInfo?.()?.payloadId, [{ ...player, reach: RADIUS }]);
    const cargo = window.WagonPrototype?.cargoEntries?.() || [];
    if (cargo.length) {
      const wagon = window.WagonPrototype.location;
      const ends = wagon ? [{ x: wagon.x, z: wagon.z, reach: WAGON_REACH }, { x: wagon.axleX, z: wagon.axleZ, reach: WAGON_REACH }] : [];
      for (const entry of cargo) add(entry.burden.payloadId, [...ends, { x: entry.x, z: entry.z, reach: WAGON_REACH }]);
    }
    return out;
  }

  // ── The circles ──────────────────────────────────────────────────────
  let ringMaterial = null;
  function showRings(wanted, scene) {
    if (scene !== ringScene) clearRings();
    ringScene = scene;
    rings = rings.filter(ring => {
      const at = wanted.get(ring.pointId);
      if (at && at.x === ring.x && at.z === ring.z) return true;
      ring.mesh.removeFromParent(); ring.mesh.geometry.dispose();
      return false;
    });
    for (const [pointId, at] of wanted) {
      if (rings.some(ring => ring.pointId === pointId)) continue;
      const THREE = window.THREE;
      ringMaterial ||= new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.65, side: THREE.DoubleSide, depthWrite: false });
      const mesh = new THREE.Mesh(new THREE.BufferGeometry(), ringMaterial);
      mesh.name = 'delivery_circle_' + pointId;
      window.EnvironmentSurfaceMicroPlateau?.bindGroundProjection?.(mesh);
      mesh.position.set(at.x, 0, at.z);
      window.TransitionMarkers.drape(mesh, deps.groundY, { inner: RADIUS * 0.82, outer: RADIUS, segments: 48 }); // The map-swap ring, three tiles wide.
      mesh.position.y += 0.07; // Clear of the paving, which stands a little above the walked surface.
      scene.add(mesh);
      rings.push({ pointId, mesh, x: at.x, z: at.z });
    }
  }
  function clearRings() {
    for (const ring of rings) { ring.mesh.removeFromParent(); ring.mesh.geometry.dispose(); }
    rings = [];
  }

  function tick({ deltaMs }) {
    clock += deltaMs / 1000;
    if (clock < TICK_S || !deps?.ready?.()) return;
    clock = 0;
    const load = carried(), here = deps.getArea(), wanted = new Map();
    for (const { delivery } of load) {
      if (wanted.has(delivery.pointId)) continue;
      const at = where(delivery.pointId);
      if (at?.area === here) wanted.set(delivery.pointId, at);
    }
    if (wanted.size || rings.length) showRings(wanted, deps.getScene());
    if (!wanted.size || busy || deps.playerDown?.()) return;
    for (const { record, delivery, spots } of load) {
      const at = wanted.get(delivery.pointId);
      if (!at || !spots.some(spot => Math.hypot(spot.x - at.x, spot.z - at.z) <= spot.reach)) continue;
      if (delivery.blocked) { // In the circle, but not ready to hand over.
        if (performance.now() - refusedAt > 6000) deps.showToast(delivery.blocked, false);
        refusedAt = performance.now();
        continue;
      }
      busy = true;
      try {
        const result = delivery.deliver();
        if (result?.ok) { debug.delivered++; debug.last = record.id; }
        if (result?.message && (result.ok || performance.now() - refusedAt > 3000)) deps.showToast(result.message, !!result.ok);
        if (!result?.ok) refusedAt = performance.now();
      } catch (error) { debug.lastError = String(error?.stack || error); }
      finally { busy = false; }
    }
  }

  // Wilderness map and waypoint list: where each burden in hand is wanted (from the moment the job is taken on),
  // barrels left behind by a departing wagon, and stolen ones the player has had a letter about.
  function mapMarkers(zoneId) {
    if (!deps) return [];
    const out = new Map(), mail = new Set((window.MailDelivery?.received?.() || []).map(letter => letter.id));
    const mark = (id, label, col, row, symbol, color) => out.set(id, { id, source: 'delivery', category: 'delivery', zoneId, label, col, row, symbol, color });
    for (const record of saved()?.list?.() || []) {
      const delivery = deliveryFor(record), point = delivery && where(delivery.pointId);
      if (point?.area === zoneId) mark('delivery:' + delivery.pointId, 'Drop-off: ' + label(delivery.pointId), point.x, point.z, '◎', '#fbbf24');
      const name = record.kind === CARGO_KIND ? record.label || 'delivery crate' : (record.data?.container === 'crate' ? 'crate' : 'barrel');
      if (record.dropped && record.where === 'ground' && record.at.area === zoneId) mark('lost:' + record.id, `Your ${name} (left behind)`, record.at.x, record.at.z, '◆', '#d08a46');
      if (record.where === 'camp' && record.camp?.zoneId === zoneId && mail.has(record.sighting)) {
        const layout = record.camp.key ? null : deps.layout(zoneId); // No camp picked yet: only the region is known.
        mark('stolen:' + record.id, `Your stolen ${name}${layout ? ' (somewhere here)' : ''}`,
          layout ? layout.cols / 2 : record.at.x, layout ? layout.rows / 2 : record.at.z, '✖', '#ef6657');
      }
    }
    return [...out.values()];
  }

  // Quest Log rows for deliveries kept by other systems.
  const listed = () => [...sources.values()].flatMap(source => source.list?.() || []);
  function compassTargets(areaId) {
    if (!deps) return [];
    const seen = new Set();
    return carried().flatMap(({ delivery }) => {
      const at = seen.has(delivery.pointId) ? null : where(delivery.pointId);
      seen.add(delivery.pointId);
      return at?.area === areaId ? [{ id: 'delivery:' + delivery.pointId, source: 'delivery', label: label(delivery.pointId), col: at.x, row: at.z, symbol: '◎', color: '#fbbf24', priority: 0 }] : [];
    });
  }

  function init(injected) {
    deps = injected;
    saved()?.registerKind(CARGO_KIND, {
      async build() {
        const data = await window.AuthoredFurniture?.load?.('looseCrate');
        return data ? { group: window.AuthoredFurniture.buildGroup(data), data } : null;
      },
      label: record => record.label || 'Delivery Crate',
    });
    window.RuntimeFrameScheduler?.register?.('burden-deliveries', tick, { phase: 'pre-render', owner: 'BurdenDeliveries', description: 'Delivery circles and handing over burdens inside them.' });
  }
  const debugSnapshot = () => ({ ...debug, rings: rings.map(({ pointId, x, z }) => ({ pointId, x, z })), points: Object.fromEntries([...points.keys()].map(id => [id, deps ? where(id) : null])), carrying: deps ? carried().map(entry => ({ id: entry.record.id, pointId: entry.delivery.pointId, blocked: entry.delivery.blocked || null })) : [] });
  window.BurdenDeliveries = Object.freeze({
    RADIUS, init, start, tick, where, label, directions, compassTargets, mapMarkers, listed, debugSnapshot,
    registerPoint: (id, point) => { points.set(id, point); },
    registerSource: source => { sources.set(source.id, source); },
    onComplete: (id, handler) => { completions.set(id, handler); },
  });
  window.DevCompanion?.registerStateProvider?.('burdenDeliveries', debugSnapshot);
})();
