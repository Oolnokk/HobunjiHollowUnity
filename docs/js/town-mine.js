(() => {
  'use strict';

  const CONFIG_URL = 'config/town-mine.json'; // Used to keep mine balance, entrance placement, ore tiers, and ladder costs outside game.js.
  const FLOOR_PREFIX = 'map_i_town_mine_f_'; // Used to recognize procedural mine areas without confusing them with animal dens.
  const SAFE_ROOM_ID = 'map_i_town_mine_safe'; // Used as the permanent hub between town and unlocked tier shortcuts.
  let configPromise = null; // Used to share the single mine-config request among map loading, loot gating, and diagnostics.
  let deps = null; // Used by runtime progression helpers while pure generation remains independently testable.
  let progression = { deepestFloor: 0, unlockedShortcutTiers: [], townValue: 0, improvements: [], discoveredOreKeys: [], unlockedMineTier: 1, learnedKeystoneRecipes: [] }; // Used as the world-member mine progression and permanent ore-recipe discovery saved alongside inventory and quests.
  const MIN_TOTHIUM_ICICLES = 8; // Minimum hazard density requested by the Tothium planner; used by layout recovery.
  const MIN_KANTHIUM_PATCHES = 3; // Minimum legal puddles required for a Kanthium layout before accepting it.
  const MIN_HRONIUM_LAVA_TILES = 6; // Minimum legal lava coverage for a Hronium layout.
  const floorVisitCounts = new Map(); // Used to give every entry a fresh layout/content seed instead of treating a numbered floor as a permanent map.
  const ghoulBgmFloorIds = new Set(); // Generated floors whose actual spawn plan contains at least one Ghoul.
  const GHOUL_BGM_TRACK = { url: 'assets/audio/music/bgm/bgm_just_beyond_the_torchlight.ogg', volumeMultiplier: 2, exclusiveSoundtrack: true }; // Ghoul-floor music deliberately plays at twice the ordinary BGM base level and keeps its existing soundtrack ownership while it is playing.

  function init(injectedDeps) { deps = injectedDeps; }

  let readyConfig = null; // Lets hired mining roll ore synchronously on the game clock.
  function loadConfig() {
    if (!configPromise) {
      configPromise = fetch(CONFIG_URL)
        .then(response => {
          if (!response.ok) throw new Error(`Town mine config HTTP ${response.status}`);
          return response.json();
        })
        .then(config => (readyConfig = config))
        .catch(error => {
          console.error('[town-mine] config load failed', error);
          return null;
        });
    }
    return configPromise;
  }

  function floorFromMapId(mapId) {
    if (typeof mapId !== 'string' || !mapId.startsWith(FLOOR_PREFIX)) return null;
    const floor = Number(mapId.slice(FLOOR_PREFIX.length)); // Used to derive tier/content rules from the stable floor map id.
    return Number.isInteger(floor) && floor >= 1 && floor <= 100 ? floor : null;
  }

  function mapIdForFloor(floor) {
    const safeFloor = Math.max(1, Math.min(100, Math.floor(Number(floor) || 1))); // Used to prevent malformed transitions from escaping the authored 100-floor range.
    return FLOOR_PREFIX + String(safeFloor).padStart(3, '0');
  }

  function tierForFloor(floor) {
    return Math.max(1, Math.min(10, Math.floor((Math.max(1, floor) - 1) / 10) + 1));
  }

  // ── Cavern headroom by depth ─────────────────────────────────────────────
  // Relative ceiling height rises gently and continuously (no jump at a band
  // edge): floor 1 = 1.00x, floor 61 = 2.40x, floor 90 ~= 3.08x. Measured carve
  // headroom is ~1.43*s - 0.43 for sculpt scale s, so s = (H + 0.43) / 1.43.
  // Deeper bands also gain local vaults; keystone floors raise one over the
  // chamber sanctum so the Great Door always fits under its roof.
  const CEILING_GROWTH_PER_FLOOR = 1.4 / 60;
  const CHAMBER_VAULT_SLOT = Object.freeze([12, 0]); // Just in front of the door row, [forward, lateral].
  const CHAMBER_MIN_SCULPT_SCALE = 2.3; // Peak sculpt scale giving >= ~4.3 measured headroom along the door row for the 3.74-tall door.
  function ceilingHeightForFloor(floor) {
    return 1 + CEILING_GROWTH_PER_FLOOR * (Math.max(1, Math.min(100, Number(floor) || 1)) - 1);
  }
  function caveHeightOptionsForFloor(floor) {
    const relative = ceilingHeightForFloor(floor);
    const heightScale = Math.round(((relative + 0.43) / 1.43) * 1000) / 1000;
    const tier = tierForFloor(floor);
    const vaultCount = tier >= 7 ? 3 : tier >= 4 ? 2 : tier >= 2 ? 1 : 0;
    const options = { heightScale, vaultCount, vaultBoost: 1.3 };
    if (isBoundaryFloor(floor)) {
      options.chamberVaultSlot = CHAMBER_VAULT_SLOT.slice();
      options.vaultBoost = Math.max(options.vaultBoost, Math.ceil((CHAMBER_MIN_SCULPT_SCALE / heightScale) * 100) / 100);
    }
    if (!options.vaultCount && !options.chamberVaultSlot) delete options.vaultBoost;
    return options;
  }

  // Every ingredient any structural alloy needs; a rare roll on any floor can
  // surface one, so no structural metal is ever impossible to make.
  const STRUCTURAL_INGREDIENT_ORE_KEYS = Object.freeze(['copper', 'tinCopper', 'mushistonite', 'tin', 'arsenic', 'lead']);
  function structuralOreKey(rng, tierOreKeys, config) {
    const chance = Number(config?.rareIngredientOreChance ?? 0.08);
    if (rng() < chance) return STRUCTURAL_INGREDIENT_ORE_KEYS[Math.floor(rng() * STRUCTURAL_INGREDIENT_ORE_KEYS.length)];
    return tierOreKeys[Math.floor(rng() * tierOreKeys.length)];
  }
  function reforgeOreKeyForTier(tier) {
    const material = window.MetalReinforcement?.REFORGE_MATERIALS?.find(m => m.mineTier === tier);
    return material?.obtainable ? material.key : null; // Adamaercium stays sealed.
  }
  function reforgeOreSlots(rng, rockCount, oreKey, config) {
    const slots = new Set();
    if (!oreKey || rockCount < 1) return slots;
    const [min, max] = Array.isArray(config?.reforgeOreRocksPerFloor) ? config.reforgeOreRocksPerFloor : [1, 2];
    const want = Math.min(rockCount, Math.max(0, Math.floor(min + rng() * (max - min + 1))));
    const candidates = [];
    for (let i = 0; i < rockCount; i++) if (i % 3 !== 0) candidates.push(i); // Never displace an ordinary ore node.
    while (slots.size < Math.min(want, candidates.length)) slots.add(candidates[Math.floor(rng() * candidates.length)]);
    return slots;
  }
  // ── Tier access (the single authority) ───────────────────────────────────
  // deepestFloor = exploration record; unlockedMineTier = permission (floors
  // 1..10*T); learnedKeystoneRecipes = terminal discoveries; unlockedShortcutTiers =
  // purchased ladders. Ruin ore rewards and metal rarity read unlockedMineTier.
  const MAX_ENTERABLE_TIER = 9; // Floors 91-100 (Adamaercium) stay sealed.
  const MAX_ENTERABLE_FLOOR = MAX_ENTERABLE_TIER * 10;
  function unlockedMineTier() {
    return Math.max(1, Math.min(MAX_ENTERABLE_TIER, Math.floor(Number(progression.unlockedMineTier) || 1)));
  }
  function canEnterFloor(floor) {
    const f = Math.floor(Number(floor) || 0);
    return f >= 1 && f <= MAX_ENTERABLE_FLOOR && f <= unlockedMineTier() * 10;
  }
  function isBoundaryFloor(floor) { return Number.isInteger(floor) && floor >= 10 && floor <= MAX_ENTERABLE_FLOOR && floor % 10 === 0; }
  // Keystone of tier T: forged from T's upgrade ore plus some of T+1's (from ruins).
  function keystoneForTier(tier) {
    const mats = window.MetalReinforcement?.REFORGE_MATERIALS || [];
    const current = mats.find(m => m.mineTier === tier), next = mats.find(m => m.mineTier === tier + 1);
    if (!current || !next || !next.obtainable || tier >= MAX_ENTERABLE_TIER) return null;
    return { tier, material: current.key, itemKey: 'keystone_' + current.key, label: current.label + ' Keystone',
      ingredients: { ['ore_' + current.key]: 20, ['ore_' + next.key]: 5 }, unlocksTier: tier + 1 };
  }
  function hasLearnedKeystone(tier) {
    const k = keystoneForTier(tier);
    return !!k && progression.learnedKeystoneRecipes.includes(k.material);
  }
  function learnKeystoneRecipe(tier) {
    const k = keystoneForTier(tier);
    if (!k) return { ok: false, sealed: true, message: 'The passage beyond remains sealed.' };
    if (progression.learnedKeystoneRecipes.includes(k.material)) return { ok: true, known: true, keystone: k, message: `You already know how to forge the ${k.label}.` };
    progression.learnedKeystoneRecipes.push(k.material);
    deps?.save?.();
    return { ok: true, keystone: k, message: `The terminal's cipher resolves: you learn to forge the ${k.label}.` };
  }
  // Explicit developer action only: never infer this reset from save age or depth.
  function resetTierPermissions() {
    const area = deps?.getCurrentArea?.(); // Reject active mine geometry rather than relocking a door around the player.
    if (window.__hobunjiGameStarted !== true || !area || typeof deps?.save !== 'function') {
      return { ok: false, message: 'Load a world before resetting mine permissions.' };
    }
    if (floorFromMapId(area) !== null) {
      return { ok: false, message: 'Leave the numbered mine floors (return to the mine hub or town) before resetting.' };
    }
    const previousTier = unlockedMineTier(); // Used to restore the prior live permission if the canonical member save fails.
    if (previousTier === 1) return { ok: true, message: 'Mine permissions are already at Tier 1 (Floors 1–10).' };
    progression.unlockedMineTier = 1; // The explicit saved tier overrides legacy depth/ladder grandfathering on every subsequent load.
    try {
      if (deps.save() !== true) throw new Error('Member save did not confirm success.');
    } catch (error) {
      progression.unlockedMineTier = previousTier;
      window.__farmLog?.('[town-mine] Permission reset failed: ' + String(error?.message || error), 'warn', 'mine');
      return { ok: false, message: 'Mine permission reset could not be saved; previous permissions restored.' };
    }
    window.__farmLog?.('[town-mine] Mine permissions reset from Tier ' + previousTier + ' to Tier 1 for the active member.', 'info', 'mine');
    return { ok: true, message: 'Mine permissions saved: Floors 1–10 only. Ladders, deepest floor, recipes and inventory retained.' };
  }

  // Consumes one keystone to permanently open tier T+1. Later visits need none.
  function useKeystone(tier) {
    const k = keystoneForTier(tier);
    if (!k) return { ok: false, sealed: true, message: 'The passage beyond remains sealed.' };
    if (unlockedMineTier() > tier) return { ok: true, alreadyOpen: true, message: 'The Great Door stands open.' };
    if (unlockedMineTier() < tier) return { ok: false, message: 'This door belongs to a tier you have not reached.' };
    const have = Math.max(0, Number(deps?.inventory?.[k.itemKey]) || 0);
    if (have < 1) return { ok: false, needsKeystone: true, keystone: k, message: `The Great Door needs a ${k.label}.` };
    deps.inventory[k.itemKey] = have - 1;
    progression.unlockedMineTier = k.unlocksTier;
    deps?.refreshInventory?.();
    deps?.save?.();
    return { ok: true, unlocked: k.unlocksTier, message: `The ${k.label} fits. Tier ${k.unlocksTier} of the mine is open for good.` };
  }
  // Boundary floors carve a two-room chamber into the cave (the layout lives in
  // MineKeystoneChamber; CavernSculptor reserves it before sculpting). Its
  // cells are reserved so rocks, enemies and holes never cover them, and the
  // door span, terminal and pillars collide. If the carve could not fit the
  // chamber, the pieces fall back to a clear patch of ordinary floor.
  function placeKeystoneChamber(floorNumber, safeTiles, excluded, generated) {
    const tier = tierForFloor(floorNumber);
    const sealed = !keystoneForTier(tier);
    const carved = window.MineKeystoneChamber?.place?.(generated.chamber, { floor: generated.floor, tier, floorNumber, sealed });
    if (carved) {
      for (const key of carved.reserved) excluded.add(key);
      return carved;
    }
    return placeFallbackChamber(floorNumber, tier, sealed, safeTiles, excluded, generated);
  }
  // Fallback: the door on the clear cell farthest from the arrival exits with
  // the terminal two rows in front and the pillars flanking it, clear of the
  // door's four-tile span.
  function placeFallbackChamber(floorNumber, tier, sealed, safeTiles, excluded, generated) {
    const safe = new Set(safeTiles.map(([c, r]) => `${c},${r}`));
    const exits = generated.exitTiles?.length ? generated.exitTiles : [[generated.exitCol, generated.exitRow]];
    const distance = (c, r) => Math.min(...exits.map(([ec, er]) => Math.abs(ec - c) + Math.abs(er - r)));
    let best = null, bestDistance = -1;
    for (const [col, row] of safeTiles) {
      let clear = true;
      for (let dc = -3; dc <= 3 && clear; dc++) for (let dr = 0; dr <= 2 && clear; dr++) {
        const key = `${col + dc},${row + dr}`;
        if (!safe.has(key) || excluded.has(key)) clear = false;
      }
      const d = clear ? distance(col, row) : -1;
      if (d > bestDistance) { best = [col, row]; bestDistance = d; }
    }
    if (!best) [best] = safeTiles.filter(([c, r]) => !excluded.has(`${c},${r}`)).sort((a, b) => distance(b[0], b[1]) - distance(a[0], a[1]));
    if (!best) return null;
    const [col, row] = best;
    // The normal rectangular fallback fits every prop. In a cramped
    // emergency fallback, never add a pillar inside rock or on an occupied
    // tile; retain the original door/terminal progression fallback.
    const occupied = new Set([`${col},${row + 2}`]);
    for (let dc = -2; dc <= 2; dc++) occupied.add(`${col + dc},${row}`);
    const pillarSlots = [];
    for (const [slot, dc, dr] of [[0,-3,1],[1,3,1],[2,-3,2],[3,3,2]]) {
      const c = col + dc, r = row + dr, key = `${c},${r}`;
      if (safe.has(key) && !excluded.has(key) && !occupied.has(key)) {
        pillarSlots.push({ slot, col:c, row:r });
        occupied.add(key);
      }
    }
    for (let dc = -3; dc <= 3; dc++) for (let dr = 0; dr <= 2; dr++) excluded.add(`${col + dc},${row + dr}`);
    const piece = (id, itemKey, c, r, extra = {}) => ({ id, itemKey, col: c, row: r, rotY: 0, postX: 0, postY: 0, postZ: 0, postScale: 1,
      mineChamberPiece: true, mineChamberTier: tier, ...extra });
    return {
      info: { floor: floorNumber, tier, doorCol: col, doorRow: row, sealed, carved: false, rotY: 0 },
      furniture: [
        piece('f_mine_keystone_door', 'mineGreatDoorFurniture', col, row, { mineChamberSealed: sealed }),
        piece('f_mine_keystone_terminal', 'mineKeystoneTerminalFurniture', col, row + 2),
        ...pillarSlots.map(p => piece('f_mine_cipher_pillar_' + ['l','r','far_l','far_r'][p.slot], 'mineCipherPillarFurniture', p.col, p.row, { mineCipherSlot: p.slot })),
      ],
      colliders: [[col - 2, row], [col - 1, row], [col, row], [col + 1, row], [col + 2, row], [col, row + 2], ...pillarSlots.map(p => [p.col,p.row])],
    };
  }
  // Interactables for the three chamber pieces (wired through game.js's
  // BUILDING_FIXTURE_INTERACTABLES like the safe-room ladder).
  function chamberTierHere() {
    const floor = floorFromMapId(deps?.getCurrentArea?.());
    return isBoundaryFloor(floor) ? tierForFloor(floor) : null;
  }
  function makeKeystoneTerminalInteractable() {
    return {
      getButtons: () => [{ icon: '🔣', label: 'Read the Terminal', action: 'obj_mine_terminal', style: 'primary', allowed: chamberTierHere() != null }],
      onAction(action) {
        if (action !== 'obj_mine_terminal') return { ok: false, message: 'Unknown action.' };
        const tier = chamberTierHere();
        if (tier == null) return { ok: false, message: 'The terminal is dark.' };
        const result = learnKeystoneRecipe(tier);
        if (result.ok && !result.known) deps?.refreshInventory?.();
        return { ok: result.ok, message: result.message };
      },
    };
  }
  function makeGreatDoorInteractable() {
    return {
      getButtons: () => {
        const tier = chamberTierHere();
        const k = tier != null ? keystoneForTier(tier) : null;
        const open = tier != null && unlockedMineTier() > tier;
        return [{ icon: '🚪', label: !k ? 'Great Door (sealed)' : open ? 'Pass through the Great Door' : `Unlock with ${k.label}`, action: 'obj_mine_great_door', style: 'primary', allowed: tier != null }];
      },
      onAction(action) {
        if (action !== 'obj_mine_great_door') return { ok: false, message: 'Unknown action.' };
        const floor = floorFromMapId(deps?.getCurrentArea?.());
        const tier = chamberTierHere();
        if (tier == null) return { ok: false, message: 'The door will not move.' };
        const result = useKeystone(tier);
        if (result.ok && canEnterFloor(floor + 1)) deps?.travelToFloor?.(floor + 1);
        return { ok: result.ok, message: result.message };
      },
    };
  }
  function makeCipherPillarInteractable() {
    return {
      getButtons: () => [{ icon: '🗿', label: 'Study the Cipher Pillar', action: 'obj_mine_cipher', style: 'secondary', allowed: true }],
      onAction(action) {
        if (action !== 'obj_mine_cipher') return { ok: false, message: 'Unknown action.' };
        const tier = chamberTierHere();
        const k = tier != null ? keystoneForTier(tier) : null;
        return { ok: true, message: k ? 'A strange writing system you cannot identify. Perhaps the terminal can make sense of it.' : 'A strange writing system you cannot identify.' };
      },
    };
  }

  // Grandfather pre-keystone saves: the band of the deepest floor reached, or
  // the band a purchased ladder already leads into, whichever is deeper.
  function grandfatheredTier(deepestFloor, shortcutTiers) {
    const byFloor = deepestFloor > 0 ? tierForFloor(deepestFloor) : 1;
    const byLadder = shortcutTiers.length ? Math.max(...shortcutTiers) + 1 : 1;
    return Math.max(1, Math.min(MAX_ENTERABLE_TIER, Math.max(byFloor, byLadder)));
  }

  function seededRng(seedText) {
    if (window.WildernessMapGenerator?.makeRng) return window.WildernessMapGenerator.makeRng(seedText);
    let state = 2166136261; // Used as the deterministic fallback seed when the wilderness generator has not loaded yet.
    for (let index = 0; index < seedText.length; index++) state = Math.imul(state ^ seedText.charCodeAt(index), 16777619) >>> 0;
    return () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
  }

  function pickSeparatedTiles(rng, floorTiles, excluded, count) {
    const candidates = floorTiles.filter(([col, row]) => !excluded.has(`${col},${row}`)); // Used as the remaining legal scatter area for rocks and enemies.
    const picks = [];
    while (picks.length < count && candidates.length) {
      const index = Math.floor(rng() * candidates.length); // Used to remove each selected tile so a floor never double-stacks content.
      const tile = candidates.splice(index, 1)[0];
      if (picks.some(([col, row]) => Math.hypot(col - tile[0], row - tile[1]) < 2.2)) continue;
      picks.push(tile);
    }
    return picks;
  }

  // A cramped cave can run out of separated, wall-clear tiles: ordinary rocks are picked first from the same pool, and
  // on a cave with 8 or fewer wall-clear tiles they took all of it, so a floor planned with ghouls spawned none (the
  // encounter count, BGM and floor-clear progress then disagreed with the plan). Fill the shortfall in steps, keeping
  // the exit, nest, camp, chamber and hazard reservations: (1) wall-clear tiles without the spacing rule, (2) any
  // walkable tile, (3) as a last resort the tile of a plain Stone rock (never an ore or reforge deposit), which is
  // removed. Normal caves never reach this, so their rocks and spawns are unchanged.
  function fillCrampedEnemyTiles(rng, picks, count, excluded, safeFloor, floor, oreRocks) {
    if (picks.length >= count) return picks;
    const taken = new Set(picks.map(([col, row]) => `${col},${row}`));
    for (const pool of [safeFloor, floor]) {
      const candidates = pool.filter(([col, row]) => !excluded.has(`${col},${row}`) && !taken.has(`${col},${row}`));
      while (picks.length < count && candidates.length) {
        const [tile] = candidates.splice(Math.floor(rng() * candidates.length), 1);
        taken.add(`${tile[0]},${tile[1]}`);
        picks.push(tile);
      }
    }
    for (let index = oreRocks.length - 1; picks.length < count && index >= 0; index--) {
      const rock = oreRocks[index];
      if (rock.oreKind !== 'stone' || taken.has(`${rock.col},${rock.row}`)) continue;
      oreRocks.splice(index, 1);
      taken.add(`${rock.col},${rock.row}`);
      picks.push([rock.col, rock.row]);
    }
    return picks;
  }

  function placementSafeTiles(floorTiles) {
    const floorSet = new Set(floorTiles.map(([col, row]) => `${col},${row}`)); // Used to reject wall-edge tiles where organic cavern triangles can visually overlap a spawned rock.
    return floorTiles.filter(([col, row]) => {
      for (let rowOffset = -1; rowOffset <= 1; rowOffset++) {
        for (let colOffset = -1; colOffset <= 1; colOffset++) {
          if (!floorSet.has(`${col + colOffset},${row + rowOffset}`)) return false;
        }
      }
      return true;
    });
  }

  // Per-floor encounter mix. Floors 11..60: Ghouls + natural (non-planebent) Skeeri; floors
  // 61..90: tradition-themed Mao'ao skeletons + a planebent Skeeri flock. Both the total and
  // the humanoid:Skeeri split are rolled per visit, so floors range from bird-heavy to undead-heavy.
  function encounterPlan(floor, rng) {
    if (floor <= 3) return { kinds: rng() < 0.2 ? ['grehlr'] : [], skeeri: 0, tradition: null };
    if (floor <= 10) return { kinds: [], skeeri: 0, tradition: null };
    const tier = tierForFloor(floor); // Mine enemies advance in successive 10-floor bands, not by town upgrades.
    const tradition = window.UndergroundEnvironment?.mineTraditionForFloor?.(floor) || null;
    let total, minSkeeri, minHumanoids;
    if (tradition) {
      const [lo, hi] = window.MineSkeeriFlock?.POPULATION?.[tradition] || [9, 15];
      total = lo + Math.floor(rng() * (hi - lo + 1)); // Planebent bands: 9-15, 12-18, 15-21 enemies in all.
      minSkeeri = 3; minHumanoids = 2; // Three planebent genotypes need three birds.
    } else {
      const base = 3 + Math.floor((floor - 11) / 6); // 3 on floor 11, growing to 11 by floor 60.
      total = Math.max(3, Math.round(base * (0.75 + rng() * 0.6)));
      minSkeeri = 2; minHumanoids = 1;
    }
    const skeeriShare = 0.2 + rng() * 0.6; // Anywhere from mostly undead to mostly birds.
    const skeeri = Math.max(minSkeeri, Math.min(total - minHumanoids, Math.round(total * skeeriShare)));
    const humanoids = total - skeeri;
    if (tradition) return { kinds: Array.from({ length: humanoids }, () => 'mao-ao-skeleton'), skeeri, tradition, skeeriShare };
    const kinds = Array.from({ length: humanoids }, () => 'ghoul'); // Base undead roster, then occasional promoted encounters.
    if (tier >= 4 && rng() < 0.30) kinds[Math.floor(rng() * kinds.length)] = 'ghoul-shadowknight'; // Lieutenants begin one tier after spear ghouls.
    if (tier >= 5 && rng() < 0.28) {
      const ordinary = kinds.findIndex(kind => kind === 'ghoul');
      if (ordinary >= 0) kinds[ordinary] = 'ghoul-wyrm-witch'; // Wyrm-witches begin one tier after Shadowknights.
    }
    return { kinds, skeeri, tradition: null, skeeriShare };
  }
  const enemyPlan = (floor, rng) => encounterPlan(floor, rng).kinds; // Kept for older callers/tests.

  function hasReturnLadder(floor) {
    return floor === 1; // Shortcut destinations deliberately do not provide a return route; the utility menu remains the run escape.
  }

  async function synthesizeFloorMapData(mapId, options = {}) {
    const floorNumber = floorFromMapId(mapId); // Used as the authoritative progression number for this procedural floor.
    if (!floorNumber) return null;
    const config = await loadConfig();
    if (!config) return null;

    const visit = (floorVisitCounts.get(mapId) || 0) + 1;
    floorVisitCounts.set(mapId, visit);
    const visitSeed = typeof options?.seed === 'string' && options.seed ? options.seed
      : `${mapId}_visit_${visit}_${Date.now()}_${Math.floor(Math.random() * 0x7fffffff)}`; // Fresh live visits; explicit seed allows exact replay.
    const mixedFloor = floorNumber >= 11 && floorNumber <= 90 && typeof window.MineSkeeriFlock?.plan === 'function'; // The real mixed encounter generator needs a usable layout.
    const planarTradition = typeof window.MinePlanarEnvironment?.plan === 'function'
      ? window.UndergroundEnvironment?.mineTraditionForFloor?.(floorNumber) : null; // Recover deficient hazard layouts independently of flock availability.
    const requiresCarvedChamber = isBoundaryFloor(floorNumber) && typeof window.MineKeystoneChamber?.place === 'function' && typeof window.MineKeystoneChamber?.footprint === 'function'; // Boundary floors must not silently accept an uncarved or missing progression room.
    const maxAttempts = mixedFloor || planarTradition || requiresCarvedChamber ? 3 : 1; // Retry only deficient layouts, including floor 10.
    let chosen = null; // Retain the least deficient candidate if every bounded retry fails.
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const seed = attempt ? `${visitSeed}_retry_${attempt}` : visitSeed; // Independent deterministic layout/content streams for each attempt.
      const candidate = buildFloorAttempt(mapId, floorNumber, config, seed);
      const issues = mixedFloor ? encounterPlacementIssues(candidate.data, floorNumber) : [];
      if (requiresCarvedChamber) {
        const chamber = candidate.data.mineKeystoneChamber; // Prefer a real carved room to the legacy furniture-only fallback.
        const issue = !chamber ? 'missing keystone chamber' : !chamber.carved ? 'uncarved keystone chamber' : null;
        if (issue && !issues.includes(issue)) issues.push(issue);
      }
      const hazardIssue = planarLayoutIssue(candidate.data.planarEnvironment, planarTradition);
      if (hazardIssue) issues.push(hazardIssue);
      candidate.data.mineGenerationSeed = seed;
      candidate.data.mineGenerationRequestedSeed = visitSeed;
      candidate.data.mineGenerationAttempt = attempt + 1;
      candidate.data.mineGenerationIssues = issues;
      if (!chosen || betterFloorCandidate(candidate.data, chosen.data)) chosen = candidate;
      if (!issues.length) break;
      window.__farmLog?.(`[mine-generation] ${seed}: ${issues.join('; ')}`, 'warn');
    }
    floorSeeds.set(mapId, visitSeed); // Names this build of the floor for co-op windows (js/coop-indoors.js).
    const data = chosen.data; // Only the accepted layout may mutate persistent camp or BGM state.
    if (data.mineGenerationIssues.length) window.__farmLog?.(`[mine-generation] exhausted ${maxAttempts} attempts for ${visitSeed}; selected ${data.mineGenerationSeed}: ${data.mineGenerationIssues.join('; ')}`, 'warn', 'mine');
    else if (data.mineGenerationAttempt > 1) window.__farmLog?.(`[mine-generation] recovered ${visitSeed} on attempt ${data.mineGenerationAttempt} (${data.mineGenerationSeed})`, 'info', 'mine');
    window.WildernessCampfire?.relocateForGeneratedMineFloor?.(mapId, chosen.safePlacementFloor);
    if (data.mineEnemySpawns.some(spawn => spawn.kind.startsWith('ghoul'))) ghoulBgmFloorIds.add(mapId);
    else ghoulBgmFloorIds.delete(mapId);
    return data;
  }

  function planarLayoutDeficit(environment, tradition = environment?.tradition) {
    if (tradition === 'tothal') return Math.max(0, MIN_TOTHIUM_ICICLES - (environment?.icicles?.length || 0));
    if (tradition === 'kanthic') return Math.max(0, MIN_KANTHIUM_PATCHES - (environment?.plasmPatches?.length || 0));
    if (tradition === 'hronal') return Math.max(0, MIN_HRONIUM_LAVA_TILES - (environment?.lavaTiles?.length || 0));
    return 0;
  }

  function planarLayoutIssue(environment, tradition) {
    if (!planarLayoutDeficit(environment, tradition)) return null;
    if (tradition === 'tothal') return `icicles ${environment?.icicles?.length || 0}/${MIN_TOTHIUM_ICICLES}`;
    if (tradition === 'kanthic') return `plasm patches ${environment?.plasmPatches?.length || 0}/${MIN_KANTHIUM_PATCHES}`;
    if (tradition === 'hronal') return `lava tiles ${environment?.lavaTiles?.length || 0}/${MIN_HRONIUM_LAVA_TILES}`;
    return null;
  }

  function betterFloorCandidate(next, previous) {
    // On exhaustion, progression and the presence of an actual encounter outweigh the number of cosmetic/layout defects.
    const rank = data => [
      Number(data.mineGenerationIssues.includes('missing keystone chamber') || data.mineGenerationIssues.includes('no descent sources')),
      Number(data.mineGenerationIssues.includes('uncarved keystone chamber')),
      Number(data.mineEnemySpawns.length === 0),
      data.mineGenerationIssues.length,
      Math.max(0, data.mineEncounterMix.humanoids - data.mineEnemySpawns.length),
      Math.max(0, (data.skeeriFlock?.target || 0) - (data.skeeriFlock?.birds?.length || 0)),
      planarLayoutDeficit(data.planarEnvironment),
    ]; // Compared lexicographically only on rejected/recovery candidates, never in a frame loop.
    const a = rank(next), b = rank(previous);
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
    return false;
  }

  function encounterPlacementIssues(data, floorNumber) {
    const issues = []; // Used for bounded recovery and mobile/CI seed diagnostics.
    const mix = data.mineEncounterMix;
    const flock = data.skeeriFlock;
    const natural = floorNumber <= 60;
    if (isBoundaryFloor(floorNumber) && !data.mineKeystoneChamber) issues.push('missing keystone chamber');
    if (data.mineCanDescend && !data.oreRocks.length && !data.mineEnemySpawns.length && !flock?.birds?.length) issues.push('no descent sources');
    if (data.mineEnemySpawns.length !== mix.humanoids || data.mineEnemySpawns.length < (natural ? 1 : 2)) {
      issues.push(`humanoids ${data.mineEnemySpawns.length}/${mix.humanoids}`);
    }
    if (!flock || flock.birds.length < (natural ? 1 : Math.max(3, flock.target - 2))) {
      issues.push(`Skeeri ${flock?.birds?.length || 0}/${flock?.target || 0}`);
    }
    if (natural && !flock?.nest) issues.push('missing natural nest');
    if (!natural && flock?.target >= 4 && new Set(flock.birds.map(bird => bird.region)).size < 2) issues.push('missing second flock region');
    return issues;
  }

  function buildFloorAttempt(mapId, floorNumber, config, visitSeed) {
    const chamberFootprint = isBoundaryFloor(floorNumber) ? window.MineKeystoneChamber?.footprint?.() : null; // Floors 10..90 reserve the keystone chamber before sculpting.
    const generated = window.CavernGenerator.generateCavernFloor(`${visitSeed}_layout`, { fast: true, cache: false, exteriorMouth: false, ...caveHeightOptionsForFloor(floorNumber), ...(chamberFootprint ? { chamberFootprint } : {}) }); // Uses Mine Fast without retaining every regenerated visit in the Den cache.
    const surface = window.CavernGenerator.floorSurfaceMap?.(generated.floor, generated.mesh); // One indexed sample per candidate, shared by placement, flight clearance and the accepted scene.
    const rng = seededRng(`${visitSeed}_content`);
    const tier = tierForFloor(floorNumber); // Used to select ore identity and enemy progression in ten-floor bands.
    const excluded = new Set(generated.exitTiles.map(([col, row]) => `${col},${row}`)); // Used to keep the entrance clear of rocks and enemies.
    const safePlacementFloor = placementSafeTiles(generated.floor); // Used for content only; every generated floor tile remains walkable, but edge-adjacent cells no longer hide rocks inside sculpted geometry.
    const persistedCampfire = window.WildernessCampfire?.previewMineFloorCampfire?.(mapId, safePlacementFloor) || window.WildernessCampfire?.serialize?.(); // Reserve the candidate camp location without mutating a rejected floor.
    if (persistedCampfire?.mapId === mapId) excluded.add(`${Math.floor(persistedCampfire.x)},${Math.floor(persistedCampfire.z)}`);
    const keystoneChamber = isBoundaryFloor(floorNumber) ? placeKeystoneChamber(floorNumber, safePlacementFloor, excluded, generated) : null; // Floors 10..90: the only way onward.
    window.MineKeystoneChamber?.fitPillarHeadroom?.(keystoneChamber, generated.mesh, surface);
    // Floors 61..90: Tothium ice/icicles, Hronium lava streams or Kanthium plasm, planned around
    // everything already reserved (exit, campfire, chamber). Hazard and icicle
    // tiles then leave the rock and enemy pools.
    const planarEnvironment = window.MinePlanarEnvironment?.plan?.({ floorNumber, floor: generated.floor, safeFloor: safePlacementFloor,
      reserved: new Set(excluded), exit: [generated.exitCol, generated.exitRow], mesh: generated.mesh, floorSurface: surface, rng: seededRng(`${visitSeed}_planar`) }) || null;
    for (const tile of planarEnvironment?.lavaTiles || []) excluded.add(`${tile.col},${tile.row}`);
    for (const spike of planarEnvironment?.icicles || []) excluded.add(`${spike.col},${spike.row}`);
    for (const [col, row] of (planarEnvironment?.plasmPatches || []).flat()) excluded.add(`${col},${row}`);
    const encounter = encounterPlan(floorNumber, rng); // Humanoid kinds + Skeeri count for this visit.
    // Skeeri roosts, flight clearance and (natural floors) the brood nest are computed once here.
    const skeeriFlock = encounter.skeeri > 0 ? window.MineSkeeriFlock?.plan?.({ floorNumber, floor: generated.floor, safeFloor: safePlacementFloor,
      reserved: new Set(excluded), exit: [generated.exitCol, generated.exitRow], mesh: generated.mesh, floorSurface: surface, rng: seededRng(`${visitSeed}_skeeri`), seed: visitSeed,
      count: encounter.skeeri, tradition: encounter.tradition || 'natural', genotypes: encounter.tradition ? 3 : 1, nest: !encounter.tradition }) || null : null;
    if (encounter.skeeri > 0 && !skeeriFlock?.birds?.length) { // No roost fits this cave: those Skeeri become humanoids.
      encounter.kinds.push(...Array.from({ length: encounter.skeeri }, () => encounter.tradition ? 'mao-ao-skeleton' : 'ghoul'));
    }
    if (skeeriFlock?.nest) excluded.add(`${skeeriFlock.nest.col},${skeeriFlock.nest.row}`); // Keep rocks and enemies off the nest.
    const ordinaryRockCount = Math.min(safePlacementFloor.length, Math.max(8, Math.min(24, Math.round(generated.floor.length / 7)))); // Used to make searching for a weak patch a real mining process without sealing the cave.
    const ordinaryTiles = pickSeparatedTiles(rng, safePlacementFloor, excluded, ordinaryRockCount);
    const tierOreKeys = config.oreTierOreKeys?.[tier - 1] || ['copper']; // Used to provide elemental ores rather than impossible alloy-bearing rocks.
    const reforgeOreKey = reforgeOreKeyForTier(tier); // This band's upgrade ore (null where none is obtainable yet).
    const reforgeSlots = reforgeOreSlots(rng, ordinaryTiles.length, reforgeOreKey, config); // Stone-node indices that become upgrade-ore deposits.
    const oreRocks = ordinaryTiles.map(([col, row], index) => {
      const oreKey = reforgeSlots.has(index) ? reforgeOreKey
        : index % 3 === 0 ? structuralOreKey(rng, tierOreKeys, config) : null; // Used by drops and the masked rock-texture recolor; null denotes an ordinary Stone node.
      return { col, row, oreKind: oreKey || 'stone', oreKey, mineFloor: floorNumber };
    });
    const enemyKinds = encounter.kinds; // Used to apply the requested quiet opening followed by increasingly large ghoul groups.
    const enemyExcluded = new Set([...excluded, ...ordinaryTiles.map(([col, row]) => `${col},${row}`)]); // Used to keep a creature from being obscured by a rock even when both choose from the same geometry-safe floor pool.
    const enemyTiles = pickSeparatedTiles(rng, safePlacementFloor, enemyExcluded, enemyKinds.length);
    fillCrampedEnemyTiles(rng, enemyTiles, enemyKinds.length, enemyExcluded, safePlacementFloor, generated.floor, oreRocks);
    const mineEnemySpawns = enemyTiles.map(([col, row], index) => {
      const kind = enemyKinds[index]; // Spawn archetype is interpreted by BanditCombat's shared humanoid factory.
      const isWitch = kind === 'ghoul-wyrm-witch';
      if (kind === 'mao-ao-skeleton') return { col, row, kind, theme: encounter.tradition, rangedWeaponKey: null, witchType: null }; // Planar skeletons wear their band's tradition.
      const spearChance = Math.min(0.7, 0.35 + (tier - 3) * 0.045); // Fishing Spears appear starting on Floor 21, increasingly often thereafter.
      return { col, row, kind,
        rangedWeaponKey: !isWitch && tier >= 3 && rng() < spearChance ? 'fishingspear' : null,
        witchType: isWitch ? (rng() < 0.5 ? 'shadow-wind' : 'rend-water') : null,
      };
    });
    const returnLadder = hasReturnLadder(floorNumber);
    const exits = returnLadder
      ? [{ id: `mine_floor_${floorNumber}_retreat`, label: 'Climb to the ladder room', tiles: [[generated.exitCol, generated.exitRow]], targetMap: SAFE_ROOM_ID, spawnCol: 4, spawnRow: 3 }]
      : []; // Only Floor 1 provides an upward escape; deeper and shortcut-entry floors rely on the utility-menu farm teleport.

    return { safePlacementFloor, data: {
      schema: 'hobunji_building_interior.v1',
      id: mapId,
      name: `Town Mine — Floor ${floorNumber}`,
      cols: generated.cols,
      rows: generated.rows,
      floor: generated.floor,
      floorSurfaceByTile: surface?.byTile,
      floorSurfaceY: surface?.median,
      colliders: keystoneChamber ? keystoneChamber.colliders : [], // Door span, terminal and pillars.
      furniture: keystoneChamber ? keystoneChamber.furniture : [],
      mineKeystoneChamber: keystoneChamber ? keystoneChamber.info : null,
      planarEnvironment, // Tothium/Hronium/Kanthium environment data (null above floor 61); built by MinePlanarEnvironment.
      skeeriFlock, // Skeeri flock plan (natural + nest on 11..60, planebent on 61..90); mounted by MineSkeeriFlock.build.
      mineEncounterMix: { humanoids: enemyKinds.length, skeeri: skeeriFlock?.birds?.length || 0, skeeriShare: encounter.skeeriShare ?? null },
      exits,
      exitCol: generated.exitCol,
      exitRow: generated.exitRow,
      mesh: generated.mesh,
      wallStyle: 'mine',
      mineFloor: floorNumber,
      mineTier: tier,
      mineOreKeys: [...tierOreKeys, ...(reforgeOreKey ? [reforgeOreKey] : [])],
      oreRocks,
      mineEnemySpawns,
      minePlacementSafeTileCount: safePlacementFloor.length,
      disconnectedFloorTilesRemoved: generated.disconnectedFloorTilesRemoved || 0,
      mineCanDescend: floorNumber < config.floorCount && !isBoundaryFloor(floorNumber), // Boundary floors never open ordinary descent holes; their Great Door is the route.
      mineReturnLadder: returnLadder ? { col: generated.exitCol, row: generated.exitRow } : null,
    } };
  }

  async function decorateTownMap(mapData) {
    if (!mapData || mapData.id !== 'map_hobunji_town') return mapData;
    const config = await loadConfig();
    if (!config) return mapData;
    const entrance = config.townEntrance; // Used to place both the visual house-system entryway and its matching transition from one record.
    const entranceDoor = { bboxW: entrance.footprintW, bboxD: entrance.footprintD, cells: [{ x: 0, y: 1 }, { x: 1, y: 1 }, { x: 0, y: 0 }, { x: 1, y: 0 }], psCells: [] }; // Used to keep the two-tile mine threshold interactive after authored placement changes.
    mapData.buildings ||= [];
    mapData.transitions ||= [];
    let entranceBuilding = mapData.buildings.find(building => building.id === entrance.buildingId); // Used to upgrade pre-existing saves/workspaces from the temporary entrance piece to the supplied authored one.
    if (!entranceBuilding) {
      entranceBuilding = { id: entrance.buildingId, label: 'Town Mine' };
      mapData.buildings.push(entranceBuilding);
    }
    Object.assign(entranceBuilding, {
      pieceFile: 'config/pieces/mine_entrance.json',
      gridX: entrance.gridX,
      gridZ: entrance.gridZ,
      footprintW: entrance.footprintW,
      footprintD: entrance.footprintD,
      rotationDeg: entrance.rotationDeg,
      rotation: entrance.rotationDeg,
      doorEntrance: entranceDoor,
    });
    let entranceTransition = mapData.transitions.find(transition => transition.id === 'spot_town_mine'); // Used to move an already-authored/cached mine transition along with the entrance instead of only creating missing transitions.
    if (!entranceTransition) {
      entranceTransition = { id: 'spot_town_mine' };
      mapData.transitions.push(entranceTransition);
    }
    Object.assign(entranceTransition, {
      label: 'Enter Town Mine',
      col: entrance.doorCol,
      row: entrance.doorRow,
      targetMapId: SAFE_ROOM_ID,
      targetSpotId: '',
      buildingId: entrance.buildingId,
    });
    return mapData;
  }

  function maximumMetalTierForTownValue(townValue) {
    return Math.max(1, Math.min(10, Math.floor(Number(townValue) || 0) + 1));
  }

  function recordFloorReached(floor) {
    const reachedFloor = Math.max(0, Math.min(100, Math.floor(Number(floor) || 0))); // Normalized before comparing so malformed map data can never lower/corrupt progression.
    if (reachedFloor <= progression.deepestFloor) return false;
    progression.deepestFloor = reachedFloor;
    deps?.save?.(); // Reaching a new personal best is progression itself, so persist immediately instead of waiting for an unrelated later save.
    return true;
  }

  function serialize() {
    return { deepestFloor: progression.deepestFloor, unlockedShortcutTiers: [...progression.unlockedShortcutTiers], townValue: progression.townValue, improvements: [...(progression.improvements || [])], discoveredOreKeys: [...progression.discoveredOreKeys], unlockedMineTier: unlockedMineTier(), learnedKeystoneRecipes: [...progression.learnedKeystoneRecipes] };
  }

  function restore(saved) {
    const shortcutTiers = Array.isArray(saved?.unlockedShortcutTiers) ? saved.unlockedShortcutTiers : []; // Used to reject malformed save data without losing valid progression.
    progression = {
      improvements: Array.isArray(saved?.improvements) && saved.improvements.includes('foundry') ? ['foundry'] : [],
      deepestFloor: Math.max(0, Math.min(100, Math.floor(Number(saved?.deepestFloor) || 0))),
      unlockedShortcutTiers: [...new Set(shortcutTiers.map(Number).filter(tier => Number.isInteger(tier) && tier >= 1 && tier <= 9))].sort((a, b) => a - b),
      townValue: Math.max(0, Math.floor(Number(saved?.townValue) || 0)),
      discoveredOreKeys: [...new Set((Array.isArray(saved?.discoveredOreKeys) ? saved.discoveredOreKeys : []).filter(key => typeof key === 'string'))],
      learnedKeystoneRecipes: [...new Set((Array.isArray(saved?.learnedKeystoneRecipes) ? saved.learnedKeystoneRecipes : []).filter(key => typeof key === 'string'))],
    };
    const savedTier = Math.floor(Number(saved?.unlockedMineTier));
    progression.unlockedMineTier = Number.isInteger(savedTier) && savedTier >= 1
      ? Math.min(MAX_ENTERABLE_TIER, savedTier)
      : grandfatheredTier(progression.deepestFloor, progression.unlockedShortcutTiers); // Pre-keystone save: keep legitimately reached depth.
  }

  function recordHeldOres(oreKeys) {
    let changed = false; // Used to avoid rewriting the member save whenever the Crafting pane merely rerenders.
    for (const oreKey of (oreKeys || [])) {
      if (typeof oreKey !== 'string' || progression.discoveredOreKeys.includes(oreKey)) continue;
      progression.discoveredOreKeys.push(oreKey);
      changed = true;
    }
    if (changed) {
      progression.discoveredOreKeys.sort();
      deps?.save?.();
    }
    return changed;
  }

  function hasDiscoveredOre(oreKey) {
    return progression.discoveredOreKeys.includes(oreKey);
  }

  function rollOreYield(rng = Math.random, bonus = 0) {
    return 1 + (rng() < 0.5 ? 1 : 0) + Math.max(0, Math.floor(Number(bonus) || 0)); // One/two ore at equal odds gives exactly 1.5 base yield before additive Mining bonuses.
  }

  function hasImprovement(id) { return (progression.improvements || []).includes(id); }

  function improvementStatus(id) {
    const upgrade = window.ModularWeapons?.getConfig?.().upgrade; // Configured town investment offered by the smith.
    if (!upgrade || upgrade.id !== id) return null;
    const resources = { ...deps?.inventory, wood: woodCount() }; // Pooled existing log materials.
    return { ...upgrade, built: hasImprovement(id), affordable: Object.entries(upgrade.cost).every(([key, cost]) => Number.isFinite(Number(resources[key])) && Number(resources[key]) >= cost) };
  }

  function buildImprovement(id) {
    const status = improvementStatus(id); // Recheck every resource at purchase time; duplicate clicks cannot charge twice.
    if (!status || status.built) return { ok: false, message: 'That improvement is unavailable or already built.' };
    if (!status.affordable) return { ok: false, message: 'You need all of the bronze and materials for this improvement.' };
    for (const [key, cost] of Object.entries(status.cost)) {
      if (key === 'wood') spendWood(cost);
      else deps.inventory[key] -= cost;
    }
    progression.improvements = [...(progression.improvements || []), id];
    deps?.refreshInventory?.();
    deps?.save?.();
    return { ok: true, message: `Smithy upgraded to a Foundry! Town Value +${status.townValue}.` };
  }

  function getTownValue() { return progression.townValue + (hasImprovement('foundry') ? 3 : 0); }

  // Town Value perk: everything the player sells (shipping box, store
  // counter, livestock) fetches a little more as the town grows.
  const SALE_BONUS_PER_TOWN_VALUE = 0.03; // +3% per Town Value…
  const SALE_BONUS_MAX = 0.3; // …capped at +30% (Town Value 10).
  function salePriceMultiplier(townValue = getTownValue()) {
    return 1 + Math.min(SALE_BONUS_MAX, Math.max(0, Math.floor(Number(townValue) || 0)) * SALE_BONUS_PER_TOWN_VALUE);
  }
  function applySaleBonus(amount, townValue = getTownValue()) {
    const value = Number(amount) || 0;
    return value > 0 ? Math.round(value * salePriceMultiplier(townValue)) : value;
  }

  function bgmTracksForArea(mapId) {
    if (!floorFromMapId(mapId)) return null;
    return ghoulBgmFloorIds.has(mapId) ? [GHOUL_BGM_TRACK] : [];
  }

  function descentChance(source) {
    const enemySource = source === 'enemy'; // Used to select the separately balanced kill roll and its matching Mining perk.
    const perkId = enemySource ? 'collapsingBlows' : 'weakRockSense'; // Used to keep the two discovery upgrades independent.
    const perkRank = window.PerkSystem?.rank?.('mining', perkId) || 0; // Used by mine-floor runtime rolls and mobile-readable diagnostics.
    if (source === 'rubble') return 0.35 + perkRank * 0.03; // Collecting Shattercask blast rubble: a blast cracks the floor far more readily than a pick.
    return enemySource ? 0.16 + perkRank * 0.03 : 0.08 + perkRank * 0.015;
  }

  // A shortcut returns to the Great Door floor, not the tier behind that door.
  function ladderFloorReached(floor) {
    return isBoundaryFloor(floor) && canEnterFloor(floor) && progression.deepestFloor >= floor;
  }

  function woodCount() {
    return (deps?.woodItemKeys || []).reduce((total, key) => total + Math.max(0, Number(deps.inventory?.[key]) || 0), 0);
  }

  function spendWood(amount) {
    let remaining = amount;
    for (const key of (deps?.woodItemKeys || [])) {
      const take = Math.min(remaining, Math.max(0, Number(deps.inventory?.[key]) || 0));
      deps.inventory[key] = (Number(deps.inventory[key]) || 0) - take;
      remaining -= take;
      if (!remaining) break;
    }
  }

  function ladderRow(config, upgrade) {
    const metalKey = config.ladderMetalKeys[upgrade.tier - 1];
    const barKey = deps?.metalBarItemKey?.(metalKey) || `bar_${metalKey}`;
    const unlocked = progression.unlockedShortcutTiers.includes(upgrade.tier);
    const targetFloor = upgrade.tier * 10; // Authoritative chamber destination; also tolerates cached pre-change ladder config.
    const reached = ladderFloorReached(targetFloor);
    const precedingBuilt = upgrade.tier === 1 || progression.unlockedShortcutTiers.includes(upgrade.tier - 1); // Shared prerequisite for UI and purchase.
    const inventory = deps?.inventory || {};
    const resources = {
      gold: Math.max(0, Number(inventory.gold) || 0),
      stone: Math.max(0, Number(inventory.stone) || 0),
      wood: woodCount(),
      metalBars: Math.max(0, Number(inventory[barKey]) || 0),
    };
    const affordable = Object.keys(resources).every(key => resources[key] >= upgrade[key]);
    return { ...upgrade, targetFloor, metalKey, barKey, metalLabel: deps?.metalLabel?.(metalKey) || metalKey, unlocked, reached, precedingBuilt, affordable, resources };
  }

  async function ladderRows() {
    const config = await loadConfig();
    return config ? config.ladderUpgrades.map(upgrade => ladderRow(config, upgrade)) : [];
  }

  // Floors a built ladder reaches: the only places a hired miner can work.
  function hireableFloors() {
    loadConfig();
    return progression.unlockedShortcutTiers.map(tier => tier * 10).filter(canEnterFloor);
  }
  function rollHiredOre(floor, random = Math.random) {
    if (!readyConfig || !hireableFloors().includes(floor)) return null;
    const tier = tierForFloor(floor);
    const upgradeOre = reforgeOreKeyForTier(tier); // The floor band's upgrade ore, which his loads can bring up too.
    if (upgradeOre && random() < Number(readyConfig.hiredUpgradeOreChance ?? 0.2)) return upgradeOre;
    return structuralOreKey(random, readyConfig.oreTierOreKeys?.[tier - 1] || ['copper'], readyConfig);
  }

  async function buildLadderTier(tier) {
    const config = await loadConfig(); // Await only the immutable config, never a snapshot of mutable inventory/progression.
    const upgrade = config?.ladderUpgrades.find(entry => entry.tier === Number(tier)); // Used to quote the requested tier against current state.
    const row = upgrade ? ladderRow(config, upgrade) : null; // Validation and deduction now run synchronously in the same turn.
    if (!row) return { ok: false, message: 'That ladder extension does not exist.' };
    if (row.unlocked) return { ok: false, message: `The shortcut to Floor ${row.targetFloor} is already built.` };
    if (!row.precedingBuilt) return { ok: false, message: 'Build the preceding ladder extension first.' };
    if (!row.reached) return { ok: false, message: `Reach Floor ${row.targetFloor} before extending the ladder.` };
    if (!row.affordable) return { ok: false, message: 'You do not have all of the required materials.' };
    deps.inventory.gold -= row.gold;
    deps.inventory.stone -= row.stone;
    spendWood(row.wood);
    deps.inventory[row.barKey] -= row.metalBars;
    progression.unlockedShortcutTiers.push(row.tier);
    progression.unlockedShortcutTiers.sort((a, b) => a - b);
    progression.townValue += 1;
    deps?.refreshInventory?.();
    deps?.save?.();
    return { ok: true, message: `Ladder extended to Floor ${row.targetFloor}. Town Value is now ${getTownValue()}.` };
  }

  function ensureLadderPanel() {
    let panel = document.getElementById('townMineLadderPanel');
    if (panel) return panel;
    panel = document.createElement('div');
    panel.id = 'townMineLadderPanel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.style.cssText = 'position:fixed;inset:0;z-index:18000;background:rgba(8,10,13,.82);display:none;align-items:center;justify-content:center;padding:18px;font:14px system-ui;color:#eee';
    panel.innerHTML = '<section style="width:min(760px,96vw);max-height:88vh;overflow:auto;background:#24272b;border:2px solid #777;border-radius:12px;padding:18px;box-shadow:0 18px 60px #000"><div style="display:flex;align-items:center;gap:12px"><h2 style="margin:0;flex:1">Mine Ladder</h2><button data-close style="font-size:20px">Close</button></div><p data-summary></p><div data-shortcuts></div><hr style="border-color:#555"><div data-upgrades></div></section>';
    panel.querySelector('[data-close]').addEventListener('click', () => { panel.style.display = 'none'; });
    panel.addEventListener('click', event => { if (event.target === panel) panel.style.display = 'none'; });
    document.body.appendChild(panel);
    return panel;
  }

  async function openLadderPanel() {
    const panel = ensureLadderPanel();
    panel.style.display = 'flex';
    const rows = await ladderRows();
    const saleBonusPercent = Math.round((salePriceMultiplier() - 1) * 100); // Shown here because extending the ladder is how Town Value rises.
    panel.querySelector('[data-summary]').textContent = `Deepest floor: ${progression.deepestFloor} · Town Value: ${getTownValue()}${saleBonusPercent ? ` (sale prices +${saleBonusPercent}%)` : ''}. Reached Great Door floors permit costly permanent shortcuts; a growing town draws Slagothim traders and unlocks larger carpentry plans.`;
    const shortcuts = panel.querySelector('[data-shortcuts]');
    shortcuts.innerHTML = '<h3>Descend</h3>';
    const destinations = [{ floor: 1, label: 'Floor 1', tier: 0 }, ...rows.filter(row => row.unlocked && canEnterFloor(row.targetFloor)).map(row => ({ floor: row.targetFloor, label: `Floor ${row.targetFloor}`, tier: row.tier }))];
    for (const destination of destinations) {
      const button = document.createElement('button');
      button.textContent = `🪜 ${destination.label}`;
      button.style.cssText = 'margin:0 8px 8px 0;padding:9px 13px';
      button.addEventListener('click', () => {
        if (panel.style.display === 'none' || !canEnterFloor(destination.floor) ||
            (destination.tier && !progression.unlockedShortcutTiers.includes(destination.tier))) return;
        panel.style.display = 'none';
        deps?.travelToFloor?.(destination.floor);
      });
      shortcuts.appendChild(button);
    }
    const upgrades = panel.querySelector('[data-upgrades]');
    upgrades.innerHTML = '<h3>Extensions</h3>';
    for (const row of rows) {
      const card = document.createElement('div');
      card.style.cssText = 'display:grid;grid-template-columns:1fr auto;gap:8px;margin:8px 0;padding:12px;background:#181a1d;border:1px solid #555;border-radius:8px';
      const status = row.unlocked ? 'Built' : !row.reached ? `Locked — reach Floor ${row.targetFloor}` : !row.precedingBuilt ? `Locked — build Tier ${row.tier - 1} first` : row.affordable ? 'Ready to build' : 'Missing materials';
      card.innerHTML = `<div><strong>Tier ${row.tier} → Floor ${row.targetFloor}</strong><div style="color:#bbb;margin-top:5px">${row.gold}g (${row.resources.gold}) · ${row.stone} Stone (${row.resources.stone}) · ${row.wood} raw wood (${row.resources.wood}) · ${row.metalBars} ${row.metalLabel} Bars (${row.resources.metalBars})</div><div style="margin-top:5px">${status}</div></div>`;
      const button = document.createElement('button');
      button.textContent = row.unlocked ? 'Built' : 'Construct';
      button.disabled = row.unlocked || !row.reached || !row.affordable || !row.precedingBuilt;
      button.addEventListener('click', async () => {
        if (button.disabled) return;
        button.disabled = true; // Prevent repeat taps while the purchase and panel refresh finish.
        const result = await buildLadderTier(row.tier);
        deps?.showToast?.(result.message, result.ok);
        await openLadderPanel();
      });
      card.appendChild(button);
      upgrades.appendChild(card);
    }
  }

  function makeLadderInteractable() {
    return {
      getButtons: () => [{ icon: '🪜', label: 'Mine Ladder', action: 'obj_mine_ladder', style: 'primary', allowed: true }],
      onAction(action) {
        if (action !== 'obj_mine_ladder') return { ok: false, message: 'Unknown action.' };
        openLadderPanel();
        return { ok: true, message: 'Opened the mine ladder plans.' };
      },
    };
  }

  // Armor and Harlyao minion gear still use this ceiling (their balance depends on
  // metal tier). Structural WEAPON metal sources use MetalRarity instead.
  function filterMetalKeysForTownValue(metalKeys, townValue) {
    const maximumTier = maximumMetalTierForTownValue(townValue); // Used to keep chest and Gullet metals aligned with the first ten Town Value levels.
    return (metalKeys || []).filter((metalKey, index) => index < maximumTier);
  }

  function farmRootTotem(cols, rows) {
    const x = Math.max(2, Math.min(cols - 3, Math.floor(cols * 0.5) + 2));
    const y = Math.max(2, Math.min(rows - 3, Math.floor(rows * 0.72)));
    return { x, y, spawnX: x - 1, spawnY: y };
  }

  function debugSnapshot() {
    const area = deps?.getCurrentArea?.(); // Used by the mobile-safe diagnostic report to identify the active mine context.
    const floor = floorFromMapId(area);
    const sceneInfo = floor ? deps?.buildingScenes?.get?.(area) : null; // Used to expose placement-clearance counts without requiring desktop developer tools.
    const descentProgress = floor ? window.TownMineDescent?.debugStatus?.(area) ?? null : null; // Used to expose this floor's cumulative next-rock odds in existing mobile-friendly diagnostics.
    const snapshot = { area, floor, tier: floor ? tierForFloor(floor) : null, isMine: !!floor, safeRoom: area === SAFE_ROOM_ID, placementSafeTiles: sceneInfo?.minePlacementSafeTileCount ?? null, disconnectedFloorTilesRemoved: sceneInfo?.disconnectedFloorTilesRemoved ?? null, enemyPlan: sceneInfo?.mineEnemySpawns?.map(spawn => ({ kind: spawn.kind, spear: !!spawn.rangedWeaponKey, witchType: spawn.witchType })), witches: window.GhoulWyrmWitches?.debugSnapshot?.(), discoveredOreKeys: [...progression.discoveredOreKeys], descentChance: { rock: descentChance('rock'), enemy: descentChance('enemy'), rubble: descentChance('rubble') }, descentProgress };
    const heights = (sceneInfo?.grid || []).flatMap(row => row.filter(tile => Number.isFinite(tile?.surfaceY)).map(tile => tile.surfaceY)); // On-demand mobile diagnostics, never a frame-loop scan.
    snapshot.floorGrounding = heights.length ? { tiles: heights.length, minY: Math.min(...heights), maxY: Math.max(...heights) } : null;
    window.__farmLog?.(`[town-mine] ${JSON.stringify(snapshot)}`, 'info', 'mine');
    return snapshot;
  }

  const floorSeeds = new Map(); // mapId -> seed of the floor last built here
  window.TownMine = {
    floorSeed: mapId => floorSeeds.get(mapId) ?? null,
    encounterPlan, // Per-floor humanoid/Skeeri mix (tests and diagnostics).
    init,
    loadConfig,
    floorFromMapId,
    mapIdForFloor,
    tierForFloor,
    ceilingHeightForFloor,
    caveHeightOptionsForFloor,
    unlockedMineTier,
    resetTierPermissions,
    canEnterFloor,
    isBoundaryFloor,
    keystoneForTier,
    hasLearnedKeystone,
    learnKeystoneRecipe,
    useKeystone,
    MAX_ENTERABLE_FLOOR,
    reforgeOreKeyForTier,
    STRUCTURAL_INGREDIENT_ORE_KEYS,
    synthesizeFloorMapData,
    decorateTownMap,
    maximumMetalTierForTownValue,
    filterMetalKeysForTownValue,
    recordFloorReached,
    hasImprovement,
    improvementStatus,
    buildImprovement,
    serialize,
    restore,
    getTownValue,
    salePriceMultiplier,
    applySaleBonus,
    bgmTracksForArea,
    descentChance,
    recordHeldOres,
    hasDiscoveredOre,
    rollOreYield,
    hasReturnLadder,
    ladderRows,
    hireableFloors,
    rollHiredOre,
    buildLadderTier,
    openLadderPanel,
    makeLadderInteractable,
    makeKeystoneTerminalInteractable,
    makeGreatDoorInteractable,
    makeCipherPillarInteractable,
    farmRootTotem,
    debugSnapshot,
    SAFE_ROOM_ID,
  };
})();
