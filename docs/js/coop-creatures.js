// CoopCreatures: one set of creatures for every window in the same area (co-op stage 3, see MULTIPLAYER.md).
//
// Who runs an area's creatures ("the runner"): the host when they are there, otherwise the guest there with the lowest
// id. When the runner leaves, the next one takes over the very creatures on screen (settle()); a better-placed player who
// walks in follows for a moment first and then takes them over the same way, so a fight never vanishes. `coopId` names one
// creature for the whole session: a window that ran it before uses its own entity as the copy, and removes it if it died
// while somebody else ran it. The runner's game is untouched: its own AI, spawners, combat, loot and deaths. The other windows FOLLOW: their own
// creatures of that area are parked (hidden, out of every area check), their spawners wait, and they show copies.
// Every player runs their own companion and mount everywhere; the others show copies of those too.
//
// A copy is a real creature entity in hostileObjects/companionObjects, so aiming, lock-on, vitals, projectiles and pets
// treat it as any other. Only three things differ, each at one seam in game.js:
//   updateHostiles / updateCompanions -> tickCopy()   placed from received samples instead of by AI
//   damageCreature                    -> strike()     the hit is sent to the window that runs it
//   transitionCreatureToDeath         <- die()        runs here when the runner says so: own corpse, own loot, own XP
// A hit ON a player goes the other way: RemotePlayerState.applyHit -> strikePlayer(), and the player's own window judges
// dodge, counter and damage.
//
// INDOORS (buildings, caves, mines, ruins: deps.isIndoors) every window builds the same place with the same inhabitants, and doors,
// quest steps and boss fights hold on to those very entities. So a creature is named by where it was made (nameIndoors), each
// window uses its own entity as the copy, and its death there is that entity's death. What was killed before someone walked in is
// told to them (`gone`). Something only one window made (a coffin opened by its player, the wave of a puzzle it started) needs that
// window to run it: it claims the area (claimArea) and takes the others over.
//
// Messages (all `world`, routed by js/coop-session.js): move (positions, 20-40/s, may be lost), ask/spec (how to build a
// copy, sent only when someone lacks it), died, hit, hurt, afflict, effect, shot (an arrow to draw, never to hit with).
(() => {
  'use strict';

  const SEND_MS = 50, BUSY_SEND_MS = 25; // 20 a second, 40 while something published is mid-attack.
  const FULL_MS = 1000;          // An unchanged creature is repeated this often, so a lost message heals.
  const DELAY_MS = 120;          // Same as the players in coop-session.js: a rider and their mount must agree.
  const MISSING_MS = 500;        // Absent from the runner's list this long: gone. Leaves time for a `died` in flight.
  const FOLLOW_TIMEOUT_MS = 4000;
  const ASK_MS = 700;
  const IDLE_GAP_MS = 400;       // A longer silence means it stood still, not that it moved slowly.
  const SNAP_TILES = 4;
  const MAX_HIT_TILES = 32;      // A hit from further away than any weapon reaches is not believed.
  const FLOOR_EPSILON = 0.12;    // Drawn height this close to the floor is the floor: each window finds its own.
  const LET_GO_MS = 450;         // After our hook lets go, until the runner's reports have caught up.
  const HOLD_MS = 600;           // How long our own hit's estimated damage stands until the runner's number covers it.
  const GRACE_MS = 1500;         // Arrived together: rank decides. Otherwise whoever already ran the area goes on until taken over.
  const SETTLED_MS = 4000;
  const TAKEOVER_MIN_MS = 1200, TAKEOVER_MAX_MS = 3000; // Longer than FULL_MS, so every creature has been heard of.
  const LONE_MS = 900, CLAIM_GAP_MS = 3000, MAX_CLAIMS = 3; // How long one of ours may be unknown to the runner before we run the area ourselves.
  const PARK_AREA = '__coop_parked__';
  const FLAG = Object.freeze({ PRONE: 1, DOWNED: 2, RANGED: 4, FLASK: 8, LOADED: 16, LEAP_FRAME: 32, SLEEPING: 64, LUNGING: 128, GUARDING: 256 });
  const TELEGRAPH = [null, 'windup', 'strike'];

  let deps = null;               // See init() in game.js.
  let link = null;               // From CoopSession while a session is open: { selfId, rank(id) (lower runs the area), peers(), areaOf(id), offsetOf(id), entityOf(id), isHidden(id), send(body, target, options) }.
  let following = null, followHeardAt = 0, followedAt = 0, followedAge = 0, takingOver = false;
  let inArea = null, runningSince = 0;
  const claims = new Map();      // area -> { id, n }: who asked to run it. The newest claim goes before every rank.
  let claimedAt = -Infinity, present = new Set();
  const dead = new Set();        // Indoor names killed in the area we are in.
  const spent = new Set();       // Of those, the ones we had ourselves: the next we make in that place gets another name.
  const shared = new Map();      // coopId -> creature of ours that other windows have shown.
  let lastSendAt = -Infinity, busy = false, nextNum = 0;
  let mine = new Map();          // entity -> { num, json, sentAt, seen }
  let byNum = new Map();
  const copies = new Map();      // `${author}:${num}` -> copy
  const buried = new Set();      // Keys that died here: a late position must not raise them.
  const parked = new Map();      // entity -> { area, sleeping }
  const asked = new Map();       // key -> when its spec was last asked for
  const stats = { sent: 0, hitsSent: 0, hitsTaken: 0, hurtsSent: 0, hurtsTaken: 0, built: 0, died: 0, shots: 0, effectsSent: 0, adopted: 0, claimed: 0, rejected: 0 };

  const now = () => performance.now();
  const clock = () => window.SimClock?.now?.() ?? performance.now(); // What timed effects count by.
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  const num = (value, fallback = 0) => (finite(value) ? value : fallback);
  const r1 = value => Math.round(value * 10) / 10;
  const r3 = value => Math.round(value * 1000) / 1000;
  const r4 = value => Math.round(value * 10000) / 10000;
  const keyOf = (author, n) => author + ':' + n;

  // Plain data only: functions, entities, Maps and meshes inside combat records never travel.
  function plain(value, depth = 7) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
    if (typeof value !== 'object' || depth <= 0) return undefined;
    if (Array.isArray(value)) return value.map(entry => plain(entry, depth - 1) ?? null);
    const proto = Object.getPrototypeOf(value);
    if (proto !== null && Object.getPrototypeOf(proto) !== null) return undefined;
    const out = {};
    for (const key of Object.keys(value)) {
      if (key === '__proto__') continue;
      const entry = plain(value[key], depth - 1);
      if (entry !== undefined) out[key] = entry;
    }
    return out;
  }

  // Someone's private opponent or a scripted actor: every window keeps its own.
  const isPrivate = c => !!(c.combatTutorialTarget || c.trainingWalker || c._festivalDuel || c.npcCompanionOwnerId);
  const sharedArea = area => !!area && deps.isSharedArea(area);

  const indoors = area => !!area && deps.isIndoors?.(area) === true;
  const rankOf = (area, id) => (claims.get(area)?.id === id ? '0' : '1') + link.rank(id); // Lower runs the area.

  // ── Indoors ───────────────────────────────────────────────────────────
  // The same in every window: made in the same place as the so-manieth there.
  function nameIndoors(area) {
    for (const c of deps.hostileObjects) {
      if (c.areaId !== area || c.coopCopy || c.coopId || isPrivate(c)) continue;
      const place = [link.netArea?.(area) ?? area, c.creatureKey || c.enemyClass || 'bandit', c.banditRank || '', Math.round(num(c.homeX, c.x) * 2 / deps.TILE), Math.round(num(c.homeY, c.y) * 2 / deps.TILE)].join('|');
      let nth = 1, id = '@' + place + '~1'; // One that was put away unharmed and made again keeps its name.
      while (spent.has(id) || (shared.get(id)?.health > 0 && deps.hostileObjects.has(shared.get(id)))) id = '@' + place + '~' + ++nth;
      c.coopId = id; shared.set(id, c);
    }
  }
  function buryKnown() { // Killed by someone else before we made ours.
    if (!dead.size) return;
    for (const c of Array.from(deps.hostileObjects)) if (c.coopId && !c.coopCopy && dead.has(c.coopId) && c.health > 0 && !c._deathTransitionStarted) lose(c);
  }
  function lose(c) { // It died in another window.
    if (c.coopId?.[0] === '@') { dead.add(c.coopId); spent.add(c.coopId); window.TownMineDescent?.countOthers?.(deps.getCurrentArea(), 0, 1); }
    discard(c);
  }
  function greet(area) { // Someone walked in: tell them who is dead.
    const here = new Set();
    for (const id of link.peers()) if (link.areaOf(id) === area) { here.add(id); if (!present.has(id) && dead.size) link.send({ k: 'gone', area, list: Array.from(dead) }, id); }
    present = here;
  }
  function claimArea(area) {
    claimedAt = now();
    claims.set(area, { id: link.selfId, n: (claims.get(area)?.n || 0) + 1 });
    link.send({ k: 'claim', area, n: claims.get(area).n });
    takingOver = true; stats.claimed++;
  }
  function onClaim(author, area, n) {
    const known = claims.get(area);
    if (area !== deps.getCurrentArea() || !Number.isSafeInteger(n) || n < 1 || (known && (n < known.n || (n === known.n && link.rank(author) >= link.rank(known.id))))) return;
    claims.set(area, { id: author, n });
  }
  function claimIfAlone(area) {
    if (takingOver || now() - claimedAt < CLAIM_GAP_MS) return;
    const known = new Set();
    for (const copy of copies.values()) if (copy.author === following && !copy.pet) { if (!copy.spec) return; known.add(copy.spec.u); }
    let alone = null;
    for (const c of parked.keys()) {
      if (c.coopId?.[0] !== '@' || known.has(c.coopId) || !(c.health > 0) || window.RuinRoomSystem?.restsHere?.(c)) { c._coopLoneSince = 0; continue; }
      if (!c._coopLoneSince) c._coopLoneSince = now();
      else if (now() - c._coopLoneSince > LONE_MS && (c._coopClaims || 0) < MAX_CLAIMS) alone = c;
    }
    if (!alone) return;
    alone._coopClaims = (alone._coopClaims || 0) + 1;
    claimArea(area);
  }

  // ── Who runs what ─────────────────────────────────────────────────────
  function stopFollowing() { following = null; takingOver = false; runningSince = now(); for (const copy of Array.from(copies.values())) if (!copy.pet) drop(copy); unparkAll(); }

  function updateFollowing(area) {
    if (!following) return;
    if (area !== inArea) { stopFollowing(); return; } // We left.
    const silent = now() - followHeardAt > FOLLOW_TIMEOUT_MS && !link.isHidden(following); // A hidden tab is frozen, not gone.
    if (silent || link.areaOf(following) !== area) { if (isNext(area)) settle(area); else stopFollowing(); return; }
    const claimed = claims.get(area)?.id === link.selfId;
    if (!takingOver || (!claimed && now() - followedAt < TAKEOVER_MIN_MS)) return;
    let waiting = false;
    for (const copy of copies.values()) if (copy.author === following && !copy.pet && !copy.c && !copy.missingAt && !copy.failedAt) waiting = true;
    if (!waiting || now() - Math.max(followedAt, claimed ? claimedAt : 0) > TAKEOVER_MAX_MS) settle(area);
  }

  function isNext(area) { // Of those still here, are we the one to run it?
    for (const id of link.peers()) if (id !== following && link.areaOf(id) === area && rankOf(area, id) < rankOf(area, link.selfId)) return false;
    return true;
  }

  function follow(author, age, takeOver) {
    if (following) stopFollowing();
    following = author; followedAt = now(); followedAge = age; takingOver = takeOver;
  }

  // `author` says it runs our area. Do we follow?
  function considerRunner(author, age) {
    const area = deps.getCurrentArea(), better = rankOf(area, author) < rankOf(area, link.selfId), settled = age > SETTLED_MS;
    if (following === author) followedAge = age;
    else if (following) { if (rankOf(area, author) < rankOf(area, following) && (settled || age + GRACE_MS >= followedAge)) follow(author, age, false); }
    else {
      const own = now() - runningSince;
      if (better ? settled || age + GRACE_MS >= own : own < SETTLED_MS && age > own + GRACE_MS) follow(author, age, !better);
    }
    if (following === author) followHeardAt = now();
  }

  // ── Taking over ───────────────────────────────────────────────────────
  // Where a creature belongs, so den, nest, herd and camp bookkeeping counts it in the window that takes it over.
  const HOME = ['homeX', 'homeY', 'denKey', 'denEntranceX', 'denEntranceY', 'herdKey', 'herdHomeX', 'herdHomeY', 'herdSleepX', 'herdSleepY', 'herdSleepOffsetX', 'herdSleepOffsetY', 'nestTreeKey',
    'veteranSourceDenKey', 'veteranSourceHerdKey', 'wildlifeRole', 'isDenMother', 'isHerdMother', 'banditCampInstanceId', 'banditCampZoneId', 'banditCampRank', 'isAmbushBandit', 'banditAmbushSourceId'];
  const groupOf = c => c.denKey || c.herdKey || c.nestTreeKey || c.banditCampInstanceId || c.veteranSourceDenKey || c.veteranSourceHerdKey || null;
  const hasOwnDriver = c => !!(c.isPorakanekiHunter || c.isTribeHunter || c._porakanekiPlannerControlled || c.def?.isFlyingSpecies); // A camp planner or flight owner moves it in each window.
  // May our own entity stand in as the copy? Not while something else places its body.
  const reusable = (c, area) => c.health > 0 && !c._deathTransitionStarted && !hasOwnDriver(c) && (!c.surfaceYOverride || indoors(area)) && !c.onBranch && !c._cliffClimb && !c._attachment && !c.mountedBy && !c.rider && !c.avatarRef?.riderMount;
  const sameLook = (own, spec) => !spec.humanoid || JSON.stringify(plain(own.rosterRecord) ?? null) === JSON.stringify(spec.roster ?? null); // Random clothes: then an exact copy stands in for it.
  function parkedWith(id) { if (id) for (const c of parked.keys()) if (c.coopId === id) return c; return null; }

  function discard(c) { // Not a death: no corpse, loot or credit.
    parked.delete(c); shared.delete(c.coopId);
    if (!deps.hostileObjects.delete(c)) return;
    c.health = 0;
    deps.despawnCreature(c);
  }

  function standAgain(c, copy) { if (copy.ownSurface) c.surfaceYOverride = copy.ownSurface; else delete c.surfaceYOverride; }
  function release(c, copy) { // No longer a copy: an ordinary creature of this window, mid-stride.
    copies.delete(copy.key); copy.c = null;
    c.coopCopy = null; c.coopOwner = null; standAgain(c, copy); window.CoopWagons?.leaveWagon(c);
    c.vx = c.vy = 0; c.telegraphState = null; c._banditAction = null; c._banditLunging = false; c._banditLungeHopCurrent = 0; c._animalSleeping = false; c.scaleY = 1;
    if (c.footing > 0) c.prone = false;
    const group = c.avatarRef?.group; if (group) group.rotation.x = group.rotation.z = 0;
    if (c.avatarRef?.frontPlane && copy.pitched) c.avatarRef.frontPlane.rotation.x = 0;
  }

  function adopt(copy) {
    const c = copy.c, s = copy.samples[copy.samples.length - 1], fighting = s.st === 'chase' || s.st === 'searching';
    release(c, copy);
    c.health = Math.max(0.1, s.h);
    c.coopId = copy.spec.u || c.coopId;
    if (c.coopId) shared.set(c.coopId, c); // Whoever ran it before still has it asleep.
    if (!copy.original) for (const key of HOME) { const value = copy.spec.home?.[key]; if (['string', 'number', 'boolean'].includes(typeof value)) c[key] = value; }
    c.state = fighting ? 'chase' : 'idle'; c.targetPlayer = fighting ? deps.getPlayer() : null; c.targetCreature = null;
    c.attackCooldownT = Math.max(num(c.attackCooldownT), 0.6);
    stats.adopted++;
  }

  // The runner is gone, or hands over to us: what we see becomes ours.
  function settle(area) {
    const author = following, taken = new Set(), groups = new Set(), riders = [];
    for (const copy of Array.from(copies.values())) {
      if (copy.author !== author || copy.pet) continue;
      const c = copy.c, own = copy.original ? null : parkedWith(copy.spec?.u);
      if (!c || copy.missingAt || copy.area !== area || !deps.hostileObjects.has(c)) { drop(copy); continue; }
      if (own && (hasOwnDriver(own) || indoors(area)) || !copy.original && (c.isPorakanekiHunter || c.isTribeHunter)) { // Ours goes on, from there.
        if (own) { own.health = Math.max(0.1, c.health); if (!hasOwnDriver(own)) { own.x = c.x; own.y = c.y; own.facing = c.facing; } }
        drop(copy); continue;
      }
      const aboard = copy.samples[copy.samples.length - 1].k;
      adopt(copy);
      if (aboard) riders.push([c, aboard]);
      if (c.coopId) taken.add(c.coopId);
      if (!copy.original && groupOf(c)) groups.add(groupOf(c)); // Ours of the same den or camp would be that pack a second time.
    }
    for (const [c, was] of Array.from(parked)) if (was.area === area && (taken.has(c.coopId) || (!c.coopId && !indoors(area) && groups.has(groupOf(c))))) discard(c);
    following = null; takingOver = false; runningSince = now() - Math.max(SETTLED_MS + GRACE_MS, followedAge); // We carry on an old run.
    window.CoopWagons?.takeOver(author, riders);
    unparkAll();
  }

  // Deaths of creatures other windows still keep a sleeping entity of, also where nobody else is watching.
  function reportGone() {
    let list = null;
    for (const [id, c] of shared) {
      if (c.coopCopy || (c.health > 0 && !deps.hostileObjects.has(c))) { shared.delete(id); continue; }
      if (c.health > 0 && !c._deathTransitionStarted) continue;
      shared.delete(id); (list ||= []).push({ u: id }); if (id[0] === '@') { dead.add(id); spent.add(id); }
    }
    if (list) link.send({ k: 'died', area: null, list });
  }

  function hideRoots(c, hidden) {
    for (const root of [c.avatarRef?.group, c.groundShadow, c._banditToolHolder, c._banditRangedToolHolder, c._banditFlaskToolHolder, c._ringHud, c._banditTrailMesh]) if (root) root.visible = false;
    if (hidden) return;
    const shown = !c._wildlifeVisualLodHidden && !c._denHidden && !c._wildernessLodSleeping;
    if (c.avatarRef?.group) c.avatarRef.group.visible = shown;
    if (c.groundShadow) c.groundShadow.visible = shown;
    if (c._banditToolHolder) c._banditToolHolder.visible = shown; // The pose pass picks between the holders on the next frame.
  }

  // Parking changes only the area id, so nothing that asks "is it here?" sees the creature; its own game keeps the record.
  function park(c) {
    parked.set(c, { area: c.areaId, sleeping: !!c._wildernessLodSleeping });
    window.Combat?.telegraph?.cancel?.(c); window.Combat?.animalAttacks?.cancel?.(c); window.Combat?.cancelStagedForAttacker?.(c);
    window.RangedWeapons?.cancelBanditAction?.(c); window.BanditCombat?.cancelLunge?.(c);
    c._banditAction = null; c.targetPlayer = null; c.vx = c.vy = 0;
    if (c.state === 'chase' || c.state === 'searching') c.state = 'idle';
    c._wildernessLodAreaId = c.areaId; c._wildernessLodSleeping = true; // js/wilderness-simulation-lod.js's record of where a dormant actor lives.
    c.areaId = PARK_AREA;
    c.coopParked = true;
    hideRoots(c, true);
  }
  function unpark(c) {
    const was = parked.get(c);
    if (!was) return;
    parked.delete(c); c.coopParked = false;
    if (!deps.hostileObjects.has(c)) return;
    c.areaId = was.area; c._wildernessLodSleeping = was.sleeping; delete c._wildernessLodAreaId;
    hideRoots(c, false);
  }
  function unparkAll() { for (const c of Array.from(parked.keys())) unpark(c); }

  function parkOwn(area) {
    for (const [c, was] of parked) if (was.area !== area) unpark(c); // We moved on: that area is ours again when we return.
    for (const c of deps.hostileObjects) if (!c.coopCopy && c.areaId === area && !isPrivate(c)) park(c);
  }

  // ── Describing our creatures ──────────────────────────────────────────
  function track(c) {
    let rec = mine.get(c);
    if (!rec) { rec = { num: ++nextNum, json: '', sentAt: -Infinity, seen: false }; mine.set(c, rec); byNum.set(rec.num, c); }
    rec.seen = true;
    return rec;
  }

  function heldPose(c) { // The weapon exactly as the pose pass left it, relative to the body.
    const which = c._banditFlaskActionActive && c._banditFlaskToolHolder ? 2 : c._rangedMode && c._banditRangedToolHolder ? 1 : 0;
    const holder = [c._banditToolHolder, c._banditRangedToolHolder, c._banditFlaskToolHolder][which], group = c.avatarRef?.group;
    if (!holder?.visible || !group?.visible) return null;
    const mesh = holder.children[0], plane = mesh?.userData?.toolPlane, p = holder.position, q = holder.quaternion, g = group.position;
    const out = [which, r3(p.x - g.x), r3(p.y - g.y), r3(p.z - g.z), r4(q.x), r4(q.y), r4(q.z), r4(q.w), r3(mesh?.scale.x ?? 1), r3(plane?.rotation.z ?? 0)];
    return out.every(Number.isFinite) ? out : null;
  }

  // Short keys, sent many times a second. x y a = place and facing; u = support height when it is not the floor; j = hop;
  // q = squash; b = how far a swing turns the body from its facing; g = [x, z] body tilt; p = card pitch; w = weapon; st/tg/f = state, telegraph, flags;
  // h hm s sm o om = health, stamina, footing; af = afflictions.
  function describe(c) {
    const state = { x: r1(c.x), y: r1(c.y), a: r3(num(c.facing)), st: String(c.state || 'idle'), h: r1(num(c.health)), hm: num(c.maxHealth, 1), s: r1(num(c.stamina)), sm: num(c.maxStamina, 1) };
    if (finite(c.footing)) { state.o = r1(c.footing); state.om = num(c.maxFooting, 100); }
    const tg = TELEGRAPH.indexOf(c.telegraphState || null); if (tg > 0) state.tg = tg;
    const leaping = !!c.def?.sprites && window.Combat?.animalAttacks?.isBusy?.(c) && c.currentFrameUrl === c.def.sprites.run?.[0];
    const flags = (c.prone ? FLAG.PRONE : 0) | (c._downed ? FLAG.DOWNED : 0) | (c._rangedMode ? FLAG.RANGED : 0) | (c._banditFlaskActionActive ? FLAG.FLASK : 0)
      | (c._rangedLoaded ? FLAG.LOADED : 0) | (leaping ? FLAG.LEAP_FRAME : 0) | (c._animalSleeping ? FLAG.SLEEPING : 0) | (c._banditLunging ? FLAG.LUNGING : 0) | (c._banditGuardUntil > performance.now() ? FLAG.GUARDING : 0);
    if (flags) state.f = flags;
    const aboard = c._wagonAboard && window.CoopWagons?.spotOfCreature(c); if (aboard) state.k = aboard; // Its place in a wagon (js/vehicles/coop-wagons.js).
    const scaleY = num(c.scaleY, 1); if (Math.abs(scaleY - 1) > 0.01) state.q = r3(scaleY);
    const hop = num(c._banditLungeHopCurrent) + num(c._warningHopY); if (hop > 0.01) state.j = r3(hop);
    const wing = wingsOf(c); // z: [flight pose, dive pitch, carrying], for birds.
    if (wing && c[wing + 'FlightPose']) state.z = [String(c[wing + 'FlightPose']), r3(num(c[wing + 'DivePitchRad'])), c.tzatzulCarrying ? 1 : 0, c.tzatzulInNest ? 1 : 0];
    const group = c.avatarRef?.group;
    if (group && !c._wildlifeVisualsReleased && !c._wildlifeVisualLodHidden) { // Otherwise nothing is drawn here to copy.
      const support = group.position.y - num(c.groundLift, num(c.halfHeight)) * scaleY - hop, floor = deps.floorYAt(c.x, c.y);
      if (finite(support) && (deps.isStacked?.(c.areaId) || !finite(floor) || Math.abs(support - floor) > FLOOR_EPSILON)) state.u = r3(support);
      if (Math.abs(group.rotation.x) > 0.01 || Math.abs(group.rotation.z) > 0.01) state.g = [r3(group.rotation.x), r3(group.rotation.z)];
      const pitch = c.isBandit ? 0 : num(c.avatarRef.frontPlane?.rotation.x); if (Math.abs(pitch) > 0.01) state.p = r3(pitch);
      if (c.isBandit) { const lean = num(group.rotation.y - c.groupRot); if (Math.abs(lean) > 0.01) state.b = r3(lean); const held = heldPose(c); if (held) state.w = held; }
    }
    let afflictions = null;
    for (const id in c.afflictions) if (c.afflictions[id] > 0) (afflictions ||= {})[id] = r1(c.afflictions[id]);
    if (afflictions) state.af = afflictions;
    const effects = c._timedCombatDebuffs; // db: [id, stacks, power, when it ends by our clock].
    if (effects) { const at = clock(); for (const id in effects) if (effects[id].expiresAtMs > at) (state.db ||= []).push([id, effects[id].stacks, r3(effects[id].power), Math.round(now() + effects[id].expiresAtMs - at)]); }
    return state;
  }

  const wingsOf = c => (c.isRuinSkeeri || c.creatureKey === 'skeeri' ? 'skeeri' : ['tzatzul', 'pingdort'].includes(c.creatureKey) ? c.creatureKey : null); // Prefix of their flight fields (js/tzatzul-live-visuals.js).
  const EXTRA = ['isTribeHunter', 'isPorakanekiHunter', 'tribeId', 'isTribeAvenger', 'enemyClass', 'ruinSkeletonTheme', 'veteran', 'wildlifeTier', 'swarmColor', 'visualSizeClass', 'streamVisuals', 'banditCampId', 'isRuinSkeeri', 'tzatzulIdentity',
    'isMineGhoul', 'isGhoulShadowknight', 'mineWyrmWitchType', 'isMineSkeleton', 'isRuinSanctumBoss', 'isHarlyaoLich', 'lichType', 'isSpecialLich', 'specialLichId', 'ruinNoLoot', 'fortMapId', 'maskboundTroop'];
  function specOf(c, n) {
    const extra = {};
    for (const key of EXTRA) { const value = plain(c[key]); if (value !== undefined && value !== null) extra[key] = value; }
    const home = {};
    for (const key of HOME) if (c[key] != null) home[key] = plain(c[key]);
    const spec = { n, name: String(c.name || ''), extra, home, u: c.coopId || null };
    if (c.isBandit) {
      const rig = c.avatarRef?.rigScale;
      Object.assign(spec, { humanoid: true, rank: c.banditRank, tier: c.banditTier, roster: plain(c.rosterRecord), def: plain(c.def),
        rig: rig ? { ...rig, offsetY: num(rig.offsetY) + num(c.avatarRef.spine?.neckDrop) } : null }); // The builder takes the spine's share off again.
    } else Object.assign(spec, { kind: c.creatureKey, genotype: plain(c.genotype) ?? null });
    if (c.isCompanion && !c.banditCompanion) spec.role = c.stableRole || 'companion';
    return spec;
  }

  function publish(area) {
    reportGone();
    const local = deps.getPlayer(), list = [], ids = [];
    let audience = false;
    for (const id of link.peers()) if (link.areaOf(id) === area) { audience = true; break; }
    if (!audience) { if (mine.size) { mine = new Map(); byNum = new Map(); } return; }
    let outranked = false;
    for (const id of link.peers()) if (link.areaOf(id) === area && rankOf(area, id) < rankOf(area, link.selfId)) outranked = true;
    const at = now(), runs = !following && (!outranked || at - runningSince > GRACE_MS) && sharedArea(area); // Outranked by somebody who has just come in: they take over from us.
    busy = false;
    const add = c => {
      const rec = track(c), state = describe(c), json = JSON.stringify(state);
      if (c._banditAction || c.telegraphState || c._banditLunging) busy = true;
      ids.push(rec.num);
      if (json === rec.json && at - rec.sentAt < FULL_MS) return;
      rec.json = json; rec.sentAt = at; state.n = rec.num; list.push(state);
    };
    for (const rec of mine.values()) rec.seen = false;
    if (runs) for (const c of deps.hostileObjects) if (c.areaId === area && !c.coopCopy && c.health > 0 && !c._denHidden && !c._wildernessLodSleeping && !isPrivate(c)) { add(c); if (!c.coopId) c.coopId = keyOf(link.selfId, mine.get(c).num); shared.set(c.coopId, c); }
    for (const c of deps.companionObjects) if (c.areaId === area && !c.coopCopy && (c.health > 0 || c._downed) && c.master === local && !c.banditCompanion && !isPrivate(c)) add(c);
    const died = [];
    for (const [c, rec] of mine) if (!rec.seen) {
      if ((!c.isCompanion || c.banditCompanion) && (c._deathTransitionStarted || c.health <= 0)) died.push({ n: rec.num, u: c.coopId || null, cause: String(c._lethalDamageCause || '').slice(0, 40),
        ...(c._deathTransitionStarted && finite(c.deathTargetX) && finite(c.deathTargetY) ? { x: r1(c.deathTargetX), y: r1(c.deathTargetY), ...(c.deathHadImpulse ? { a: r3(num(c.deathAwayAngle)) } : {}) } : {}) }); // Where the body comes to rest and which way the blow threw it: a random roll.
      mine.delete(c); byNum.delete(rec.num);
    }
    if (died.length) link.send({ k: 'died', area, list: died });
    link.send({ k: 'move', area, t: at, runs, age: runs ? Math.round(at - runningSince) : 0, ...(runs && claims.get(area)?.id === link.selfId ? { cl: claims.get(area).n } : {}), ids, list }, null, { reliable: false });
    stats.sent++;
  }

  // ── Copies ────────────────────────────────────────────────────────────
  function drop(copy) {
    copies.delete(copy.key);
    const c = copy.c; copy.c = null;
    if (!c) return;
    if (copy.original && deps.hostileObjects.has(c)) { // Ours, lent to the runner's creature: put it back where we left it parked.
      release(c, copy);
      c.health = Math.max(0.1, num(copy.samples[copy.samples.length - 1]?.h, c.health)); c.state = 'idle'; c.targetPlayer = null;
      parked.set(c, copy.original); c.coopParked = true; c._wildernessLodAreaId = copy.original.area; c._wildernessLodSleeping = true; c.areaId = PARK_AREA;
      hideRoots(c, true);
      return;
    }
    const had = deps.hostileObjects.delete(c) | deps.companionObjects.delete(c);
    if (had) deps.despawnCreature(c);
  }

  const validState = s => !!s && Number.isSafeInteger(s.n) && finite(s.x) && finite(s.y) && finite(s.a) && finite(s.h) && finite(s.hm)
    && (!s.w || (Array.isArray(s.w) && s.w.length === 10 && s.w.every(Number.isFinite))) && (!s.db || (Array.isArray(s.db) && s.db.length <= 60 && s.db.every(e => Array.isArray(e) && typeof e[0] === 'string' && finite(e[1]) && finite(e[2]) && finite(e[3]))))
    && (!s.k || (Array.isArray(s.k) && s.k.length === 6 && typeof s.k[0] === 'string' && s.k.slice(1).every(Number.isFinite)))
    && (!s.z || (Array.isArray(s.z) && ['perched', 'glide', 'flap', 'hatchling'].includes(s.z[0]) && finite(s.z[1])))
    && (!s.g || (Array.isArray(s.g) && s.g.length === 2 && s.g.every(Number.isFinite)));

  function onMove(author, message) {
    const area = deps.getCurrentArea();
    if (message.area !== area || !finite(message.t) || !Array.isArray(message.list) || !Array.isArray(message.ids)) return;
    if (message.cl) onClaim(author, area, message.cl);
    if (message.runs === true && sharedArea(area)) considerRunner(author, num(message.age));
    const present = new Set(message.ids), missing = [];
    for (const copy of copies.values()) if (copy.author === author) copy.missingAt = present.has(copy.num) ? 0 : copy.missingAt || now();
    for (const s of message.list) {
      if (!validState(s)) continue;
      const key = keyOf(author, s.n);
      if (buried.has(key)) continue;
      let copy = copies.get(key);
      if (!copy) { copy = { key, author, num: s.n, spec: null, pet: false, c: null, original: null, building: false, failedAt: 0, area, samples: [], missingAt: 0, surf: NaN, leapFrame: false, af: null, db: null, guarding: false, held: 0, heldUntil: 0, out: {} }; copies.set(key, copy); }
      const samples = copy.samples, last = samples[samples.length - 1];
      if (last && message.t <= last.t) continue;
      if (last && message.t - last.t > IDLE_GAP_MS) samples.push({ ...last, t: message.t - SEND_MS });
      s.t = message.t; samples.push(s);
      if (samples.length > 40) samples.shift();
      if (!copy.spec && now() - (asked.get(key) ?? -Infinity) > ASK_MS) { asked.set(key, now()); missing.push(s.n); }
    }
    if (missing.length) link.send({ k: 'ask', list: missing }, author);
  }

  function onSpecs(author, list) {
    for (const spec of list) {
      const copy = copies.get(keyOf(author, spec?.n));
      if (!copy || copy.spec) continue;
      copy.spec = spec; copy.pet = !!spec.role; asked.delete(copy.key);
    }
  }

  async function build(copy) {
    const { spec, author } = copy, s = copy.samples[copy.samples.length - 1], area = deps.getCurrentArea();
    const own = copy.pet || following !== author ? null : parkedWith(spec.u);
    if (own && reusable(own, area) && parked.get(own).area === area && (!indoors(area) || sameLook(own, spec))) { // We ran this very creature before.
      copy.original = parked.get(own); parked.delete(own); own.coopParked = false;
      own.areaId = area; own._wildernessLodSleeping = false; delete own._wildernessLodAreaId; hideRoots(own, false);
      show(copy, own, area);
      return;
    }
    copy.building = true;
    let c = null;
    try {
      const extra = { ...spec.extra, state: 'idle', homeX: s.x, homeY: s.y };
      if (spec.humanoid) {
        const cfg = await window.BanditCombat.loadGangConfig();
        c = await window.BanditCombat.makeEntity({ ...cfg, trinketLoadout: null }, spec.rank, spec.tier, s.x, s.y, {
          exactCopy: true, disableCombatClass: true, rosterOverride: spec.roster, preserveRoster: true, defOverride: spec.def, avatarRigScale: spec.rig || undefined, zoneId: area, enemyClass: spec.extra?.enemyClass, extra });
        if (c) Object.assign(c.def, spec.def); // Every roll already happened in the runner's window.
      } else {
        c = deps.makeCreatureEntity(spec.kind, s.x, s.y, { ...extra, genotype: spec.genotype || undefined, name: spec.name, _restoreHerdMasteries: true,
          ...(spec.role ? { isCompanion: true, stableRole: spec.role, master: link.entityOf(author), streamVisuals: false } : {}) });
      }
    } catch (error) { console.warn('[coop-creatures] could not build a copy', spec.kind || spec.rank, error); }
    copy.building = false;
    if (!c) { copy.failedAt = now(); return; }
    if (copies.get(copy.key) !== copy || deps.getCurrentArea() !== area || (!copy.pet && following !== author)) { // Left, died or changed hands meanwhile.
      if (c.isBandit) window.BanditCombat.discardEntity(c); else deps.despawnCreature(c);
      return;
    }
    if (spec.name) c.name = spec.name;
    if (spec.extra?.tzatzulIdentity) c.tzatzulIdentity = spec.extra.tzatzulIdentity; // Its colours.
    show(copy, c, area);
  }

  function show(copy, c, area) {
    c.coopCopy = copy; c.coopOwner = copy.author;
    copy.ownSurface = copy.original ? c.surfaceYOverride : null;
    c.surfaceYOverride = () => (finite(copy.surf) ? copy.surf : deps.floorYAt(c.x, c.y));
    copy.c = c; copy.area = area;
    (copy.pet ? deps.companionObjects : deps.hostileObjects).add(c);
    stats.built++;
  }

  const mix = (a, b, k) => a + (b - a) * k;
  const turn = (a, b, k) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k;
  // The state "a moment ago". Writes into copy.out: nothing is allocated per frame.
  function sampleAt(copy) {
    const samples = copy.samples, at = now() - num(link.offsetOf(copy.author)) - DELAY_MS;
    while (samples.length > 2 && samples[1].t <= at) samples.shift();
    const a = samples[0], b = samples[1], out = copy.out;
    let k = b && at > a.t ? Math.min(1, (at - a.t) / (b.t - a.t)) : 0;
    const jump = b && Math.hypot(b.x - a.x, b.y - a.y) > SNAP_TILES * deps.TILE;
    if (jump && k < 1) k = 0;
    const near = k >= 0.5 ? b : a, c2 = b || a;
    out.near = near; out.ka = a.k; out.kb = c2.k; out.k = k;
    out.x = mix(a.x, c2.x, k); out.y = mix(a.y, c2.y, k); out.a = turn(a.a, c2.a, k);
    out.speed = b && k > 0 && k < 1 && !jump ? Math.hypot(b.x - a.x, b.y - a.y) / ((b.t - a.t) / 1000) : 0;
    out.q = mix(num(a.q, 1), num(c2.q, 1), k); out.j = mix(num(a.j), num(c2.j), k); out.p = mix(num(a.p), num(c2.p), k);
    out.u = finite(a.u) && finite(c2.u) ? mix(a.u, c2.u, k) : num(near.u, NaN);
    out.b = mix(num(a.b), num(c2.b), k);
    out.gx = mix(num(a.g?.[0]), num(c2.g?.[0]), k); out.gz = mix(num(a.g?.[1]), num(c2.g?.[1]), k);
    const wa = a.w, wb = c2.w;
    out.hasW = !!near.w;
    if (near.w) {
      const w = out.w ||= new Array(10), same = wa && wb && wa[0] === wb[0], from = same ? wa : near.w, to = same ? wb : near.w;
      w[0] = near.w[0]; w[8] = near.w[8]; w[9] = near.w[9];
      for (let i = 1; i < 4; i++) w[i] = mix(from[i], to[i], k);
      const sign = from[4] * to[4] + from[5] * to[5] + from[6] * to[6] + from[7] * to[7] < 0 ? -1 : 1; // The short way round.
      let length = 0;
      for (let i = 4; i < 8; i++) { w[i] = mix(from[i], to[i] * sign, k); length += w[i] * w[i]; }
      length = Math.sqrt(length) || 1;
      for (let i = 4; i < 8; i++) w[i] /= length;
    }
    return out;
  }

  // Instead of the AI, once per simulated frame, from game.js's creature loops.
  function tickCopy(c, dt) {
    const copy = c.coopCopy;
    if (!link || !copy?.samples.length) return;
    const s = sampleAt(copy), near = s.near, flags = near.f || 0;
    const aboard = near.k || c.coopSeat ? window.CoopWagons?.placeCopy(c, near.k ? s.ka || near.k : null, s.kb, s.k) : null;
    if (aboard) { s.x = aboard.x * deps.TILE; s.y = aboard.z * deps.TILE; s.u = aboard.y; s.speed = 0; } // Carried by our copy of the wagon.
    const moving = s.speed > 5, heading = moving ? Math.atan2(s.y - c.y, s.x - c.x) : 0;
    const hung = c._hookCaptured || c._hookFlight; // On our own hook: we place it, and its runner follows (js/combat/battle-tactics.js).
    if (hung) copy.ownPlaceUntil = now() + LET_GO_MS;
    if (!(now() < copy.ownPlaceUntil)) {
      c.vx = moving ? Math.cos(heading) * s.speed : 0; c.vy = moving ? Math.sin(heading) * s.speed : 0;
      c.x = s.x; c.y = s.y; c.facing = s.a;
    } else s.u = NaN;
    c.scaleY = s.q; c.state = near.st; c._banditLungeHopCurrent = s.j;
    const health = now() < copy.heldUntil ? Math.min(near.h, copy.held) : near.h;
    if (health < c.health - 0.05) c.hitFlashT = 0.25;
    c.health = Math.max(0.1, health); c.maxHealth = near.hm; c.stamina = num(near.s); c.maxStamina = num(near.sm, 1); // Death is the runner's word (`died`), never a number reaching zero.
    if (finite(near.o)) { c.footing = near.o; c.maxFooting = near.om; }
    c.telegraphState = TELEGRAPH[near.tg || 0] || null;
    if (!hung) c.prone = !!(flags & FLAG.PRONE); c._downed = !!(flags & FLAG.DOWNED); c._animalSleeping = !!(flags & FLAG.SLEEPING); c._banditLunging = !!(flags & FLAG.LUNGING);
    if (copy.af !== near.af && c.afflictions) { copy.af = near.af; for (const id in c.afflictions) c.afflictions[id] = num(near.af?.[id]); }
    copy.guarding = !!(flags & FLAG.GUARDING);
    if (copy.db !== near.db) {
      copy.db = near.db;
      if (near.db) { const at = now() - num(link.offsetOf(copy.author)); window.ResourceSystem?.mirrorTimedDebuffs?.(c, near.db.map(([id, stacks, power, ends]) => [id, stacks, power, (ends - at) / 1000])); }
    }
    if (hung) return;
    const wing = near.z && wingsOf(c);
    if (wing) { c[wing + 'FlightPose'] = near.z[0]; c[wing + 'DivePitchRad'] = near.z[1]; c.tzatzulCarrying = near.z[2] === 1; c.tzatzulInNest = near.z[3] === 1; }
    const support = finite(s.u) ? s.u : deps.floorYAt(c.x, c.y);
    if (aboard) copy.surf = support;
    else if (finite(support)) copy.surf = finite(copy.surf) && Math.abs(support - copy.surf) < 2 ? copy.surf + (support - copy.surf) * Math.min(1, dt * 12) : support;

    window.AnimalVocalizations?.tickCreature?.(c, dt);
    if (deps.updateVisualLod(c)) return;
    c._wildlifeVisualLodJustWoke = true; // Already smoothed by the samples: place it, do not ease after it.
    deps.updateCreatureMesh(c, dt, c.facing);
    const group = c.avatarRef.group;
    if (c.isBandit) {
      c._rangedMode = !!(flags & FLAG.RANGED); c._banditFlaskActionActive = !!(flags & FLAG.FLASK);
      if (c.def.rangedWeaponKey && !!c._rangedLoaded !== !!(flags & FLAG.LOADED)) window.RangedWeapons?.setLoaded?.(c.def.rangedWeaponKey, !!(flags & FLAG.LOADED), c);
      window.BanditCombat.updateToolMesh(c); // Picks the holder and hand grips at rest; the swing itself is the runner's.
      group.rotation.y = c.groupRot + s.b;
      if (s.hasW) placeHeld(c, s.w, group);
    } else {
      if (c.avatarRef.frontPlane && (s.p || copy.pitched)) { c.avatarRef.frontPlane.rotation.x = s.p; copy.pitched = !!s.p; }
      const leap = !!(flags & FLAG.LEAP_FRAME);
      if (leap) { if (!copy.leapFrame) deps.showLeapFrame(c); } else deps.updateCreatureAnimFrame(c, dt, moving);
      copy.leapFrame = leap;
    }
    group.rotation.x = s.gx; group.rotation.z = s.gz;
  }

  function placeHeld(c, w, group) {
    const holder = [c._banditToolHolder, c._banditRangedToolHolder, c._banditFlaskToolHolder][w[0]];
    if (!holder) return;
    holder.position.set(group.position.x + w[1], group.position.y + w[2], group.position.z + w[3]);
    holder.quaternion.set(w[4], w[5], w[6], w[7]);
    const mesh = holder.children[0], plane = mesh?.userData?.toolPlane;
    if (mesh) mesh.scale.x = Math.abs(mesh.scale.x) * (w[8] < 0 ? -1 : 1);
    if (plane) plane.rotation.z = w[9];
  }

  // What a place keeps of its inhabitant: a stand-in that dies counts as it (js/cave-site-system.js, js/ruined-forts.js and js/bandit-cave-barricades.js read these).
  const IDENTITY = ['hideoutSlot', 'hideoutPositionIndex', 'caveSiteMapId', 'caveSiteSignature', 'caveSentry', 'fortMapId', 'fortSentry', 'sanctumCoffin', 'wallCoffin', 'ruinNoLoot'];
  function bury(author, entry) {
    const key = keyOf(author, entry?.n), copy = copies.get(key);
    if (!Number.isSafeInteger(entry?.n)) return;
    buried.add(key); if (buried.size > 400) buried.delete(buried.values().next().value);
    if (!copy) return;
    copies.delete(key);
    const c = copy.c; copy.c = null;
    if (!c || !deps.hostileObjects.has(c)) return;
    c.coopCopy = null; c.coopOwner = null; standAgain(c, copy); window.CoopWagons?.leaveWagon(c); // From here on it is this window's own corpse.
    const own = copy.original ? null : parkedWith(copy.spec?.u); if (own) for (const key of IDENTITY) if (own[key] !== undefined) c[key] = own[key];
    if (copy.original && c.coopId?.[0] === '@') { dead.add(c.coopId); spent.add(c.coopId); }
    if (window.TownMineDescent && !c._mineDescentDeathRolled) { c._mineDescentDeathRolled = true; if (copy.original) window.TownMineDescent.countOthers?.(deps.getCurrentArea(), 0, 1); } // Its own window rolled for the hole.
    c.vx = c.vy = 0; c.health = 0; if (entry.cause) c._lethalDamageCause = String(entry.cause).slice(0, 40);
    stats.died++;
    const tile = deps.TILE, thrown = finite(entry.a); // Falls from where it is drawn here to where the runner's body lies.
    c.deathRestAt = finite(entry.x) && finite(entry.y) && Math.hypot(entry.x - c.x, entry.y - c.y) < SNAP_TILES * 2 * tile ? { x: entry.x, y: entry.y } : null;
    deps.transitionCreatureToDeath(c, thrown ? c.x - Math.cos(entry.a) * tile : c.x, thrown ? c.y - Math.sin(entry.a) * tile : c.y);
    c.deathRestAt = null;
  }

  function onDied(author, message) {
    if (!Array.isArray(message.list)) return;
    for (const entry of message.list.slice(0, 400)) {
      if (message.area && message.area === deps.getCurrentArea()) bury(author, entry);
      if (typeof entry?.u !== 'string') continue;
      if (entry.u[0] === '@' && indoors(deps.getCurrentArea())) dead.add(entry.u);
      for (const c of deps.hostileObjects) if (c.coopId === entry.u && !c.coopCopy && !c._deathTransitionStarted) { lose(c); break; } // We ran it once and left it behind.
    }
  }

  // ── Hits ──────────────────────────────────────────────────────────────
  const attackerRef = attacker => (attacker && mine.get(attacker)?.num) || 0; // 0: the player themself.
  function plainHit(opts) {
    const { attacker, killCreditAttacker, fromCompanion, ...rest } = opts || {};
    const out = plain(rest) || {};
    if (fromCompanion) out.fromCompanion = true;
    return out;
  }

  // Our player or pet hit a copy. Called by damageCreature after this window's own damage bonuses.
  function strike(c, amount, fromX, fromY, knockback, opts) {
    const copy = c.coopCopy;
    if (!link || !copy || !finite(amount)) return false;
    c.hitFlashT = 0.25;
    const loss = num(deps.estimateLoss?.(c, amount, opts, copy.guarding)); // The caller reads "damage dealt" off its health.
    if (loss > 0) { copy.held = Math.max(0.1, c.health - loss); copy.heldUntil = now() + HOLD_MS; c.health = copy.held; }
    link.send({ k: 'hit', n: copy.num, by: attackerRef(opts?.attacker), amount, x: num(fromX, c.x), y: num(fromY, c.y), kb: num(knockback), o: plainHit(opts) }, copy.author);
    stats.hitsSent++;
    return true;
  }

  // One of our creatures hit another window's player. Their window decides what it does to them.
  function strikePlayer(player, amount, fromX, fromY, knockback, opts) {
    if (!link || !simulatesFor(player) || !finite(amount)) return { applied: 0, lethal: false };
    if (opts?.environmentalImpact) return { applied: 0, lethal: false }; // Their own window moves them, so it finds their collisions.
    link.send({ k: 'hurt', by: attackerRef(opts?.attacker), amount, x: num(fromX, player.x), y: num(fromY, player.y), kb: num(knockback), o: plainHit(opts) }, player.coopOwner);
    stats.hurtsSent++;
    return { applied: amount, lethal: false };
  }

  // Buildup added outside a hit (enchantments, ammunition, hazards). Returns what was passed on.
  function afflict(entity, id, amount) {
    if (!link || !finite(amount) || !(amount > 0) || (!entity.coopCopy && !simulatesFor(entity))) return 0;
    link.send({ k: 'afflict', n: entity.coopCopy?.num || 0, id: String(id), amount }, entity.coopOwner);
    return amount;
  }

  // Other things done to a creature or player another window runs: a timed effect, Bleedout, healing, lost Footing.
  // False when nobody will act on it. `data`: see onEffect.
  function sendEffect(entity, op, data) {
    if (!link || (!entity.coopCopy && op !== 'heal' && !simulatesFor(entity))) return false;
    link.send({ k: 'effect', op, n: entity.coopCopy?.num || 0, ...plain(data) }, entity.coopOwner);
    stats.effectsSent++;
    return true;
  }

  function near(author, c) {
    const them = link.entityOf(author);
    if (!them || !c || them.areaId !== deps.getCurrentArea()) return false;
    return author === following || Math.hypot(them.x - c.x, them.y - c.y) <= MAX_HIT_TILES * deps.TILE;
  }
  const attackerFrom = (author, by) => (by ? copies.get(keyOf(author, by))?.c || null : null);

  function onHit(author, message) {
    const c = byNum.get(message.n), amount = message.amount;
    if (!c || !(c.health > 0) || !finite(amount) || amount < 0 || amount > 1e5 || !near(author, c)) { stats.rejected++; return; }
    stats.hitsTaken++;
    deps.damageCreature(c, amount, num(message.x, c.x), num(message.y, c.y), Math.min(5000, Math.max(0, num(message.kb))),
      { ...plainHit(message.o), attacker: attackerFrom(author, message.by) || link.entityOf(author), meleeContactVerified: true });
  }

  function onHurt(author, message) {
    const me = deps.getPlayer(), amount = message.amount;
    if (author !== following || !finite(amount) || amount < 0 || amount > 1e5) { stats.rejected++; return; }
    stats.hurtsTaken++;
    const before = me.health;
    window.DamageAuthority.hit(me, amount, num(message.x, me.x), num(message.y, me.y), Math.min(5000, Math.max(0, num(message.kb))), { ...plainHit(message.o), attacker: attackerFrom(author, message.by) });
    if (me.health < before) hurtLanded = { by: message.by || 0, at: now() };
  }

  function onAfflict(author, message) {
    const target = message.n ? byNum.get(message.n) : author === following ? deps.getPlayer() : null;
    if (!target || target._away || !(target.health > 0) || !finite(message.amount) || !(message.amount > 0) || message.amount > 1e4 || (message.n && !near(author, target))) { stats.rejected++; return; }
    if (Object.hasOwn(window.ResourceSystem?.AFFLICTIONS || {}, message.id)) window.ResourceSystem.addAffliction(target, message.id, message.amount);
  }

  function onEffect(author, message) {
    const R = window.ResourceSystem, me = deps.getPlayer(), { op, a: amount } = message;
    const target = message.n ? byNum.get(message.n) : op === 'heal' || author === following ? me : null;
    if (!R || !target || (target._away && op !== 'heal') || !(target.health > 0) || (target === me && window.PlayerDowned?.isDowned?.()) || !near(author, target)) { stats.rejected++; return; }
    if (op === 'status') {
      if (!Object.hasOwn(R.TIMED_DEBUFFS || {}, message.id) || ![message.s, message.c, message.p].every(finite) || message.s > 120 || message.c > 1000 || message.p > 100) { stats.rejected++; return; }
      R.applyTimedDebuff(target, message.id, message.s, { stacks: message.c, power: message.p, fromX: num(message.x, undefined), fromY: num(message.y, undefined), source: String(message.by || '').slice(0, 60) || undefined });
    } else if (!finite(amount) || !(amount > 0) || amount > 1e4) stats.rejected++;
    else if (op === 'bleedout') R.bleedOut(target, amount, { source: 'co-op' });
    else if (op === 'heal') R.applyHealthRecovery(target, amount);
    else if (op === 'footing') { R.spendFooting(target, amount, String(message.why || 'co-op').slice(0, 40)); if (!(target.footing > 0)) window.HobunjiKnockdown?.ifDepleted?.(target, num(message.x, target.x), num(message.y, target.y)); }
  }

  // ── Arrows and other shots: drawn in the other windows, never able to hit there ──
  function noteShot(p) {
    if (!link || p.areaId !== deps.getCurrentArea()) return;
    let audience = false;
    for (const id of link.peers()) if (link.areaOf(id) === p.areaId) { audience = true; break; }
    if (audience) link.send({ k: 'shot', area: p.areaId, item: p.itemKey, x: r1(p.x), y: r1(p.y), h: r3(p.worldY), a: r4(p.angle), up: r4(p.pitch), player: p.team === 'player' }, null, { reliable: false });
  }
  function onShot(message) {
    if (message.area !== deps.getCurrentArea() || typeof message.item !== 'string' || ![message.x, message.y, message.h, message.a, message.up].every(finite)) return;
    stats.shots++;
    window.RangedWeapons?.showShot?.(message.item, message);
  }

  // One of ours by the number other windows know it by, and the copy of one of theirs.
  const refOf = c => (link && mine.get(c)?.num) || null;
  const copyOf = (author, n) => copies.get(keyOf(author, n))?.c || null;
  const ownOf = (author, n) => { const c = byNum.get(n); return c?.health > 0 && near(author, c) ? c : null; }; // One of ours that `author` may act on.
  let hurtLanded = { by: 0, at: -Infinity }; // Whose last hit on our player took health.

  // ── Session side ──────────────────────────────────────────────────────
  function receive(author, message) {
    if (!deps || !link || !link.entityOf(author)) return;
    switch (message.k) {
      case 'move': onMove(author, message); return;
      case 'ask': {
        const list = [];
        for (const n of Array.isArray(message.list) ? message.list.slice(0, 200) : []) { const c = byNum.get(n); if (c) list.push(specOf(c, n)); }
        if (list.length) link.send({ k: 'spec', list }, author);
        return;
      }
      case 'spec': if (Array.isArray(message.list)) onSpecs(author, message.list); return;
      case 'died': onDied(author, message); return;
      case 'claim': onClaim(author, message.area, message.n); return;
      case 'gone': if (message.area === deps.getCurrentArea() && indoors(message.area) && Array.isArray(message.list)) for (const name of message.list.slice(0, 2000)) if (typeof name === 'string' && name[0] === '@') dead.add(name); return;
      case 'hit': onHit(author, message); return;
      case 'hurt': onHurt(author, message); return;
      case 'afflict': onAfflict(author, message); return;
      case 'effect': onEffect(author, message); return;
      case 'shot': onShot(message); return;
    }
  }

  function frame() {
    if (!deps || !link) return;
    const area = deps.getCurrentArea(), at = now();
    updateFollowing(area);
    if (area !== inArea) { inArea = area; runningSince = at; dead.clear(); spent.clear(); claims.clear(); present = new Set(); }
    if (indoors(area)) {
      for (const [where, claim] of claims) if (claim.id !== link.selfId && link.areaOf(claim.id) !== where) claims.delete(where);
      nameIndoors(area); greet(area); buryKnown();
      if (following) claimIfAlone(area);
    }
    if (following) parkOwn(area); else if (parked.size) unparkAll();
    for (const copy of Array.from(copies.values())) {
      const lost = copy.c && !deps.hostileObjects.has(copy.c) && !deps.companionObjects.has(copy.c); // Cleared with its area.
      if (lost) copy.c = null;
      if (copy.area !== area || (copy.missingAt && at - copy.missingAt > MISSING_MS) || link.areaOf(copy.author) !== area || (copy.spec && !copy.pet && following !== copy.author)) { drop(copy); continue; }
      if (copy.spec && !copy.c && !copy.building && copy.samples.length && !(copy.failedAt && at - copy.failedAt < 5000)) void build(copy);
    }
    if (at - lastSendAt >= (busy ? BUSY_SEND_MS : SEND_MS)) { lastSendAt = at; publish(area); }
  }

  function begin(nextLink) { end(); link = nextLink; }
  function end() {
    if (!link) return;
    if (deps) { stopFollowing(); for (const copy of Array.from(copies.values())) drop(copy); }
    link = null; following = null; lastSendAt = -Infinity; mine = new Map(); byNum = new Map(); buried.clear(); asked.clear(); shared.clear(); dead.clear(); spent.clear(); claims.clear(); inArea = null;
  }

  // May this window's creatures notice and hurt that player? Only once their window shows our creatures.
  const simulatesFor = player => !!link && !following && !!player?.coopOwner && player.coopFollowing === link.selfId && player.areaId === deps?.getCurrentArea();

  window.CoopCreatures = Object.freeze({
    init(injected) { deps = injected; },
    begin, end, receive, frame, tickCopy, strike, strikePlayer, afflict, sendEffect, noteShot, simulatesFor, refOf, copyOf, ownOf, hurtLanded: () => hurtLanded,
    isFollowing: () => following !== null, following: () => following,
    debug: () => ({ following, parked: parked.size, published: mine.size, copies: Array.from(copies.values(), copy => ({ key: copy.key, kind: copy.spec?.kind || copy.spec?.rank || null, pet: copy.pet, built: !!copy.c, x: copy.c?.x, y: copy.c?.y, health: copy.c?.health, state: copy.c?.state })), ...stats }),
  });
})();
