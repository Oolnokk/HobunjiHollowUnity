// Barricade battle tactic: tile-sized boxes of the bandit fort gate's jury-rigged
// planking (js/jury-rigged-walls.js) raised in front of the character.
//
// This module owns the barricades and their charge pool; js/combat/battle-tactics.js
// owns selection, unlocks and the shared combat button. Collision, shots, sight and
// creature routing all come from one WorldCollision box per barricade.
//
// - Melee: every accepted swing bites one hole out of the planks. The number of
//   swings decides the outcome, never their damage. Enemies hack at a barricade
//   that stops them reaching someone.
// - Fire (torches, thrown torches, burning ground) and real blasts destroy one.
// - Shots only stop: nothing here listens to projectile damage.
(() => {
  'use strict';
  const TUNING = Object.freeze({
    maxCharges: 6, rechargeS: 2, // Flask-style pool; flasks take 8 s a charge.
    maxActive: 6, // Raising another collapses the oldest.
    height: 0.8, // Only when the builder's body cannot be measured: see raisedHeight().
    hits: 5, // Melee swings to bring one down.
    burnS: 5,
    crateBlastRadius: 1.1, // Same cut as the fort gate: a smashed crate's puff is not a blast.
    swingGapS: 0.12, // One swing reaches sweepMelee through several passes in the same instant.
  });
  const INSET = 0.07; // Planks stand just inside the tile, so neighbours' boards do not overlap.
  const BODY_RADIUS = 0.18; // Tiles: just over the player's walking footprint.
  const BITE_RADIUS = 0.3, MIN_REMNANT = 0.14; // World units: plank removed per hit, and the shortest stub worth keeping.
  const BREACH = Object.freeze({ stuckS: 0.7, reachTiles: 0.75, driftTiles: 0.3, cooldownS: 1.1 }); // Enemies held up by a barricade.

  const OVER_LIP = Object.freeze({ reachTiles: 1, clear: 0.2 });

  let deps = null, serial = 0, lastEvent = null;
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
    return { charges, maxCharges: TUNING.maxCharges, active: barricades.length,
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
  const at = (col, row) => barricades.find(b => b.col === col && b.row === row);

  // The tile faced; once that is boarded up, the ones beside it, nearest the aim
  // first, so repeated presses raise a wall without having to walk along it.
  function candidateTiles(actor) {
    const tile = tilePx(), angle = Number(actor.angle) || 0;
    const ax = Math.cos(angle), az = Math.sin(angle), px = actor.x / tile, pz = actor.y / tile;
    const alongX = Math.abs(ax) >= Math.abs(az);
    const col = Math.floor(px) + (alongX ? Math.sign(ax) : 0), row = Math.floor(pz) + (alongX ? 0 : Math.sign(az));
    // Which side the aim leans to; dead ahead, the side of the tile the actor stands on.
    const lean = alongX ? (Math.abs(az) > 0.05 ? az : pz - Math.floor(pz) - 0.5) : (Math.abs(ax) > 0.05 ? ax : px - Math.floor(px) - 0.5);
    const side = lean < 0 ? -1 : 1;
    return [0, side, -side, 2 * side, -2 * side].map(o => alongX ? { col, row: row + o } : { col: col + o, row });
  }

  function place(actor) {
    syncOwner();
    if (!deps || charges <= 0) return false;
    const tile = tilePx(), area = deps.getCurrentArea();
    for (const { col, row } of candidateTiles(actor)) {
      if (at(col, row)) continue;
      const x = (col + 0.5) * tile, y = (row + 0.5) * tile;
      const ground = deps.getGroundY?.(x, y);
      if (!Number.isFinite(ground) || deps.canPlaceBarricade?.(col, row) !== true) return false; // The wall ends at the first obstacle.
      if (!stepClear(actor, col, row)) return false;
      if (barricades.length >= TUNING.maxActive) destroy(barricades[0], 'oldest');
      build(area, col, row, ground, raisedHeight(actor));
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

  // Chest-high to whoever raises it: it hides them crouched (js/player-crouch.js) and clears
  // their standing shot, whichever the species.
  const raisedHeight = actor => window.PlayerCrouch?.coverHeight?.(actor) || TUNING.height;

  function build(area, col, row, ground, height) {
    const b = { height, id: 'battle_barricade_' + (++serial), area, col, row, x: col + 0.5, z: row + 0.5, y: ground,
      hits: 0, group: null, boards: null, pieces: [], target: null, burnLeft: null, flames: [], disposeCollision: null };
    const T = window.THREE;
    b.box = new T.Box3(new T.Vector3(col, ground, row), new T.Vector3(col + 1, ground + height, row + 1)); // Combat.meleeHit measures against a real Box3.
    const scene = deps.getActiveScene?.();
    if (scene && window.JuryRiggedWalls) buildVisual(b, scene);
    b.disposeCollision = window.WorldCollision?.registerPhysicalProp?.({ id: b.id, area, owner: b.target,
      bounds: { minX: b.box.min.x, maxX: b.box.max.x, minY: ground - 0.3, maxY: b.box.max.y, minZ: b.box.min.z, maxZ: b.box.max.z } })?.dispose || null; // Sunk a little, so uneven ground leaves no gap to shoot under.
    barricades.push(b);
    return b;
  }

  function buildVisual(b, scene) {
    const T = window.THREE, top = b.y + b.height, foot = b.y - 0.06;
    const x0 = b.col + INSET, x1 = b.col + 1 - INSET, z0 = b.row + INSET, z1 = b.row + 1 - INSET;
    const wall = (id, ax, az, bx, bz) => ({ id, corners: [[ax, foot, az], [bx, foot, bz], [bx, top, bz], [ax, top, az]] });
    b.group = window.JuryRiggedWalls.buildGroup(T, [ // Wound so the cross-planks fall inside.
      wall('s', x0, z1, x1, z1), wall('e', x1, z1, x1, z0), wall('n', x1, z0, x0, z0), wall('w', x0, z0, x0, z1)], { seed: b.id });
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
    // Fire contact and camera obstacle: the boards' own bounds cover one plank only.
    b.target = new T.Mesh(new T.BoxGeometry(1, b.height, 1), new T.MeshBasicMaterial({ visible: false }));
    b.target.position.set(b.x, b.y + b.height / 2, b.z);
    b.group.add(b.target);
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

  function splinter(b, point) { window.CratePiles?.woodBurst?.(b.group?.parent || deps.getActiveScene?.(), point.x, point.y, point.z); }

  function strike(b, from) {
    b.hits++;
    const point = bite(b, from);
    window.AudioSystem?.playThrownCoverChopSfx?.(point.x * tilePx(), point.z * tilePx(), b.area, point.y);
    lastEvent = { kind: 'hit', id: b.id, hits: b.hits };
    if (b.hits >= TUNING.hits) destroy(b, 'melee');
    else splinter(b, point);
  }

  // Every melee swing, by anyone, arrives here through Shattercasks.sweepMelee.
  // One swing damages one barricade: the nearest it reaches.
  function sweepMelee(opts = {}) {
    const actor = opts.actor;
    if (!barricades.length || !actor || opts.lungeContact || opts.debugOnly || actor.isCompanion || !(opts.rangePx > 0)) return false; // The committed swing follows a lunge's contact probe.
    if (now() - (lastSwing.get(actor) ?? -Infinity) < TUNING.swingGapS) return false;
    const tile = tilePx(), ax = actor.x / tile, az = actor.y / tile;
    let nearest = null, best = Infinity;
    for (const b of barricades) {
      const d = gapTo(b, ax, az);
      if (d >= best || !window.Combat?.meleeHit?.(actor, null, { ...opts, targetBox: b.box, debug: false })) continue;
      nearest = b; best = d;
    }
    if (!nearest) return false;
    lastSwing.set(actor, now());
    strike(nearest, { x: ax, y: nearest.y + nearest.height * 0.65, z: az });
    return true;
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
  function igniteTorchSegment(area, start, end, maxT = 1, radius = 0) {
    if (!barricades.length) return false;
    const T = window.THREE, box = new T.Box3(), point = new T.Vector3();
    const finish = start.clone().lerp(end, Math.max(0, Math.min(1, maxT)));
    const reach = finish.distanceTo(start), ray = new T.Ray(start, finish.sub(start).normalize());
    let nearest = null, best = reach + 1e-4;
    for (const b of barricades) {
      if (b.area !== area || b.burnLeft !== null) continue;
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
    b.disposeCollision?.();
    for (const flame of b.flames) flame.dispose();
    b.group?.parent?.remove(b.group);
    b.boards?.geometry.dispose(); // Board material is shared and kept.
    b.boards?.dispose?.();
    b.target?.geometry.dispose();
    b.target?.material.dispose();
    return true;
  }
  function destroy(b, reason) {
    const scene = b.group?.parent;
    if (!remove(b)) return;
    if (scene) for (const h of [0.25, 0.75]) window.CratePiles?.woodBurst?.(scene, b.x, b.y + b.height * h, b.z);
    window.AudioSystem?.playWeaponHitSfx?.('blunt', b.x * tilePx(), b.z * tilePx(), b.area, undefined, 'medium', false, b.y + b.height / 2);
    lastEvent = { kind: 'destroyed', id: b.id, reason };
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
      const busy = c.areaId !== area || c.state !== 'chase' || !(c.health > 0) || c.prone || c.knockbackT > 0 || c.dodging || c._enemyDodge || c.def?.isFlyingSpecies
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
      if (d > best || (b.x - x) * dx + (b.z - z) * dz <= 0) continue;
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
    if (!barricades.length) return;
    if (barricades[0].area !== area) { clear(); stuck = new WeakMap(); return; } // They last as long as the character stays.
    for (const b of [...barricades]) {
      if (b.burnLeft === null) continue;
      for (const flame of b.flames) flame.update(step);
      b.burnLeft -= step;
      if (b.burnLeft <= 0) destroy(b, 'burned');
    }
    if (step && barricades.length) tickBreach(step, area);
  }

  // Weapons are held below the lip of a chest-high wall. Someone standing right behind
  // one fires over it from eye level: raises `position` (world units) when they can.
  function liftShot(actor, position) {
    if (!barricades.length || !actor || !position) return position;
    const tile = tilePx(), x = actor.x / tile, z = actor.y / tile, ax = Math.cos(actor.angle || 0), az = Math.sin(actor.angle || 0);
    let lip = -Infinity;
    for (const b of barricades) {
      if (gapTo(b, x, z) <= OVER_LIP.reachTiles && (b.x - x) * ax + (b.z - z) * az > 0) lip = Math.max(lip, b.box.max.y);
    }
    const wanted = lip + OVER_LIP.clear;
    if (position.y >= wanted) return position;
    const body = window.RangedWeapons?.actorHitbox?.(actor)?.standing;
    if (body && wanted <= body.topY) position.y = wanted; // Too short to see over: the wall takes the shot.
    return position;
  }

  // Appends to the camera's obstacle list so the view stays on the player's side.
  function addCameraObstacles(area, meshes) {
    for (const b of barricades) if (b.area === area && b.target) meshes.push(b.target);
    return meshes;
  }

  window.BattleBarricades = { TUNING, init, place, tick, clear, sweepMelee, igniteTorchMelee, igniteTorchSegment, addCameraObstacles, liftShot, chargeStatus, chargeDisplayCode,
    debugSnapshot: () => ({ lastEvent, ...chargeStatus(), barricades: barricades.map(b => ({ id: b.id, area: b.area, col: b.col, row: b.row, y: b.y, height: b.height, hits: b.hits, burnLeft: b.burnLeft, planks: b.pieces.length })) }) };
})();
