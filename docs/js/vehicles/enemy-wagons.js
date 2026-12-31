// Enemy wagons (window.EnemyWagons): a bandit driver and fighters on a wagon that hunts the player.
// js/vehicles/wagon-prototype.js owns the wagon, the bed and every rider in it; BanditCombat owns how each bandit
// fights. This only decides where the wagon goes, and when the crew stays in, hops off or leaps across.
//
// The wagon waits until someone aboard notices the player. On foot, it pulls up and the fighters jump down. In a
// wagon, it draws alongside and they leap over. If the player climbs into its bed the driver keeps going and the
// fighters turn on them; the last one standing lets go of the reins to fight. No driver or shattered wheels: it
// stops and whoever is left gets down.
(() => {
  'use strict';
  if (window.EnemyWagons) return;
  const PULL_UP = 2.6;       // Tiles from a player on foot where it stops.
  const JUMP_DOWN = 4.5;     // Fighters get down within this of them, once it has slowed.
  const ALONGSIDE = 1.5;     // Sideways gap it aims for next to the player's wagon.
  const LEAP = 3.4;          // Fighters try the jump across from here in (WagonCombat decides whether it is on).
  const STUCK_S = 2.2, BACK_OFF_S = 1.1;
  const SPAWN_AT = [9, 11, 13, 7]; // Tiles from the player to look for room.
  const HUNTING = new Set(['chase', 'searching']);

  let deps = null;
  const live = new Set(); // { wagon, members }

  const fit = c => c.health > 0 && !c._downed && !c._deathTransitionStarted;

  // One frame of driving: the simulation's intents. `mind` is this wagon's memory.
  function decide(wagon, mind, dt) {
    const W = window.WagonPrototype, { sim } = wagon;
    const crew = wagon.crew.filter(fit), driver = crew.find(c => wagon.isDriver(c)), fighters = crew.filter(c => c !== driver);
    const slow = Math.abs(sim.speed) < 1;
    if (wagon.broken || !driver) {
      if (slow && !wagon.playerAboard) for (const c of crew) wagon.dismount(c);
      return { brake: true };
    }
    if (wagon.playerAboard) {
      mind.still = 0;
      if (!fighters.length) { wagon.dropReins(); return { brake: true }; }
      return { course: sim.heading, drive: true, hands: false }; // Hands off: the animal finds its own way round things.
    }
    if (!mind.members.some(c => fit(c) && HUNTING.has(c.state))) return { brake: true };

    const px = deps.player.x / deps.TILE, pz = deps.player.y / deps.TILE;
    const dist = Math.hypot(px - sim.x, pz - sim.z);
    if (W.aboard) {
      if (dist < LEAP) for (const c of fighters) if (wagon.leapToPlayer(c)) break;
      const bearing = Math.atan2(pz - sim.z, px - sim.x);
      if (dist > 6 || !mind.side) mind.side = Math.sin(bearing - sim.heading) > 0 ? -1 : 1; // Pass on the side it is already on.
      return keepMoving(wagon, mind, dt, W.steerToward(sim, px - Math.sin(bearing) * ALONGSIDE * mind.side, pz + Math.cos(bearing) * ALONGSIDE * mind.side, 0.8));
    }
    if (dist < JUMP_DOWN && slow) {
      mind.downT = (mind.downT || 0) - dt;
      if (mind.downT <= 0) { // One at a time, the driver last and only when no fighter is left.
        const next = fighters[0] || (mind.members.some(c => c !== driver && fit(c)) ? null : driver);
        if (next) { wagon.dismount(next); mind.downT = 0.35; }
      }
    }
    return keepMoving(wagon, mind, dt, W.steerToward(sim, px, pz, PULL_UP));
  }
  // Wedged against something: back off, turning, and try again.
  function keepMoving(wagon, mind, dt, input) {
    const { sim } = wagon;
    if (mind.backT > 0) {
      mind.backT -= dt;
      return { reverse: true, steer: mind.backSide * 0.6 };
    }
    mind.still = input.drive && Math.abs(sim.speed) < 0.25 ? (mind.still || 0) + dt : 0;
    if (mind.still > STUCK_S) { mind.still = 0; mind.backT = BACK_OFF_S; mind.backSide = -(mind.backSide || 1); }
    return input;
  }

  // Builds a crew of `fighters` plus a driver and puts them on a wagon near the player, or at `at` ({ x, z, heading }).
  // `tier` (0-7) is the bandits' and the wagon's: it carries every upgrade up to it. Resolves to the wagon, or null.
  async function spawn({ tier = 1, fighters = 2, at = null, kind } = {}) {
    const area = deps?.getCurrentArea();
    const cfg = await window.BanditCombat?.loadGangConfig?.();
    if (!cfg || deps.getCurrentArea() !== area) return null;
    const x = deps.player.x, y = deps.player.y, ranks = ['lieutenant', ...Array(Math.max(0, fighters)).fill('grunt')];
    const made = (await Promise.all(ranks.map(rank => window.BanditCombat.makeEntity(cfg, rank, Math.min(3, tier), x, y, {
      zoneId: area, extra: { homeX: x, homeY: y, state: 'idle' } })))).filter(Boolean);
    const discard = () => { for (const c of made) window.BanditCombat.discardEntity?.(c); return null; };
    if (!made.length || deps.getCurrentArea() !== area) return discard(); // Portraits take a while: the player may have left.
    const mind = { members: made };
    const wagon = window.WagonPrototype.spawnDriven({
      at, kind, distances: SPAWN_AT, drive: (w, dt) => decide(w, mind, dt),
      record: { upgrades: (window.WagonUpgrades?.CATALOG || []).filter(e => e.tier <= tier && e.stat !== 'jumpMul').map(e => e.id) },
      onGone: reason => {
        live.delete(entry);
        if (reason !== 'left' && reason !== 'rebuilt') return; // Otherwise they fight on where they stand.
        for (const c of made) if (fit(c) && deps.hostileObjects.delete(c)) deps.despawnCreature(c);
      },
    });
    if (!wagon) return discard();
    const entry = { wagon, members: made };
    live.add(entry);
    made.forEach((c, i) => {
      deps.hostileObjects.add(c);
      if (!wagon.board(c, { reins: i === 0 })) { c.x = (wagon.sim.x + 1.5) * deps.TILE; c.y = (wagon.sim.z + 1.5) * deps.TILE; } // No room in the bed: on foot beside it.
    });
    return wagon;
  }

  function init(injected) {
    deps = injected;
    document.getElementById('devEnemyWagonBtn')?.addEventListener('click', async () => {
      deps.closeMenu();
      const wagon = await spawn({ tier: 1 }).catch(error => { console.error('[Enemy wagon]', error); return null; });
      deps.showToast(wagon ? 'A bandit wagon is near.' : 'No room for a bandit wagon here.', !!wagon);
    });
  }

  window.EnemyWagons = { init, spawn, decide, get list() { return [...live].map(e => e.wagon); } };
})();
