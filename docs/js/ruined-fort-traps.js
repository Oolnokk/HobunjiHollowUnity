// Beast traps left in a ruined fort's passages and in front of its hidden
// chests. They look like the battle tactic's trap but belong to the fort: they
// snap shut on whoever walks in (the player, pets and bandits), hold for a
// moment, and stay sprung until the fort resets. A jump or dodge carries you over.
// js/ruined-forts.js picks the spots and saves which have sprung. Only the
// local player is caught: co-op will need each trap owned by one peer.
(function (root) {
  'use strict';

  const RADIUS = 0.4, HELD_S = 2, DAMAGE = 8, JUMP_CLEARANCE = 0.2;
  let deps = null, site = null; // site: { mapId, traps: [{ x, z, y, visual, t, sprung, victim, left, spring }] }

  function init(injected) { deps = injected; }

  // Seeded spots: one beside each hidden chest, the rest along the passages,
  // never touching one another. `open` is the set of free floor tiles ("c,r").
  function pickSpots(open, chests, passages, rng, total = 6) {
    const chosen = [];
    const clear = (c, r) => open.has(c + ',' + r) && chosen.every(([x, y]) => Math.abs(x - c) + Math.abs(y - r) >= 3);
    const take = list => {
      const free = list.filter(([c, r]) => clear(c, r));
      if (free.length) chosen.push(free[Math.floor(rng() * free.length)]);
      return free.length > 0;
    };
    for (const [c, r] of chests) take([[c + 1, r], [c - 1, r], [c, r + 1], [c, r - 1]]);
    while (chosen.length < total && take(passages)) { /* one per pass */ }
    return chosen;
  }

  function pose(trap) {
    if (trap.visual) root.FurniturePuzzleRuntime?.applyMechanism?.(trap.visual, trap.t);
  }

  async function show(current, scene, THREE) {
    const asset = await root.AuthoredFurniture?.load?.('beastTrap')?.catch(() => null);
    if (!asset || site !== current) return;
    for (const trap of current.traps) {
      const group = root.AuthoredFurniture.buildGroup(asset, 0xCD7F32);
      group.name = 'RuinedFortBeastTrap';
      group.position.set(trap.x, trap.y, trap.z);
      scene.add(group);
      group.userData.puzzleRestTransform = { position: group.position.clone(), quaternion: group.quaternion.clone(), scale: group.scale.clone() };
      group.userData.puzzlePartMeshes = group.userData.meshById;
      trap.visual = group;
      pose(trap);
    }
  }

  // spots: [{ col, row, floorY, sprung, spring() }].
  function build(THREE, scene, mapId, spots) {
    discard();
    const current = site = { mapId, traps: spots.map(s => ({ x: s.col + 0.5, z: s.row + 0.5, y: s.floorY,
      sprung: !!s.sprung, t: s.sprung ? 1 : 0, victim: null, left: 0, spring: s.spring, visual: null })) };
    show(current, scene, THREE);
  }

  function release(trap) {
    if (trap.victim && trap.victim !== deps?.getPlayer?.()) trap.victim._battleTrapHeld = false;
    trap.victim = null;
  }

  function discard() {
    for (const trap of site?.traps || []) release(trap);
    site = null;
  }

  function playerCanTrip(player, floorY) {
    const jump = player._freeJump;
    return !!player && player.health > 0 && !player.dodging && !player.climbing && !player._downed && !player._timeKnockedOut
      && jump?.phase !== 'air' && !(jump && player.physicalFeetY > floorY + JUMP_CLEARANCE);
  }
  const creatureCanTrip = (c, mapId) => c.areaId === mapId && c.health > 0 && !c._battleTrapHeld && !c.dodging && !c._enemyDodge
    && !c.def?.isFlyingSpecies && !c._cliffClimb && !c._knockbackLedgeFall && !c._deathTransitionStarted;

  function snap(trap, victim) {
    trap.sprung = true;
    trap.victim = victim;
    trap.left = HELD_S;
    trap.spring?.();
    const source = root.AudioSystem?.objectSfxSourceAt?.(trap.x, trap.z, site.mapId, trap.y);
    root.AudioSystem?.playObjectSfxKeyIndependentPitch?.('beastTrapMechanism', Math.pow(2, -4 / 12), 1, source);
    const x = trap.x * deps.TILE, y = trap.z * deps.TILE;
    if (victim === deps.getPlayer()) {
      root.CharacterActionLocks?.acquire?.({ owner: 'fort-beast-trap', reason: 'Caught in a beast trap', timeoutMs: HELD_S * 1000,
        participants: [{ id: 'player', channels: ['movement'] }] });
      victim.vx = 0; victim.vy = 0;
      deps.damagePlayer(DAMAGE, x, y, 0, { environmental: true, noStagger: true });
    } else {
      victim._battleTrapHeld = true;
      victim.vx = 0; victim.vy = 0;
      deps.damageCreature(victim, DAMAGE, x, y, 0, { environmental: true, noStagger: true });
    }
  }

  function tick(area, dt) {
    if (!site || !deps) return;
    if (site.mapId !== area) { site.traps.forEach(release); return; } // Nobody is left held behind.
    const reach = RADIUS * deps.TILE, player = deps.getPlayer?.();
    const inside = (who, trap) => Math.hypot(who.x - trap.x * deps.TILE, who.y - trap.z * deps.TILE) <= reach;
    for (const trap of site.traps) {
      if (trap.sprung) {
        if (trap.t < 1) { trap.t = Math.min(1, trap.t + dt / 0.12); pose(trap); }
        if (trap.victim && (trap.left -= dt) <= 0) release(trap);
        continue;
      }
      if (player && playerCanTrip(player, trap.y) && inside(player, trap)) { snap(trap, player); continue; }
      for (const list of [deps.hostileObjects, deps.companions?.() || []]) {
        const c = [...list].find(c => creatureCanTrip(c, area) && inside(c, trap));
        if (c) { snap(trap, c); break; }
      }
    }
  }

  root.RuinedFortTraps = { init, pickSpots, build, tick, discard, debug: () => site?.traps.map(t => ({ x: t.x, z: t.z, sprung: t.sprung, shown: !!t.visual })) || [] };
})(typeof window !== 'undefined' ? window : globalThis);
