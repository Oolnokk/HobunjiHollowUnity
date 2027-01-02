// CoopWagons: one set of wagons for every window of a co-op session (see "Wagons" in MULTIPLAYER.md).
//
//   The farm's wagon   Every window in its area has the wagon itself (js/vehicles/wagon-prototype.js), but only one, the
//                      `owner`, runs its simulation; the others follow what it says, a moment behind. Taking the reins
//                      makes you the owner. When the owner leaves the area the best-ranked window still there takes over.
//                      Each change of owner raises `epoch`; the higher epoch wins, and on a tie the better rank.
//   Enemy wagons       belong to whoever runs the area's creatures (js/coop-creatures.js). The others show a `mirror`: a
//                      driven wagon that is placed, never thought for. It becomes real when the creatures change hands.
//   Riders             say where they stand in a wagon, not in the world, so nobody trails behind a moving one.
//   Garage and cargo   the host's. A guest's load or unload shows at once and is checked by the host.
//
// Messages are `world` messages (js/coop-session.js) whose `k` starts with "g:". One with an `area` only goes to who is there.
(() => {
  'use strict';
  const SEND_MS = 50, FULL_MS = 1000, DELAY_MS = 120; // The same delay as players and creatures: a rider and the wagon must agree.
  const GARAGE_MS = 500, LOOK_MS = 300, AWAY_MS = 1200, CROSS_MS = 25000, RIDE_MS = 25000, MIRROR_LOST_MS = 2500, ASK_MS = 1500;
  const EASE_S = 0.4, SNAP_TILES = 5, FIELDS = 15, SLOTS = 7;
  const FLAG = Object.freeze({ AIR: 1, ROAD: 2, CRUISING: 4, DRIFTING: 8, SLIDING: 16 });
  const FARM = 'farm';

  let link = null;                // creatureLink in js/coop-session.js while a session is open.
  let owner = null, epoch = 0, awaySince = 0, crossUntil = 0;
  let farm = null;                // Track of the farm's wagon while we follow it.
  let npcSeats = [];              // Follower NPCs in the owner's seats, by seat index.
  let ride = null;                // Our place aboard, to take again once the wagon has reached the next map: { seat, u, w, until }.
  let look = null, lookJson = '';
  let sentAt = -Infinity, sentJson = '', drivenAt = -Infinity, drivenFullAt = -Infinity, drivenSent = false, lookAt = -Infinity, garageAt = -Infinity, garageRevision, garageJson = '';
  let opNum = 0, framedAt = 0, askedAt = -Infinity, restedAt = -Infinity, sampledArea = null;
  const greeted = new Set();      // Host: guests that have the garage.
  const openOps = new Map();      // Guest: cargo edits the host has not answered.
  const mirrors = new Map();      // key -> { key, author, track, spec, w, seenAt, failedAt }
  const riding = new Set();       // Creature copies standing in a wagon here.
  const stats = { sent: 0, claims: 0, mirrors: 0, cargoSent: 0, cargoTaken: 0, refused: 0, crossings: 0 };

  const now = () => performance.now();
  const P = () => window.WagonPrototype?.coop || null;
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  const r3 = value => Math.round(value * 1000) / 1000;
  const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
  const mix = (a, b, k) => a + (b - a) * k;
  const turn = (a, b, k) => a + wrap(b - a) * k;
  const clone = value => (value == null ? null : JSON.parse(JSON.stringify(value)));
  const world = () => window.__hobunjiPlayerProfile?.worldId ?? null;
  const store = () => window.WorldMetaStore;
  const isHost = () => !!link?.isHost;
  const isPeer = id => { for (const peer of link.peers()) if (peer === id) return true; return false; };
  const someoneIn = area => { for (const id of link.peers()) if (link.areaOf(id) === area) return true; return false; };
  const farmRig = () => { const w = P()?.own(); return w?.record ? w : null; }; // The developer's wagon is never shared.

  // ── Which wagon ───────────────────────────────────────────────────────
  const keyOf = w => (!w ? null : !w.driven ? (w.record ? FARM : null) : w.coopKey ||= link.selfId + ':' + w.id);
  function rigOf(key) {
    if (!link || !key) return null;
    if (key === FARM) return farmRig();
    const mirror = mirrors.get(key);
    if (mirror) return mirror.w || null;
    for (const w of P()?.driven || []) if (w.coopKey === key) return w;
    return null;
  }
  // Is somebody else running this wagon?
  const follows = w => !!link && !!w && (w.driven ? !!w.mirror : !!w.record && !!link.hostId && owner !== link.selfId) // A guest without a host is alone.;
  // Another player aboard it, wherever they are.
  function anyoneOn(w) {
    const key = link && keyOf(w);
    if (key) for (const id of link.peers()) if (link.entityOf(id)?.coopSeat?.key === key) return true;
    return false;
  }
  function seatTaken(w, index) {
    if (!link || keyOf(w) !== FARM) return false;
    for (const id of link.peers()) { const at = link.entityOf(id)?.coopSeat; if (at?.key === FARM && at.seat === index) return true; }
    return follows(w) && !!npcSeats[index];
  }

  // ── Motion ────────────────────────────────────────────────────────────
  const newTrack = () => ({ samples: [], at: new Array(FIELDS).fill(0), wall: null, ease: 0, off: [0, 0, 0, 0] });
  function stateOf(w) {
    const s = w.sim, out = [s.x, s.z, s.heading, s.wagonHeading, s.speed, s.roll, s.rockRoll, s.lift[0].y, s.lift[1].y, s.lift[2].y,
      (s.air ? FLAG.AIR : 0) | (s.onRoad ? FLAG.ROAD : 0) | (s.cruising ? FLAG.CRUISING : 0) | (s.drifting ? FLAG.DRIFTING : 0) | (s.sliding ? FLAG.SLIDING : 0), s.wheat, s.boost, s.cruise, s.peak];
    return out.map(value => (finite(value) ? r3(value) : null));
  }
  const WALL = ['animal', 'axle', 'hitch'];
  const wallOf = w => { const wall = w.cart?.wallTravel; return wall ? [...WALL.flatMap(part => [wall[part].x, wall[part].y, wall[part].z]), wall.blend, wall.pitch, wall.animalPitch].map(r3) : null; };
  const validState = s => Array.isArray(s) && s.length === FIELDS && s.every((value, i) => finite(value) || (value === null && i >= 7 && i <= 9));
  const validWall = wall => wall == null || (Array.isArray(wall) && wall.length === 12 && wall.every(finite));

  function push(track, t, s, wall) {
    const { samples } = track, last = samples[samples.length - 1];
    if (!finite(t) || !validState(s) || !validWall(wall) || (last && t <= last.t)) return;
    if (last && t - last.t > 400) samples.push({ ...last, t: t - SEND_MS }); // It stood still in between.
    samples.push({ t, s, wall: wall || null });
    if (samples.length > 40) samples.shift();
  }

  // Places a followed wagon where its owner had it a moment ago. Called instead of the simulation; allocates nothing.
  function applyTo(w, dt) {
    const mirror = w.driven ? mirrors.get(w.coopKey) : null, track = mirror ? mirror.track : farm, sim = w.sim;
    if (!track?.samples.length) { sim.speed = 0; sim.cruising = false; return; }
    track.shown = true;
    const { samples, at, off } = track, t = now() - (link.offsetOf(mirror ? mirror.author : owner) || 0) - DELAY_MS;
    while (samples.length > 2 && samples[1].t <= t) samples.shift();
    const a = samples[0], b = samples[1] || a;
    let k = b !== a && t > a.t ? Math.min(1, (t - a.t) / (b.t - a.t)) : 0;
    if (k < 1 && Math.hypot(b.s[0] - a.s[0], b.s[1] - a.s[1]) > SNAP_TILES) k = 0;
    const near = k >= 0.5 ? b : a;
    for (let i = 0; i < FIELDS; i++) at[i] = i === 2 || i === 3 ? turn(a.s[i], b.s[i], k) : i < 10 && a.s[i] !== null && b.s[i] !== null ? mix(a.s[i], b.s[i], k) : near.s[i];
    if (track.ease < 0) { // First place from a new owner: slide over from where it was shown.
      off[0] = sim.x - at[0]; off[1] = sim.z - at[1]; off[2] = wrap(sim.heading - at[2]); off[3] = wrap(sim.wagonHeading - at[3]);
      track.ease = Math.hypot(off[0], off[1]) < SNAP_TILES ? 1 : 0;
    }
    const left = track.ease * track.ease;
    sim.x = at[0] + off[0] * left; sim.z = at[1] + off[1] * left; sim.heading = wrap(at[2] + off[2] * left); sim.wagonHeading = wrap(at[3] + off[3] * left);
    track.ease = Math.max(0, track.ease - dt / EASE_S);
    sim.speed = at[4]; sim.roll = at[5]; sim.rockRoll = at[6];
    for (let i = 0; i < 3; i++) sim.lift[i].y = at[7 + i];
    const flags = at[10];
    for (let i = 0; i < 3; i++) sim.lift[i].grounded = !(flags & FLAG.AIR);
    if (sim.air && !(flags & FLAG.AIR)) sim.landings++;
    sim.air = !!(flags & FLAG.AIR); sim.onRoad = !!(flags & FLAG.ROAD); sim.cruising = !!(flags & FLAG.CRUISING); sim.drifting = !!(flags & FLAG.DRIFTING); sim.sliding = !!(flags & FLAG.SLIDING);
    sim.wheat = at[11]; sim.boost = at[12]; sim.cruise = at[13]; sim.peak = at[14];
    placeOnWall(w, track, a.wall, b.wall, k);
  }
  function placeOnWall(w, track, a, b, k) { // The staged points of a climb (wagonWallStep), for pose().
    const near = k >= 0.5 ? b : a, from = a || near, to = b || near;
    if (!near) { if (w.cart.wallTravel?.remote) w.cart.wallTravel = null; return; }
    const wall = track.wall ||= { remote: true, phase: 'wall', driverless: false, animal: { x: 0, y: 0, z: 0 }, axle: { x: 0, y: 0, z: 0 }, hitch: { x: 0, y: 0, z: 0 }, blend: 0, pitch: 0, animalPitch: 0 };
    for (let i = 0; i < 3; i++) { const point = wall[WALL[i]], j = i * 3; point.x = mix(from[j], to[j], k); point.y = mix(from[j + 1], to[j + 1], k); point.z = mix(from[j + 2], to[j + 2], k); }
    wall.blend = mix(from[9], to[9], k); wall.pitch = mix(from[10], to[10], k); wall.animalPitch = mix(from[11], to[11], k);
    w.cart.wallTravel = wall;
  }

  // ── Who runs the farm's wagon ─────────────────────────────────────────
  function setOwner(id, nextEpoch) {
    const mine = owner === link.selfId;
    epoch = nextEpoch; awaySince = 0;
    if (owner === id) return;
    owner = id;
    farm = newTrack(); farm.ease = -1;
    if (id === link.selfId) { npcSeats = []; sentJson = ''; const w = farmRig(); if (w) P().takeOver(w); } else if (mine) P()?.lostReins();
  }
  // True when `id` is (now) the owner.
  function accept(id, theirEpoch) {
    if (!Number.isSafeInteger(theirEpoch) || theirEpoch < 0) return false;
    if (theirEpoch > epoch || (theirEpoch === epoch && id !== owner && link.rank(id) < link.rank(owner ?? '\uffff'))) setOwner(id, theirEpoch);
    return owner === id;
  }
  // The player took the reins, called the wagon or sent it home.
  function claim() {
    if (!link || owner === link.selfId) return;
    setOwner(link.selfId, epoch + 1);
    stats.claims++;
    link.send({ k: 'g:own', e: epoch });
  }
  function watchOwner(at, area) {
    if (owner === link.selfId || at < crossUntil) return;
    const parked = P().parked(), here = parked?.areaId || null;
    if (isHost() && !isPeer(owner)) { claim(); return; }
    if (isPeer(owner) && link.areaOf(owner) === here) { awaySince = 0; return; }
    awaySince ||= at;
    if (at - awaySince < AWAY_MS || !here || here !== area || farmRig()?.area !== area) return;
    for (const id of link.peers()) if (link.areaOf(id) === area && link.rank(id) < link.rank(link.selfId)) return;
    claim();
  }

  // Told by the prototype whenever the parked record is written here.
  function notePark(park) { if (link && owner === link.selfId) link.send({ k: 'g:park', e: epoch, park: clone(park) }); }
  const validPark = park => park === null || (!!park && typeof park.wagonId === 'string' && typeof park.areaId === 'string' && [park.x, park.z, park.heading].every(finite));
  function onPark(author, message) {
    if (!validPark(message.park) || !accept(author, message.e)) return;
    if (message.park?.areaId !== P().parked()?.areaId) crossUntil = 0;
    P().applyPark(message.park);
  }

  function publishFarm(at, area, rolling) {
    const w = farmRig();
    if (owner !== link.selfId || !w || w.area !== area || !someoneIn(area) || at - sentAt < SEND_MS) return;
    const s = stateOf(w), wall = wallOf(w);
    if (!rolling) s[4] = 0; // Our player is away or in a dialogue, and the wagon stands still with them.
    const npcs = w.cart.occupants.map(entry => (entry && !entry.remote ? entry.id : 0)), json = JSON.stringify([s, wall, npcs]);
    if (json === sentJson && at - sentAt < FULL_MS) return;
    sentJson = json; sentAt = at; stats.sent++;
    link.send({ k: 'g:farm', area, e: epoch, t: at, s, ...(wall ? { w: wall } : {}), ...(npcs.some(Boolean) ? { o: npcs } : {}) }, null, { reliable: false });
  }

  // The animal and livery the driver put on for now.
  function publishLook(at) {
    if (at - lookAt < LOOK_MS) return;
    lookAt = at;
    const w = farmRig();
    if (!w || owner !== link.selfId || w.cart.swapController?.busy?.()) return;
    const next = { draft: w.draftOverride || null, livery: w.tempLivery || null }, json = JSON.stringify(next);
    if (json === lookJson) return;
    look = clone(next); lookJson = json;
    link.send({ k: 'g:look', e: epoch, look });
  }
  function applyLook() { // Also after the wagon was built anew here.
    const w = farmRig();
    if (!w || !look || !follows(w) || w.area !== P().area()) return;
    if (JSON.stringify({ draft: w.draftOverride || null, livery: w.tempLivery || null }) !== lookJson) P().setLook(clone(look));
  }
  function onLook(author, message) {
    if (!accept(author, message.e) || !message.look || typeof message.look !== 'object') return;
    look = { draft: message.look.draft?.kind ? message.look.draft : null, livery: message.look.livery?.snapshot ? message.look.livery : null };
    lookJson = JSON.stringify(look);
  }

  // ── The road to the next map ──────────────────────────────────────────
  function noteCrossing(to) { if (link && owner === link.selfId) { stats.crossings++; link.send({ k: 'g:cross', e: epoch, to }); } }
  function onCross(author, message) {
    if (typeof message.to !== 'string' || !accept(author, message.e)) return;
    crossUntil = now() + CROSS_MS; // Nobody left behind takes over a wagon that is about to go.
    const spot = P().localSpot();
    if (!spot || keyOf(spot.rig) !== FARM) return;
    if (P().travelWith(message.to)) { stats.crossings++; ride = { seat: spot.seat, u: spot.u, w: spot.w, to: message.to, until: now() + RIDE_MS }; }
  }
  function rejoin(at, area) {
    if (!ride) return;
    const w = farmRig();
    if (at > ride.until) ride = null;
    else if (w && area === ride.to && w.area === area && P().rideAgain(ride)) ride = null;
  }

  // ── Places in a wagon ─────────────────────────────────────────────────
  // Our player's, for js/coop-session.js: [wagon, seat or -1, u, w, wagon height, wagon heading]. The last two belong to
  // the pose sent with it. A hidden window draws none (js/coop-background.js), so it repeats the last one drawn aboard.
  const posed = { key: null, y: 0, heading: 0, pose: null };
  function localSpot(pose = null) {
    const spot = link && P()?.localSpot(), key = spot && keyOf(spot.rig);
    if (!key) { if (pose || !window.CoopBackground?.running?.()) posed.key = posed.pose = null; return null; } // Not for a hidden passenger between two maps.
    if (posed.key !== key) { posed.key = key; posed.pose = null; }
    if (pose) posed.pose = pose;
    if (pose || !posed.pose) { posed.y = r3(spot.rig.parts.wagon.position.y); posed.heading = r3(spot.rig.sim.wagonHeading); }
    return [key, spot.seat, r3(spot.u), r3(spot.w), posed.y, posed.heading];
  }
  const heldPose = () => (window.CoopBackground?.running?.() && P()?.localSpot() ? posed.pose : null);
  const validSpot = k => Array.isArray(k) && k.length === 6 && typeof k[0] === 'string' && k.slice(1).every(finite);
  const POSE_KEYS = ['t', 'f', 'c', 'l', 'r', 'k', 'kf', 'm', 'n', 'i', 'im', 'p'];
  // Another player, drawn from samples a and b: `k` between them. Sets entity.coopSeat and moves them with our copy of the wagon.
  function carry(entity, a, b, k, near) {
    const spot = validSpot(near) ? near : null;
    if (!spot) { entity.coopSeat = null; return; }
    const from = validSpot(a) && a[0] === spot[0] ? a : spot, to = validSpot(b) && b[0] === spot[0] ? b : spot, at = entity.coopSeat ||= { pose: { o: [0, 0, 0], e: [0, 0, 0, 0] } };
    at.key = spot[0]; at.seat = spot[1]; at.u = mix(from[2], to[2], k); at.w = mix(from[3], to[3], k); at.y = mix(from[4], to[4], k); at.heading = turn(from[5], to[5], k);
    at.rawAngle = entity.angle; at.rawFeet = entity.physicalFeetY; at.rawPose = entity.netPose;
    placeRider(entity);
  }
  function placeRider(entity) {
    const at = entity.coopSeat, w = at && rigOf(at.key);
    if (!w?.parts || w.area !== entity.areaId || w.area !== P().area()) return;
    const body = w.parts.wagon.position, h = w.sim.wagonHeading, dh = wrap(h - at.heading), dy = body.y - at.y, tile = P().TILE, raw = at.rawPose;
    entity.x = (body.x + at.u * Math.cos(h) - at.w * Math.sin(h)) * tile; entity.y = (body.z + at.u * Math.sin(h) + at.w * Math.cos(h)) * tile;
    entity.angle = at.rawAngle + dh;
    if (finite(at.rawFeet)) entity.physicalFeetY = at.rawFeet + dy;
    if (!raw) return;
    const pose = at.pose;
    for (const key of POSE_KEYS) pose[key] = raw[key];
    pose.o[0] = raw.o[0]; pose.o[1] = raw.o[1] + dy; pose.o[2] = raw.o[2]; pose.w = raw.w - dh;
    if (raw.e) { const seat = at.chair ||= [0, 0, 0, 0]; seat[0] = raw.e[0] + dy; for (let i = 1; i < 4; i++) seat[i] = raw.e[i]; pose.e = seat; } else pose.e = null;
    entity.netPose = pose;
  }
  // The wagon has just moved: bring the other players in it along.
  function moved(w) {
    const key = link && keyOf(w);
    if (key) for (const id of link.peers()) { const entity = link.entityOf(id); if (entity?.coopSeat?.key === key) placeRider(entity); }
  }

  // A creature's, for js/coop-creatures.js: [wagon, u, w, height above the wagon's origin, holds the reins, is crew].
  function spotOfCreature(c) {
    const spot = link && c._wagonAboard && P()?.spotOf(c), key = spot && keyOf(spot.rig);
    return key ? [key, r3(spot.u), r3(spot.w), r3(spot.y - spot.rig.parts.wagon.position.y), spot.reins ? 1 : 0, spot.crew ? 1 : 0] : null;
  }
  const seatPoint = { x: 0, y: 0, z: 0 };
  function pointOf(at) {
    const w = rigOf(at.key);
    if (!w?.parts || w.area !== P().area()) return null;
    const body = w.parts.wagon.position, h = w.sim.wagonHeading;
    seatPoint.x = body.x + at.u * Math.cos(h) - at.w * Math.sin(h); seatPoint.z = body.z + at.u * Math.sin(h) + at.w * Math.cos(h); seatPoint.y = body.y + at.h;
    return seatPoint;
  }
  // Where a copy stands (tiles), or null while its wagon is not built here. Read it before the next call.
  function placeCopy(c, a, b, k) {
    if (!validSpot(a)) { leaveWagon(c); return null; }
    const to = validSpot(b) && b[0] === a[0] ? b : a, at = c.coopSeat ||= { seat: -1 };
    at.key = a[0]; at.u = mix(a[1], to[1], k); at.w = mix(a[2], to[2], k); at.h = mix(a[3], to[3], k);
    c._wagonAboard = true; riding.add(c);
    return pointOf(at);
  }
  function leaveWagon(c) { if (!c.coopSeat) return; c.coopSeat = null; c._wagonAboard = false; riding.delete(c); }
  function pinCopies() { // After the wagons have moved in this frame.
    if (!link) return;
    for (const c of riding) {
      if (!c.coopCopy || !c.coopSeat) { riding.delete(c); continue; }
      const point = pointOf(c.coopSeat), group = c.avatarRef?.group, tile = P().TILE;
      if (!point || !group) continue;
      const dx = point.x - c.x / tile, dz = point.z - c.y / tile, dy = finite(c.coopCopy.surf) ? point.y - c.coopCopy.surf : 0;
      if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) < 1e-5) continue;
      c.x = point.x * tile; c.y = point.z * tile; c.coopCopy.surf = point.y;
      for (const root of [group, c._banditToolHolder, c._banditRangedToolHolder, c._banditFlaskToolHolder]) if (root) { root.position.x += dx; root.position.y += dy; root.position.z += dz; }
      if (c.groundShadow) { c.groundShadow.position.x += dx; c.groundShadow.position.z += dz; }
    }
  }

  // ── Enemy wagons ──────────────────────────────────────────────────────
  function publishDriven(at, area) {
    if (at - drivenAt < SEND_MS || window.CoopCreatures?.isFollowing() || !someoneIn(area)) return;
    const full = at - drivenFullAt >= FULL_MS, list = [];
    for (const w of P().driven) {
      if (w.mirror || w.area !== area) continue;
      const { upgrades = [], health, repairWood } = w.record || {};
      list.push({ k: keyOf(w), s: stateOf(w), ...(full ? { spec: { kind: w.livestock.kind, genotype: clone(w.animal?.genotype), record: clone({ upgrades, health, repairWood }) } } : {}) });
    }
    if (!list.length && !drivenSent) return;
    drivenAt = at; drivenSent = list.length > 0;
    if (full) drivenFullAt = at;
    link.send({ k: 'g:driven', area, t: at, list }, null, { reliable: false });
  }
  function onDriven(author, message) {
    if (message.area !== P().area() || window.CoopCreatures?.following() !== author || !Array.isArray(message.list)) return;
    const at = now();
    for (const mirror of mirrors.values()) mirror.listed = false;
    for (const entry of message.list.slice(0, 20)) {
      if (typeof entry?.k !== 'string' || entry.k.length > 80) continue; // A wagon keeps the name it began with.
      let mirror = mirrors.get(entry.k);
      if (!mirror) mirrors.set(entry.k, mirror = { key: entry.k, author, track: newTrack(), spec: null, w: null, failedAt: -Infinity });
      mirror.listed = true; mirror.seenAt = at;
      push(mirror.track, message.t, entry.s, null);
      if (!entry.spec?.kind) continue;
      const before = JSON.stringify(mirror.spec?.record);
      mirror.spec = entry.spec;
      if (mirror.w && JSON.stringify(entry.spec.record) !== before) P().setRecord(mirror.w, entry.spec.record);
    }
    for (const mirror of Array.from(mirrors.values())) if (mirror.author === author && !mirror.listed) dropMirror(mirror);
  }
  function dropMirror(mirror) { mirrors.delete(mirror.key); if (mirror.w) P()?.release(mirror.w, 'mirror'); }
  function tendMirrors(at, area) {
    const runner = window.CoopCreatures?.following() ?? null;
    if (runner) for (const w of P().driven) { // Somebody else runs them now: ours become copies where they stand, with us in them.
      if (w.mirror) continue;
      const key = keyOf(w), mirror = mirrors.get(key) || { key, track: newTrack(), spec: null, failedAt: -Infinity };
      mirror.author = runner; mirror.seenAt = at; mirror.track.ease = -1; mirror.w = w;
      mirrors.set(key, mirror);
      P().makeMirror(w, () => mirrors.delete(key));
    }
    for (const mirror of Array.from(mirrors.values())) {
      if (mirror.author !== runner || at - mirror.seenAt > MIRROR_LOST_MS) { dropMirror(mirror); continue; }
      if (mirror.w || !mirror.spec || !mirror.track.samples.length || at - mirror.failedAt < 1000) continue;
      const [x, z, , heading] = mirror.track.samples[mirror.track.samples.length - 1].s;
      mirror.w = P().spawnMirror({ key: mirror.key, at: { x, z, heading }, kind: mirror.spec.kind, genotype: mirror.spec.genotype, record: mirror.spec.record || {}, onGone: () => mirrors.delete(mirror.key) });
      if (mirror.w) stats.mirrors++; else mirror.failedAt = at;
    }
  }
  // The creatures of `author` are ours from now on, and with them their wagons. `riders`: [[creature, spot]].
  function takeOver(author, riders) {
    if (!link) return;
    for (const mirror of Array.from(mirrors.values())) {
      if (mirror.author !== author) continue;
      mirrors.delete(mirror.key);
      if (!mirror.w) continue;
      const members = riders.filter(([, spot]) => spot[0] === mirror.key).map(([c]) => c);
      P().makeReal(mirror.w);
      window.EnemyWagons?.resume(mirror.w.handle, members);
    }
    for (const [c, spot] of riders) { leaveWagon(c); const w = rigOf(spot[0]); if (w) P().reboard(w, c, { u: spot[1], w: spot[2], reins: !!spot[4], crew: !!spot[5] && w.driven === true }); }
  }

  // ── Blasts and damage ─────────────────────────────────────────────────
  // A blast only happens in the window that set it off. Whoever runs a wagon decides what it does to it.
  function noteBlast(blast) {
    if (!link || !someoneIn(blast?.scope)) return;
    const { x, y, z, radius, damage, sourceId } = blast;
    link.send({ k: 'g:blast', area: blast.scope, x, y, z, radius, damage, sourceId: sourceId ?? null });
  }
  function onBlast(message) {
    if (message.area !== P().area() || ![message.x, message.z, message.radius].every(finite) || message.radius > 20) return;
    P().blast({ scope: message.area, x: message.x, z: message.z, ...(finite(message.y) ? { y: message.y } : {}), radius: message.radius, damage: Math.min(1000, Math.max(0, Number(message.damage) || 0)), sourceId: message.sourceId });
  }
  function noteHealth(id, { health, repairWood }) { // From WagonGarage.setHealth: blasts and repairs.
    if (!link) return;
    if (isHost()) garageAt = -Infinity; else link.send({ k: 'g:health', id, health, repairWood }, link.hostId);
  }
  function onHealth(message) { // Host.
    if (typeof message.id !== 'string' || !finite(message.health) || message.health < 0 || message.health > 1e4) return;
    const fields = { health: message.health, repairWood: finite(message.repairWood) ? Math.min(10, Math.max(0, message.repairWood)) : 0 };
    if (window.WagonGarage?.setHealth(message.id, fields)?.ok && farmRig()?.record.id === message.id) P().setRecord(farmRig(), fields);
  }

  // ── Garage ────────────────────────────────────────────────────────────
  const wagons = () => store()?.loadWagons(world()) || [];
  function pollGarage(at) { // Host.
    if (at - garageAt < GARAGE_MS) return;
    garageAt = at;
    const revision = window.HobunjiStorageQuota?.getSaveMetaRevision?.();
    if (revision !== undefined && revision === garageRevision) return;
    garageRevision = revision;
    const list = wagons(), json = JSON.stringify(list);
    if (json === garageJson) return;
    garageJson = json;
    link.send({ k: 'g:garage', wagons: list });
  }
  const OWN_FIELDS = ({ cargo, health, repairWood, ...rest }) => JSON.stringify(rest);
  function onGarage(list) { // Guest.
    if (!Array.isArray(list) || list.length > 50 || list.some(entry => typeof entry?.id !== 'string')) return;
    const keep = openOps.size ? new Map(wagons().map(entry => [entry.id, entry.cargo])) : null; // Our own edits are still on their way.
    if (keep) for (const entry of list) if (keep.has(entry.id)) entry.cargo = keep.get(entry.id);
    store()?.saveWagons(world(), list);
    const w = farmRig(), next = w && list.find(entry => entry.id === w.record.id);
    if (!next) return;
    if (OWN_FIELDS(next) !== OWN_FIELDS(w.record)) window.WagonPrototype.refresh(next);
    P().setRecord(w, { health: next.health, repairWood: next.repairWood });
    if (!keep) P().setCargo(next.cargo);
  }

  // ── Cargo ─────────────────────────────────────────────────────────────
  // Called before a cargo change is saved here. An edit: [slot, id that was there, what is there now].
  function noteCargo(id, before, after) {
    if (!link) return;
    if (isHost()) { garageAt = -Infinity; return; }
    const ops = [];
    for (let i = 0; i < SLOTS; i++) if (JSON.stringify(before?.[i] || null) !== JSON.stringify(after?.[i] || null)) ops.push([i, before?.[i]?.id || null, clone(after?.[i])]);
    if (!ops.length) return;
    const n = ++opNum;
    openOps.set(n, { ops, at: now() }); stats.cargoSent++;
    link.send({ k: 'g:cargo', n, id, ops }, link.hostId);
  }
  const validLoad = load => load === null || (!!load && typeof load.id === 'string' && load.id.length < 120 && typeof load.kind === 'string' && load.kind.length < 80 && JSON.stringify(load).length < 2000);
  function onCargo(author, message) { // Host.
    const entry = wagons().find(wagon => wagon.id === message.id);
    if (!entry || !Array.isArray(message.ops) || message.ops.length > SLOTS) { link.send({ k: 'g:cargoDone', n: message.n, id: message.id, lost: [], cargo: entry?.cargo || null }, author); return; }
    const cargo = Array.from({ length: SLOTS }, (_, i) => entry.cargo?.[i] || null), lost = [];
    for (const op of message.ops) {
      const [slot, was, next] = Array.isArray(op) ? op : [];
      if (!Number.isInteger(slot) || slot < 0 || slot >= SLOTS || !validLoad(next ?? null)) continue;
      const there = cargo[slot]?.id || null;
      if (!next) { if (there && there === was) cargo[slot] = null; else if (was) lost.push(was); continue; } // Somebody was faster.
      const free = there === was || there === next.id ? slot : cargo.findIndex(load => !load);
      if (free < 0) { stats.refused++; continue; }
      cargo[free] = next;
    }
    const ok = store().saveWagonCargo(world(), message.id, cargo);
    if (ok) { stats.cargoTaken++; if (farmRig()?.record.id === message.id) P().setCargo(cargo); }
    garageAt = -Infinity;
    link.send({ k: 'g:cargoDone', n: message.n, id: message.id, lost: ok ? lost : [], cargo: ok ? cargo : entry.cargo || null }, author);
  }
  function onCargoDone(message) { // Guest.
    openOps.delete(message.n);
    const S = window.Shattercasks, held = S?.heldBurdenInfo?.();
    if (held && Array.isArray(message.lost) && message.lost.includes(held.id)) { S.suspendWagonBurden(S.detachHeldBurden()); window.ToastNotifications?.showToast?.('Somebody else already took that.', false); }
    if (openOps.size) return;
    store()?.saveWagonCargo(world(), message.id, message.cargo || []);
    if (farmRig()?.record.id === message.id) P().setCargo(message.cargo);
  }

  // ── Session side ──────────────────────────────────────────────────────
  // Host: is somebody other than `except` driving the farm's wagon?
  function reinsHeld(except) {
    if (P().atReins()) return true;
    for (const id of link.peers()) { const at = id !== except && link.entityOf(id)?.coopSeat; if (at && at.key === FARM && window.VehicleDefs.wagon.seats[at.seat]?.drives) return true; }
    return false;
  }
  function greet() { // Host: a new guest gets the garage and where the wagon is.
    for (const id of link.peers()) {
      if (greeted.has(id) || !link.profileOf(id)) continue;
      greeted.add(id);
      link.send({ k: 'g:sync', e: epoch, owner, reins: reinsHeld(id), wagons: wagons(), park: clone(P().parked()), look }, id);
    }
    for (const id of greeted) if (!isPeer(id)) greeted.delete(id);
  }
  function onSync(message) { // Guest.
    if (typeof message.owner !== 'string' || !validPark(message.park ?? null)) return;
    const theirs = Number(message.e) || 0, driving = P().atReins();
    if (owner !== null && theirs < epoch) return; // An answer from before we took it.
    openOps.clear();
    onGarage(message.wagons);
    if (farmRig() && (message.owner === link.selfId || (driving && !message.reins))) { // Back after a break in the connection, and it is us who drive: the wagon is where we have it.
      const known = message.owner === link.selfId;
      setOwner(link.selfId, known ? theirs : theirs + 1);
      if (!known) { stats.claims++; link.send({ k: 'g:own', e: epoch }); }
      notePark(P().parked()); P().restHere();
    } else {
      setOwner(message.owner, theirs);
      if (driving) P().lostReins();
      P().applyPark(message.park ?? null);
    }
    look = message.look || null; lookJson = look ? JSON.stringify({ draft: look.draft || null, livery: look.livery || null }) : '';
  }

  function receive(author, message) {
    if (!link || !P()) return;
    switch (message.k) {
      case 'g:own': accept(author, message.e); return;
      case 'g:park': onPark(author, message); return;
      case 'g:farm':
        if (message.area !== P().area() || !accept(author, message.e)) return;
        farm ||= newTrack(); push(farm, message.t, message.s, message.w);
        npcSeats = Array.isArray(message.o) ? message.o.slice(0, 8).map(id => (typeof id === 'string' ? id : 0)) : [];
        return;
      case 'g:look': onLook(author, message); return;
      case 'g:cross': onCross(author, message); return;
      case 'g:driven': onDriven(author, message); return;
      case 'g:blast': onBlast(message); return;
    }
    if (isHost()) {
      if (message.k === 'g:ask') greeted.delete(author);
      else if (message.k === 'g:cargo') onCargo(author, message);
      else if (message.k === 'g:health') onHealth(message);
    } else if (author === link.hostId) {
      if (message.k === 'g:sync') onSync(message);
      else if (message.k === 'g:garage') onGarage(message.wagons);
      else if (message.k === 'g:cargoDone') onCargoDone(message);
    }
  }

  function frame() {
    if (!link || !P()?.ready()) return;
    const at = now(), area = P().area();
    if (area !== sampledArea) { sampledArea = area; if (farm) farm = newTrack(); } // Where it was on another visit says nothing.
    if (isHost()) { owner ??= link.selfId; greet(); pollGarage(at); } else if (!link.hostId) { askedAt = at; alone(); return; } else if (owner === null) { askSync(at); framedAt = at; return; }
    for (const [n, op] of openOps) if (at - op.at > 8000) openOps.delete(n);
    watchOwner(at, area);
    const rolling = P().keepUp(Math.min(0.1, (at - framedAt) / 1000));
    framedAt = at;
    if (owner === link.selfId && !rolling && at - restedAt > FULL_MS) { restedAt = at; P().restHere(); } // Our player is held: this is where it will be found.
    publishFarm(at, area, rolling);
    publishLook(at);
    applyLook();
    rejoin(at, area);
    tendMirrors(at, area);
    publishDriven(at, area);
  }

  // A guest without an owner has (again) a host who has not said how things stand here: ask. A guest that lost the host for a
  // moment is the same guest to the host, who would not tell it a second time.
  function askSync(at) {
    if (at - askedAt < ASK_MS) return;
    askedAt = at;
    link.send({ k: 'g:ask' }, link.hostId);
  }
  // Ready to be joined: it stands where it really is, and not where it was last said to be parked.
  function placed(w) { return !follows(w) || link.areaOf(owner) !== w.area || !!farm?.shown; }

  function alone() { // The host has gone: whatever we followed is ours to run.
    if (owner === null) return;
    const w = owner !== link.selfId ? farmRig() : null;
    owner = null; farm = null; npcSeats = []; ride = null; openOps.clear();
    if (w) P().takeOver(w);
    for (const mirror of Array.from(mirrors.values())) dropMirror(mirror); // Those with a crew have been taken over by now.
  }

  function begin(nextLink) { end(); link = nextLink; askedAt = now(); if (isHost()) owner = link.selfId; }
  function end() {
    if (link) for (const mirror of Array.from(mirrors.values())) dropMirror(mirror);
    const w = link && owner !== link.selfId ? farmRig() : null;
    for (const c of Array.from(riding)) leaveWagon(c);
    link = null; owner = null; epoch = 0; awaySince = crossUntil = 0; farm = null; npcSeats = []; ride = null; look = null; lookJson = ''; sentJson = ''; drivenSent = false;
    sentAt = drivenAt = drivenFullAt = lookAt = garageAt = -Infinity; garageRevision = undefined; garageJson = ''; greeted.clear(); openOps.clear();
    if (w) P().takeOver(w); // Alone again: it is this window's to run.
  }

  window.CoopWagons = Object.freeze({
    begin, end, receive, frame, follows, applyTo, placed, claim, notePark, noteCrossing, noteBlast, noteHealth, noteCargo, seatTaken, anyoneOn, rigOf,
    npcSeat: index => npcSeats[index] || null,
    localSpot, heldPose, carry, moved, spotOfCreature, placeCopy, leaveWagon, pinCopies, takeOver,
    debug: () => ({ owner, epoch, mine: !!link && owner === link.selfId, samples: farm?.samples.length || 0, mirrors: Array.from(mirrors.values(), m => ({ key: m.key, built: !!m.w })), riding: riding.size, ops: openOps.size, ...stats }),
  });
})();
