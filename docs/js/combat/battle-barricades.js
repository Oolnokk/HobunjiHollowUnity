// Barricade battle tactic: one-tile walls of the bandit fort gate's jury-rigged
// planking (js/jury-rigged-walls.js) raised in front of the character.
//
// Each is an upright face on the far side of its tile, taller than any playable
// character, with a steep panel leaning on its back that meets it just under the
// top, leaving the face standing proud as a short ridge.
// The player walks up that panel: height follows from position, so stepping
// forward rises to fire over the wall and one step back ducks behind it. Every
// species stops where its own hips sit just above the top (blocksClimb), and
// all of them aim from about the same height. Nobody else can climb it.
//
// This module owns the barricades and their charge pool; js/combat/battle-tactics.js
// owns selection, unlocks and the shared combat button. Collision, shots, sight and
// creature routing come from two WorldCollision boxes: the face, and the ramp's space.
//
// - Each accepted swing or resolved NPC knockback impact bites one hole out of
//   the planks. Five hits break a wall regardless of damage. Enemies hack at
//   a barricade that stops them reaching someone.
// - Fire (torches, thrown torches, burning ground) and real blasts destroy one.
// - Shots only stop: nothing here listens to projectile damage. The player's
//   own, fired from up on the back panel, pass over the wall they stand on.
(() => {
  'use strict';
  const TUNING = Object.freeze({
    maxCharges: 6, rechargeS: 10, // Ten seconds per spent charge; reserves reward restrained deployment.
    maxActive: 6, // Raising another collapses the oldest.
    height: 1.65, // World units. The tallest playable character, the male Longoran, stands 1.56.
    slantDeg: 22, // The back panel's lean from upright.
    ridge: 0.15, // How far the face stands above where that panel meets it.
    hipsAboveTop: 0.06, // Where a climber stops.
    hits: 5, // Weapon swings and NPC knockback impacts share this durability.
    burnS: 5,
    crateBlastRadius: 1.1, // Same cut as the fort gate: a smashed crate's puff is not a blast.
    fireOverSlack: 0.3, // World units under the highest climb from which shots still pass over.
    swingGapS: 0.12, // One swing reaches sweepMelee through several passes in the same instant.
  });
  const INSET = 0.07; // Planks stand just inside the tile, so neighbours' boards do not overlap.
  const BODY_RADIUS = 0.18; // Tiles: just over the player's walking footprint.
  const FACE = Object.freeze({ from: 0.9, to: 0.97 }); // The upright face's depth in its tile, measured from the back: its planks only.
  const PEAK = FACE.to - 0.04; // Depth of the face's planks.
  const MEET = PEAK - 0.035; // Where the back panel's top rests against the back of them, without poking through.
  const SIDE_STEP = 0.35; // How high a step onto the panel from the side may be.
  const BITE_RADIUS = 0.3, MIN_REMNANT = 0.14; // World units: plank removed per hit, and the shortest stub worth keeping.
  const BREACH = Object.freeze({ stuckS: 0.7, reachTiles: 0.75, driftTiles: 0.3, cooldownS: 1.1 }); // Enemies held up by a barricade.

  let deps = null, serial = 0, lastEvent = null;
  let caveMaterial = null; // Unlit planks for dark areas, shared by every barricade there.
  const barricades = []; // Oldest first; all in the current area.
  let owner = null, charges = TUNING.maxCharges, recharge = 0; // Belongs to the character's gear record, like the other tactic pools.
  const lastSwing = new WeakMap(); // actor -> game time of the last swing that counted.
  let stuck = new WeakMap(); // Enemy -> { x, y, t } while it makes no headway.
  let breachScanS = 0;

  const now = () => (window.SimClock?.now?.() ?? performance.now()) / 1000;
  const tilePx = () => deps?.TILE || 64;

  function init(injected) {
    deps = injected;
    window.WorldEvents?.on?.('blast', onBlast);
  }

  // ── Charges ──────────────────────────────────────────────────────
  function syncOwner() {
    const current = deps?.getGearInventory?.() || deps?.getPlayer?.() || null;
    if (current === owner) return;
    owner = current; charges = TUNING.maxCharges; recharge = 0;
    clear();
  }
  function chargeStatus() {
    const full = charges === TUNING.maxCharges;
    return { charges, maxCharges: TUNING.maxCharges, active: barricades.filter(isOwn).length,
      rechargeSeconds: full ? 0 : Math.max(0, TUNING.rechargeS - recharge), rechargeProgress: full ? 1 : recharge / TUNING.rechargeS };
  }
  function chargeDisplayCode() { return charges * 101 + Math.min(99, Math.floor(100 * recharge / TUNING.rechargeS)); } // Same packing as AlchemyFlasks.
  function tickCharges(step) {
    if (charges === TUNING.maxCharges) return;
    recharge += step;
    while (charges < TUNING.maxCharges && recharge + 1e-9 >= TUNING.rechargeS) { charges++; recharge = Math.max(0, recharge - TUNING.rechargeS); }
    if (charges === TUNING.maxCharges) recharge = 0;
  }

  // ── Placement ────────────────────────────────────────────────────
  const slant = Math.tan(TUNING.slantDeg * Math.PI / 180);
  const RAMP_TOP = TUNING.height - TUNING.ridge;
  const RAMP_FOOT = MEET - RAMP_TOP * slant; // Depth the panel starts at, so that its top lands on the face.
  // Position inside a barricade's tile: depth from its back edge, and distance along the wall.
  const local = (b, x, z) => ({ depth: b.dx ? (b.dx > 0 ? x - b.col : b.col + 1 - x) : (b.dz > 0 ? z - b.row : b.row + 1 - z), side: b.dx ? z - b.row : x - b.col });
  const rampRise = depth => Math.max(0, Math.min(RAMP_TOP, (depth - RAMP_FOOT) / slant));
  // The tile box between two depths, on the ground plane.
  function depthBounds(b, from, to) {
    const span = (origin, d) => d > 0 ? [origin + from, origin + to] : d < 0 ? [origin + 1 - to, origin + 1 - from] : [origin, origin + 1];
    const [minX, maxX] = span(b.col, b.dx), [minZ, maxZ] = span(b.row, b.dz);
    return { minX, maxX, minZ, maxZ };
  }
  const isOwn = b => !b.fixed && !b.by; // Not a cave's wall, nor another co-op player's.
  const at = (col, row) => barricades.find(b => b.col === col && b.row === row);

  // The tile faced; once that is boarded up, the ones beside it, nearest the aim
  // first, so repeated presses raise a wall without having to walk along it.
  function candidateTiles(actor) {
    const tile = tilePx(), angle = Number(actor.angle) || 0;
    const ax = Math.cos(angle), az = Math.sin(angle), px = actor.x / tile, pz = actor.y / tile;
    const alongX = Math.abs(ax) >= Math.abs(az);
    const dx = alongX ? Math.sign(ax) : 0, dz = alongX ? 0 : Math.sign(az);
    const climbed = at(Math.floor(px), Math.floor(pz)), step = climbed && climbed.dx === dx && climbed.dz === dz ? 0 : 1; // From up on one, its own row is widened.
    const col = Math.floor(px) + dx * step, row = Math.floor(pz) + dz * step;
    // Which side the aim leans to; dead ahead, the side of the tile the actor stands on.
    const lean = alongX ? (Math.abs(az) > 0.05 ? az : pz - Math.floor(pz) - 0.5) : (Math.abs(ax) > 0.05 ? ax : px - Math.floor(px) - 0.5);
    const side = lean < 0 ? -1 : 1;
    return [0, side, -side, 2 * side, -2 * side].map(o => alongX ? { col, row: row + o, dx, dz } : { col: col + o, row, dx, dz });
  }

  function place(actor) {
    syncOwner();
    if (!deps || charges <= 0) return false;
    const tile = tilePx(), area = deps.getCurrentArea();
    for (const { col, row, dx, dz } of candidateTiles(actor)) {
      if (at(col, row)) continue;
      const x = (col + 0.5) * tile, y = (row + 0.5) * tile;
      const ground = deps.getGroundY?.(x, y);
      if (!Number.isFinite(ground) || deps.canPlaceBarricade?.(col, row) !== true) return false; // The wall ends at the first obstacle.
      if (!stepClear(actor, col, row)) return false;
      const own = barricades.filter(isOwn); // Walls somebody else built do not count.
      if (own.length >= TUNING.maxActive) destroy(own[0], 'oldest');
      const raised = build({ area, col, row, dx, dz, ground });
      window.CoopCombat?.noteWall(raised);
      if (charges === TUNING.maxCharges) recharge = 0;
      charges--;
      window.AudioSystem?.playObjectSfxKeyAt?.('witchBombGroundHit', col + 0.5, row + 0.5, area, ground, { pitch: 0.8, earshotTiles: 14 });
      lastEvent = { kind: 'placed', col, row };
      return true;
    }
    return false;
  }

  // Raised at an actor's toes, the planks would stand in its own footprint: back
  // it off just enough, away from the tile.
  function stepClear(actor, col, row) {
    const tile = tilePx(), x = actor.x / tile, z = actor.y / tile, r = BODY_RADIUS;
    const dx = x - Math.max(col, Math.min(col + 1, x)), dz = z - Math.max(row, Math.min(row + 1, z));
    if (Math.abs(dx) >= r || Math.abs(dz) >= r) return true;
    const alongX = Math.abs(dx) >= Math.abs(dz), sign = Math.sign(alongX ? dx : dz) || -Math.sign(alongX ? col + 0.5 - x : row + 0.5 - z);
    const nx = alongX ? (sign < 0 ? col - r : col + 1 + r) : x, nz = alongX ? z : (sign < 0 ? row - r : row + 1 + r);
    return deps.movePlayerTo?.(nx * tile, nz * tile) !== false;
  }

  // Caves and mines have next to no scene light, so the lit fence-post wood draws
  // black there; show the same PNG unlit and undecoded instead, like cave stone.
  function boardMaterial(T) {
    if (deps.isDarkArea?.() !== true) return undefined; // JuryRiggedWalls' own lit wood.
    if (!caveMaterial) {
      const map = new T.TextureLoader().load('assets/textures/carved_smooth.png');
      const factory = window.HobunjiSpritePngSurface;
      caveMaterial = factory?.makeMaterial
        ? factory.makeMaterial(T, map, 'battle_barricade_unlit', { transparent: false, alphaTest: 0, depthWrite: true })
        : new T.MeshBasicMaterial({ map });
      caveMaterial.side = T.DoubleSide;
    }
    return caveMaterial;
  }

  // dx, dz: the way the face looks, away from its builder.
  function build({ area, col, row, dx, dz, ground }) {
    const height = TUNING.height, b = { height, dx, dz, id: 'battle_barricade_' + (++serial), area, col, row, x: col + 0.5, z: row + 0.5, y: ground,
      hits: 0, group: null, boards: null, pieces: [], target: null, face: null, burnLeft: null, flames: [], disposers: [] };
    const T = window.THREE;
    b.box = new T.Box3(new T.Vector3(col, ground, row), new T.Vector3(col + 1, ground + height, row + 1)); // Combat.meleeHit measures against a real Box3.
    const scene = deps.getActiveScene?.();
    if (scene && window.JuryRiggedWalls) buildVisual(b, scene);
    // Both colliders report the same wall; the confirmed shove owns exactly one hit.
    const impactDescriptor = { kind: 'wood', label: 'Barricade', onKnockback: actor => {
      if (!barricades.includes(b) || actor?.coopOwner || actor === deps.getPlayer?.() || actor.isPlayer === true || window.ActorRegistry?.isPlayer?.(actor)) return;
      if (actor.areaId != null && actor.areaId !== b.area) return;
      strike(b, { x: actor.x / tilePx(), y: b.y + b.height * .5, z: actor.y / tilePx() }, 'knockback');
    } };
    const solid = def => { const made = window.WorldCollision?.registerPhysicalProp?.({ area, owner: b.target, impactDescriptor, ...def }); if (made) b.disposers.push(made.dispose); };
    const playerFooting = (x, z) => b.y + rampRise(local(b, x, z).depth); // The face too: the peak is close enough to touch it.
    solid({ id: b.id, bounds: { ...depthBounds(b, FACE.from, FACE.to), minY: ground - 0.3, maxY: b.box.max.y }, playerFooting }); // Sunk a little, so uneven ground leaves no gap to shoot under.
    solid({ id: b.id + '_ramp', blocksProjectiles: false, standable: false, bounds: { ...depthBounds(b, 0, FACE.from), minY: ground - 0.3, maxY: b.box.max.y }, playerFooting });
    barricades.push(b);
    return b;
  }

  // A wall nobody owns (js/bandit-cave-barricades.js): no charge, no limit, and bandits leave it standing.
  function raiseFixed({ area, col, row, dx, dz, onDestroyed }) {
    if (!deps || deps.getCurrentArea() !== area || at(col, row)) return null;
    const ground = deps.getGroundY?.((col + 0.5) * tilePx(), (row + 0.5) * tilePx());
    if (!Number.isFinite(ground) || !deps.getActiveScene?.()) return null;
    const b = build({ area, col, row, dx, dz, ground });
    b.fixed = true; b.onDestroyed = onDestroyed;
    return b;
  }
  // Raised in another co-op window (js/combat/coop-combat.js): a wall like any other here, but not one of ours to count.
  function raiseShared({ area, col, row, dx, dz, hits, burnLeft, by }) {
    if (!deps || deps.getCurrentArea() !== area || at(col, row)) return false;
    const ground = deps.getGroundY?.((col + 0.5) * tilePx(), (row + 0.5) * tilePx());
    if (!Number.isFinite(ground) || !deps.getActiveScene?.()) return false;
    const player = deps.getPlayer?.();
    if (player) stepClear(player, col, row);
    const b = build({ area, col, row, dx, dz, ground });
    b.by = by;
    for (let i = 0; i < Math.min(hits, TUNING.hits - 1); i++) { b.hits++; bite(b, { x: b.x - dx * 0.5, y: b.y + b.height * 0.55, z: b.z - dz * 0.5 }); }
    if (burnLeft !== null && ignite(b)) b.burnLeft = Math.min(TUNING.burnS, burnLeft);
    return true;
  }
  // A hit, fire or collapse that another window saw. Walls are known by their tile: a cave's own stand in every window.
  function applyShared(what, area, col, row, from, why) {
    const b = at(col, row);
    if (!b || b.area !== area) return;
    if (what === 'hit') strike(b, from, why); else if (what === 'lit') ignite(b); else destroy(b, why);
  }
  // Still up, in the scene being played.
  const standing = b => barricades.includes(b) && b.group?.parent === deps?.getActiveScene?.();
  // Where a shooter stands on the back panel, high enough to fire over the face.
  function postAt(b) {
    const rise = 1.05, depth = RAMP_FOOT + slant * rise, tile = tilePx();
    return { x: (b.x + b.dx * (depth - 0.5)) * tile, y: (b.z + b.dz * (depth - 0.5)) * tile, surfaceY: b.y + rise };
  }

  function buildVisual(b, scene) {
    const T = window.THREE, top = b.y + b.height, foot = b.y - 0.06;
    // A point `depth` into the tile and `along` the wall, counted so that panels wind towards the side they face.
    const point = (depth, along, y) => [b.x + b.dx * (depth - 0.5) + b.dz * along, y, b.z + b.dz * (depth - 0.5) - b.dx * along];
    const half = 0.5 - INSET / 2;
    const rampTop = b.y + RAMP_TOP;
    b.group = window.JuryRiggedWalls.buildGroup(T, [ // No short boards: the ramp has to reach the face, and the face to stand above it.
      { id: 'face', reach: [1, 1.04], corners: [point(PEAK, -half, foot), point(PEAK, half, foot), point(PEAK, half, top), point(PEAK, -half, top)] },
      { id: 'ramp', reach: [1, 1.01], corners: [point(RAMP_FOOT, half, foot), point(RAMP_FOOT, -half, foot), point(MEET, -half, rampTop), point(MEET, half, rampTop)] },
    ], { seed: b.id, material: boardMaterial(T) });
    b.group.name = 'BattleBarricade';
    b.boards = b.group.children.find(child => child.isInstancedMesh);
    const matrix = new T.Matrix4(), color = new T.Color();
    for (let i = 0; i < b.boards.count; i++) {
      b.boards.getMatrixAt(i, matrix);
      const piece = { side: new T.Vector3(), axis: new T.Vector3(), face: new T.Vector3(), foot: new T.Vector3().setFromMatrixPosition(matrix), shade: 1 };
      matrix.extractBasis(piece.side, piece.axis, piece.face); // Columns carry the plank's width, length and thickness.
      if (b.boards.instanceColor) { b.boards.getColorAt(i, color); piece.shade = color.r; }
      b.pieces.push(piece);
    }
    // Fire contact, and the camera's obstacle: the boards' own bounds cover one plank only.
    b.target = new T.Mesh(new T.BoxGeometry(1, b.height, 1), new T.MeshBasicMaterial({ visible: false }));
    b.target.position.set(b.x, b.y + b.height / 2, b.z);
    b.group.add(b.target);
    const face = depthBounds(b, FACE.from, FACE.to); // The whole tile would swallow the view of someone up on it.
    b.face = new T.Mesh(new T.BoxGeometry(face.maxX - face.minX, b.height, face.maxZ - face.minZ), b.target.material);
    b.face.position.set((face.minX + face.maxX) / 2, b.y + b.height / 2, (face.minZ + face.maxZ) / 2);
    b.group.add(b.face);
    scene.add(b.group);
    b.group.updateMatrixWorld(true);
  }

  // ── Damage ───────────────────────────────────────────────────────
  // Takes a ball of planking out where the swing landed: planks crossing it are
  // cut and keep their stubs. Returns the hole's centre.
  function bite(b, from) {
    const T = window.THREE;
    if (!b.boards || !b.pieces.length) return { x: b.x, y: b.y + b.height / 2, z: b.z };
    const center = new T.Vector3(), probe = new T.Vector3(), start = new T.Vector3(from.x, from.y, from.z);
    let best = Infinity;
    for (const piece of b.pieces) for (const t of [0.15, 0.5, 0.85]) { // Nearest planking still standing, so every hit shows.
      const d = probe.copy(piece.foot).addScaledVector(piece.axis, t).distanceToSquared(start);
      if (d < best) { best = d; center.copy(probe); }
    }
    const kept = [];
    for (const piece of b.pieces) {
      const length = piece.axis.length(), along = probe.copy(center).sub(piece.foot).dot(piece.axis) / length;
      const off2 = Math.max(0, probe.lengthSq() - along * along);
      if (off2 >= BITE_RADIUS * BITE_RADIUS) { kept.push(piece); continue; }
      const half = Math.sqrt(BITE_RADIUS * BITE_RADIUS - off2);
      if (along + half <= 0 || along - half >= length) { kept.push(piece); continue; }
      for (const [a, z] of [[0, along - half], [along + half, length]]) {
        if (z - a < MIN_REMNANT) continue;
        kept.push({ ...piece, foot: piece.foot.clone().addScaledVector(piece.axis, a / length), axis: piece.axis.clone().multiplyScalar((z - a) / length) });
      }
    }
    b.pieces = kept;
    redraw(b);
    return center;
  }

  function redraw(b) {
    const T = window.THREE, old = b.boards;
    const boards = new T.InstancedMesh(old.geometry, old.material, b.pieces.length); // Hits are rare; a fresh buffer keeps count and bounds simple.
    const matrix = new T.Matrix4(), color = new T.Color();
    b.pieces.forEach((p, i) => {
      boards.setMatrixAt(i, matrix.makeBasis(p.side, p.axis, p.face).setPosition(p.foot));
      boards.setColorAt(i, color.setScalar(p.shade));
    });
    boards.name = old.name;
    boards.castShadow = old.castShadow; boards.receiveShadow = old.receiveShadow;
    boards.layers.mask = old.layers.mask;
    boards.userData.farmMaterialRole = old.userData.farmMaterialRole;
    window.InstancedMeshBounds?.tag?.(boards);
    b.group.remove(old);
    old.dispose?.();
    b.group.add(boards);
    boards.updateMatrixWorld(true);
    b.boards = boards;
  }

  const hush = fn => (window.CoopCombat ? window.CoopCombat.quietly(fn) : fn()); // Other co-op windows hear it from their own wall.
  function splinter(b, point) { window.CratePiles?.woodBurst?.(b.group?.parent || deps.getActiveScene?.(), point.x, point.y, point.z); }

  function strike(b, from, source = 'melee') {
    b.hits++;
    window.CoopCombat?.noteWallHit(b, from, source);
    const point = bite(b, from);
    hush(() => window.AudioSystem?.playThrownCoverChopSfx?.(point.x * tilePx(), point.z * tilePx(), b.area, point.y));
    lastEvent = { kind: 'hit', id: b.id, hits: b.hits, source };
    if (b.hits >= TUNING.hits) destroy(b, source);
    else splinter(b, point);
  }

  // Every melee swing, by anyone, arrives here through Shattercasks.sweepMelee.
  // One swing damages one barricade: the nearest it reaches.
  function sweepMelee(opts = {}) {
    const actor = opts.actor;
    if (!barricades.length || !actor || opts.lungeContact || opts.debugOnly || actor.isCompanion || !(opts.rangePx > 0) || climbedBy(actor) || actor.rampartPost) return false; // Swings from on top go over it. // The committed swing follows a lunge's contact probe.
    if (now() - (lastSwing.get(actor) ?? -Infinity) < TUNING.swingGapS) return false;
    const tile = tilePx(), ax = actor.x / tile, az = actor.y / tile;
    let nearest = null, best = Infinity;
    for (const b of barricades) {
      const d = gapTo(b, ax, az);
      if ((b.fixed && actor.isBandit) || d >= best || !window.Combat?.meleeHit?.(actor, null, { ...opts, targetBox: b.box, debug: false })) continue;
      nearest = b; best = d;
    }
    if (!nearest) return false;
    lastSwing.set(actor, now());
    strike(nearest, { x: ax, y: nearest.y + nearest.height * 0.65, z: az });
    return true;
  }
  // Does a barricade's face stand between two bodies? Not for a fight with someone up on it.
  function stopsSwing(attacker, target) {
    if (!barricades.length || !attacker) return false;
    const from = window.RangedWeapons?.actorHitbox?.(attacker)?.center, to = window.RangedWeapons?.actorHitbox?.(target)?.center;
    if (!from || !to) return false;
    return barricades.some(b => {
      const plane = (FACE.from + FACE.to) / 2, a = local(b, from.x, from.z), c = local(b, to.x, to.z);
      if ((a.depth - plane) * (c.depth - plane) >= 0) return false;
      const t = (plane - a.depth) / (c.depth - a.depth), side = a.side + (c.side - a.side) * t, y = Math.max(from.y, to.y);
      return side >= 0 && side <= 1 && y >= b.box.min.y && y < b.box.max.y;
    });
  }
  const gapTo = (b, x, z) => Math.hypot(Math.max(b.col - x, 0, x - b.col - 1), Math.max(b.row - z, 0, z - b.row - 1));

  function onBlast({ scope, x, z, y, radius }) {
    if (!(radius > TUNING.crateBlastRadius)) return;
    for (const b of [...barricades]) {
      if (b.area !== scope) continue;
      const dy = Number.isFinite(y) ? y - Math.max(b.box.min.y, Math.min(b.box.max.y, y)) : 0;
      if (Math.hypot(gapTo(b, x, z), dy) <= radius) destroy(b, 'blast');
    }
  }

  function ignite(b) {
    if (!b || b.burnLeft !== null) return false;
    b.burnLeft = TUNING.burnS;
    if (b.group) for (let i = 0; i < 4; i++) {
      const anchor = new window.THREE.Group(), a = i * Math.PI / 2 + 0.6;
      anchor.position.set(b.x + Math.cos(a) * 0.42, b.y + b.height * [0.1, 0.6, 0.3, 0.8][i], b.z + Math.sin(a) * 0.42);
      b.group.add(anchor);
      const flame = window.PersistentGroundFire?.attachCampfireFlame?.(anchor, { scale: 2, rateScale: 0.8 }); // The player's campfire flame.
      if (flame) b.flames.push(flame);
    }
    window.CoopCombat?.noteWallLit(b);
    lastEvent = { kind: 'ignited', id: b.id };
    return true;
  }
  function igniteTorchMelee(area, matches, all = false) {
    let lit = false;
    for (const b of barricades) {
      if (b.area !== area || b.burnLeft !== null || !b.target || !matches(b.target)) continue;
      lit = ignite(b) || lit;
      if (lit && !all) break;
    }
    return lit;
  }
  function igniteTorchSegment(area, start, end, maxT = 1, radius = 0, pass = null) {
    if (!barricades.length) return false;
    const T = window.THREE, box = new T.Box3(), point = new T.Vector3();
    const finish = start.clone().lerp(end, Math.max(0, Math.min(1, maxT)));
    const reach = finish.distanceTo(start), ray = new T.Ray(start, finish.sub(start).normalize());
    let nearest = null, best = reach + 1e-4;
    for (const b of barricades) {
      if (b.area !== area || b.burnLeft !== null || pass?.has(b.id)) continue;
      box.copy(b.box).expandByScalar(Math.max(0.04, radius || 0));
      const d = box.containsPoint(start) ? 0 : ray.intersectBox(box, point)?.distanceTo(start) ?? Infinity;
      if (d <= best) { nearest = b; best = d; }
    }
    return ignite(nearest);
  }

  function remove(b) {
    const i = barricades.indexOf(b);
    if (i < 0) return false;
    barricades.splice(i, 1);
    for (const dispose of b.disposers) dispose();
    for (const flame of b.flames) flame.dispose();
    b.group?.parent?.remove(b.group);
    b.boards?.geometry.dispose(); // Board material is shared and kept.
    b.boards?.dispose?.();
    b.target?.geometry.dispose();
    b.face?.geometry.dispose();
    b.target?.material.dispose();
    return true;
  }
  function destroy(b, reason) {
    const scene = b.group?.parent;
    if (!remove(b)) return;
    window.CoopCombat?.noteWallGone(b, reason);
    b.onDestroyed?.(reason);
    if (scene) for (const h of [0.25, 0.75]) window.CratePiles?.woodBurst?.(scene, b.x, b.y + b.height * h, b.z);
    hush(() => window.AudioSystem?.playWeaponHitSfx?.('blunt', b.x * tilePx(), b.z * tilePx(), b.area, undefined, 'medium', false, b.y + b.height / 2));
    lastEvent = { kind: 'destroyed', id: b.id, reason, hits: b.hits };
  }
  function clear() { while (barricades.length) remove(barricades[barricades.length - 1]); }

  // ── Enemies held up by a barricade ───────────────────────────────
  // Their own routing walks round one when it can. An enemy that gets nowhere
  // while a barricade stands between it and its target takes a swing at it.
  function tickBreach(step, area) {
    breachScanS += step;
    if (breachScanS < 0.1) return;
    const elapsed = breachScanS, tile = tilePx();
    breachScanS = 0;
    for (const c of deps.getHostiles?.() || []) {
      const busy = c.coopCopy || c.areaId !== area || c.state !== 'chase' || !(c.health > 0) || c.prone || c.knockbackT > 0 || c.dodging || c._enemyDodge || c.def?.isFlyingSpecies
        || c._denHidden || c._battleTrapHeld || c._cliffClimb || c.rampartPost || window.Combat?.isStaggered?.(c);
      const s = busy ? null : stuck.get(c);
      if (!s || Math.hypot(c.x - s.x, c.y - s.y) > BREACH.driftTiles * tile) {
        if (busy) stuck.delete(c); else stuck.set(c, { x: c.x, y: c.y, t: 0 });
        continue;
      }
      s.t += elapsed;
      if (s.t < BREACH.stuckS || c.attackCooldownT > 0 || c._banditAction || c._rangedAction || window.Combat?.telegraph?.isBusy?.(c) || window.Combat?.animalAttacks?.isBusy?.(c)) continue;
      const target = c._chunkCombatTarget || c.targetPlayer || deps.getPlayer?.();
      const b = target && blockerBetween(c, target);
      if (!b) continue;
      s.t = 0;
      c.attackCooldownT = BREACH.cooldownS;
      swingAt(c, b);
    }
  }
  function blockerBetween(c, target) {
    const tile = tilePx(), x = c.x / tile, z = c.y / tile, dx = target.x / tile - x, dz = target.y / tile - z;
    let nearest = null, best = BREACH.reachTiles;
    for (const b of barricades) {
      const d = gapTo(b, x, z);
      if (b.fixed || d > best || (b.x - x) * dx + (b.z - z) * dz <= 0) continue;
      nearest = b; best = d;
    }
    return nearest;
  }
  function swingAt(c, b) {
    const tile = tilePx(), px = Math.max(b.col, Math.min(b.col + 1, c.x / tile)), pz = Math.max(b.row, Math.min(b.row + 1, c.y / tile));
    const yaw = Math.atan2(b.z * tile - c.y, b.x * tile - c.x);
    const land = () => {
      if (!barricades.includes(b) || !(c.health > 0) || c.areaId !== b.area || gapTo(b, c.x / tile, c.y / tile) > BREACH.reachTiles + 0.25) return;
      lastSwing.set(c, now()); // The trail below is this same swing.
      window.Combat?.spawnMeleeTrail?.({ actor: c, scene: c.scene, yaw, pitch: 0, rangePx: tile, halfConeRad: 0.6, color: 0xffffff });
      strike(b, { x: px, y: b.y + b.height * 0.55, z: pz });
    };
    c.facing = yaw;
    if (c.isBandit) window.BanditCombat?.swingAtObstacle?.(c, yaw, land);
    else window.Combat?.telegraph?.start?.(c, { windupS: 0.5, strikeS: 0.2, onStrike: land });
  }

  function tick(dt, area) {
    syncOwner();
    const step = Number.isFinite(dt) && dt > 0 ? dt : 0;
    tickCharges(step);
    if (barricades.some(b => b.area !== area)) { // They last as long as the character stays.
      for (const b of [...barricades]) if (b.area !== area) remove(b);
      stuck = new WeakMap();
    }
    if (deps) window.BanditCaveBarricades?.tick(step, area, deps);
    if (!barricades.length) return;
    for (const b of [...barricades]) {
      if (b.burnLeft === null) continue;
      for (const flame of b.flames) flame.update(step);
      b.burnLeft -= step;
      if (b.burnLeft <= 0) destroy(b, 'burned');
    }
    if (step && barricades.length) tickBreach(step, area);
  }

  // ── Climbing the back ────────────────────────────────────────────
  // World height of the ramp under a point; null off it.
  function footingAt(area, x, z) {
    const b = barricades.length ? at(Math.floor(x), Math.floor(z)) : null;
    if (!b || b.area !== area) return null;
    const { depth } = local(b, x, z);
    return depth <= PEAK ? b.y + rampRise(depth) : null;
  }
  const climbedBy = actor => {
    const player = deps?.getPlayer?.();
    if (!actor || actor !== player) return false;
    const tile = tilePx(), x = actor.x / tile, z = actor.y / tile, b = at(Math.floor(x), Math.floor(z));
    return !!b && rampRise(local(b, x, z).depth) > SIDE_STEP;
  };
  // How high this body climbs: until its hips clear the top.
  function climbRise() {
    const hips = Number(deps?.getPlayerHipHeight?.()) || 0.5;
    return Math.max(0, Math.min(RAMP_TOP, TUNING.height + TUNING.hipsAboveTop - hips));
  }
  const climbDepth = () => RAMP_FOOT + slant * climbRise();

  // Up at the top of the climb, looking over: the wall a knockback or lunge can carry the player across
  // (js/wall-tumble.js). Walking and dodging stop there (blocksClimb).
  function perchAt(area, x, z) {
    const b = barricades.length ? at(Math.floor(x), Math.floor(z)) : null;
    if (!b || b.area !== area) return null;
    const { depth } = local(b, x, z), most = climbRise();
    if (!(most > 0.05) || rampRise(depth) < most - 0.12) return null;
    return { dirX: b.dx, dirZ: b.dz, topY: b.box.max.y, landY: b.y, across: 1 - depth + 0.4, clear: 1 - depth + 0.25 };
  }

  // ── Firing from on top ───────────────────────────────────────────
  // The barricades of the wall the player is up on; empty for anyone else.
  function firingOver(actor) {
    if (!barricades.length || !actor || actor !== deps?.getPlayer?.()) return [];
    const tile = tilePx(), x = actor.x / tile, z = actor.y / tile, b = at(Math.floor(x), Math.floor(z));
    if (!b || b.area !== deps.getCurrentArea() || rampRise(local(b, x, z).depth) < climbRise() - TUNING.fireOverSlack) return [];
    return barricades.filter(o => o.area === b.area && o.dx === b.dx && o.dz === b.dz && (b.dx ? o.col === b.col : o.row === b.row));
  }
  // Collider ids a shot this actor looses now flies past, or null.
  function shotPass(actor) {
    const post = actor?.rampartPost?.barricade; // A bandit up on a wall shoots over it too.
    const wall = post ? [post] : firingOver(actor);
    return wall.length ? new Set(wall.map(b => b.id)) : null;
  }
  // The same wall, for the reticle: its planks must not pull the aim onto themselves.
  const aimIgnoreRoots = actor => firingOver(actor).map(b => b.group).filter(Boolean);
  // Would walking to (x, z) carry the player higher than they climb, or onto a ramp through its side?
  // `feetY`: airborne, where only clearing the top gets past that height.
  function blocksClimb(area, x, z, feetY = null) {
    if (!barricades.length) return false;
    const b = at(Math.floor(x), Math.floor(z));
    if (!b || b.area !== area) return false;
    const player = deps.getPlayer?.(), tile = tilePx(), px = player.x / tile, pz = player.y / tile;
    const to = local(b, x, z), from = local(b, px, pz);
    const under = at(Math.floor(px), Math.floor(pz)), same = !!under && under.dx === b.dx && under.dz === b.dz;
    if (same && to.depth <= from.depth) return false; // Backing down or along is always free.
    if (to.depth > climbDepth() + 1e-6) return !(feetY >= b.box.max.y);
    if (Number.isFinite(feetY)) return false; // In flight the ramp's own collision decides.
    if (from.side >= 0 && from.side <= 1) return false; // Straight up from behind.
    return b.y + rampRise(to.depth) - (footingAt(area, px, pz) ?? b.y) > SIDE_STEP;
  }

  // Appends to the camera's obstacle list so the view stays on the player's side.
  function addCameraObstacles(area, meshes) {
    for (const b of barricades) if (b.area === area && b.face) meshes.push(b.face);
    return meshes;
  }

  window.BattleBarricades = { TUNING, init, place, raiseFixed, raiseShared, applyShared, list: () => barricades, standing, postAt, tick, clear, sweepMelee, stopsSwing, igniteTorchMelee, igniteTorchSegment, addCameraObstacles, footingAt, blocksClimb, perchAt, shotPass, aimIgnoreRoots, chargeStatus, chargeDisplayCode,
    debugSnapshot: () => ({ lastEvent, ...chargeStatus(), barricades: barricades.map(b => ({ id: b.id, area: b.area, col: b.col, row: b.row, dx: b.dx, dz: b.dz, y: b.y, height: b.height, hits: b.hits, burnLeft: b.burnLeft, planks: b.pieces.length })) }) };
})();
