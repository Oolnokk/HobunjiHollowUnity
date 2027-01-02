(() => {
  'use strict';

  // Buried wilderness treasure (dig sites → chests). A companion (see
  // game.js's updateCompanions treasure-hint branch) periodically bounces
  // toward the nearest buried digsite instead of idly wandering —
  // "leading you to it", Fable 2 dog-style. Digging one up with a shovel
  // or pick equipped turns it into an openable chest holding a few metal
  // bars. Deliberately rarer than reagents/berries — scattered per week
  // (see weekIndex), not per day, and only 1-2 per zone.
  //
  // Extracted out of game.js following the same window.<Namespace> +
  // init(deps) pattern already used by js/wild-berries.js and
  // js/dew-vats.js. Two functions that sat interleaved in the same
  // game.js section — tickFelledTreeRegrowth/tickMinedRockRegrowth,
  // which regrow trees/rocks and have nothing to do with treasure —
  // stayed behind in game.js rather than being dragged along here.
  // currentArea is reassigned on every zone transition, and
  // _lootPools/STORE_CLOTHING_PIECES/packClothing are all reassigned
  // wholesale at various points (config load, save load, character
  // switch), so all four are threaded through as getters rather than
  // captured references, same reasoning as js/dye-system.js's
  // gearInventory getter.
  let deps = null;
  function init(injectedDeps) { deps = injectedDeps; }

  function weekIndex() {
    return Math.floor((deps.calendar.day - 1) / 7);
  }


  const claimedChestTilesByZone = new Map(); // Keeps this character's claimed chest coordinates alive independently of scene caches and daily respawns.
  function chestTileKey(placement) {
    return placement.col + ',' + placement.row;
  }
  function activeChestClaims(mapId) {
    const record = claimedChestTilesByZone.get(mapId); // A new week has fresh treasure; old claims cannot suppress it.
    return record?.week === weekIndex() ? record : null;
  }
  function wasClaimed(mapId, placement) {
    if (placement.ruinHole) return false;
    const record = activeChestClaims(mapId); // A chest can move when day-dependent plant/berry exclusions change during a rebuilt scatter.
    if (!record) return false;
    // Slots identify the actual weekly chest. Coordinate fallback only applies to old saves
    // that never recorded slots; a different, unclaimed slot may move onto a claimed tile.
    return record.slots.size && Number.isInteger(placement.slot)
      ? record.slots.has(placement.slot)
      : record.tiles.has(chestTileKey(placement));
  }
  function rememberChestClaim(mapId, placement) {
    let record = activeChestClaims(mapId); // Shared by every rebuild of this zone during this treasure week.
    if (!record) {
      record = { week: weekIndex(), tiles: new Set(), slots: new Set() };
      claimedChestTilesByZone.set(mapId, record);
    }
    record.tiles.add(chestTileKey(placement));
    if (Number.isInteger(placement.slot)) record.slots.add(placement.slot); // Stable ordinal suppresses relocated copies of a previously claimed chest.
  }

  const TREASURE_TIERS = Object.freeze({
    1: { label: 'Weathered', weight: 0.62, extraBars: 0, bonusGold: [0, 0], trinket: 0.15, scroll: 0, breeding: 0, enchanted: 0 },
    2: { label: 'Reinforced', weight: 0.25, extraBars: 1, bonusGold: [20, 60], trinket: 0.35, scroll: 0.08, breeding: 0.20, enchanted: 0 },
    3: { label: 'Ornate', weight: 0.10, extraBars: 2, bonusGold: [55, 110], trinket: 0.60, scroll: 0.20, breeding: 0.40, enchanted: 0.04 },
    4: { label: 'Ancient', weight: 0.03, extraBars: 3, bonusGold: [110, 220], trinket: 0.85, scroll: 0.38, breeding: 0.60, enchanted: 0.10 },
  }); // New buried chest rarity/loot progression; locks reuse ChestLockpicking's matching 1–4 tier presets.
  const BURIED_TRINKETS = Object.freeze({
    1: ['wanderersAnklet', 'herbalistsPendant'], // Weathered chests share the inexpensive basic trinkets.
    2: ['wanderersAnklet', 'herbalistsPendant'],
    3: ['rangersBeads', 'brawlersRing', 'guardiansBrooch', 'fightersBelt', 'swiftbladeRing', 'defendersBrooch', 'steadfastBeads', 'runnersCord', 'masonsRing'],
    4: ['duelistsSignet', 'wardensAmulet'],
  }); // Each tier selects one appropriately priced single-effect trinket, rather than specialized dungeon relics.
  function treasureTier(value) {
    const tier = Math.floor(Number(value));
    return Object.prototype.hasOwnProperty.call(TREASURE_TIERS, tier) ? tier : 1; // Old saves have no tier: retain original loot and tier-one lock.
  }
  function rollTreasureTier(random) {
    let roll = Math.max(0, Math.min(0.999999999, Number(random()) || 0)); // Separate seed stream ensures existing scatter positions do not change.
    let cumulativeWeight = 0; // Preserve exact 62%, 25%, 10%, 3% rarity boundaries without subtraction rounding at each tier.
    const earlyWeights = Object.values(TREASURE_TIERS).map(config => config.weight); // Preserve the authored fresh-world odds.
    const weights = window.EnemyTierProgression?.treasureWeights?.(earlyWeights) ?? earlyWeights; // Used for new chest placements and Gullet encounters; saved placements and rewards never reroll.
    for (const [tier] of Object.entries(TREASURE_TIERS)) {
      cumulativeWeight += weights[Number(tier) - 1];
      if (roll < cumulativeWeight) return Number(tier);
    }
    return 4;
  }

  // Every structural metal can appear; MetalRarity (mine tier + Town Value)
  // decides how common each one is. Bonus rewards roll further along the curve.
  function _rollTreasureMetalKeys(bonusReward = false) {
    const count = 1 + Math.floor(deps.rnd() * 3); // 1-3 bars
    const metalKeys = deps.VERDIGRIS_METAL_KEYS;
    if (!Array.isArray(metalKeys) || !metalKeys.length) return []; // An empty edited metal catalog cannot create undefined item rewards.
    const keys = [];
    for (let i = 0; i < count; i++) {
      const key = window.MetalRarity?.pick(deps.rnd, metalKeys, { bonus: bonusReward })
        ?? metalKeys[Math.min(metalKeys.length - 1, Math.floor(Math.pow(deps.rnd(), 2.2) * metalKeys.length))];
      keys.push(key);
    }
    return keys;
  }

  // Reuses the buried-chest metal picker for dungeon loot, returning the
  // canonical smithing inventory keys rather than a wilderness-only bundle.
  function rollTreasureMetalBarLoot(bonusReward = false) {
    if (!deps?.metalBarItemKey || !deps.VERDIGRIS_METAL_KEYS?.length) return {};
    const loot = {}; // Inventory-keyed bar counts passed into the shared dungeon chest loot roller.
    for (const metalKey of _rollTreasureMetalKeys(bonusReward)) {
      const barKey = deps.metalBarItemKey(metalKey); // Resolves the exact smithing/crafting inventory item for this metal.
      if (barKey) loot[barKey] = (loot[barKey] || 0) + 1;
    }
    return loot;
  }

  // Looks up one named entry from the treasureChest loot pool (docs/
  // config/loot/loot-pools.json) by id — used instead of game.js's
  // rollLootPool's generic itemKey-roll path since a chest's bundle
  // isn't a flat {itemKey:qty} map (see the bundle shape below), just
  // its per-roll chance/range/conditions.
  function _treasureChestEntry(id) {
    return (deps.getLootPools().treasureChest?.entries || []).find(e => e.id === id) || null;
  }
  // True if `id`'s entry (a) has no conditions or matches the current
  // ambient world state, and (b) passes its own chance roll (falling
  // back to `fallbackChance` if the entry is missing/chance is unset —
  // this is what keeps the "always" rolls (metal bars, mystery dye)
  // always-on by default while still letting the Loot & Shop Editor
  // dial them down).
  function _rollTreasureChance(id, fallbackChance) {
    const entry = _treasureChestEntry(id);
    if (entry && window.ConditionRegistry?.entryEligible && !window.ConditionRegistry.entryEligible(entry, deps.lootShopWorldState())) return false;
    const chance = entry?.chance != null ? entry.chance : fallbackChance;
    return deps.rnd() < chance;
  }

  // Roll higher-tier rewards only once at chest scatter and save them in the
  // ordinary placement. Reloads, interrupted locks and failed catches cannot
  // change the trinket or rare weapon that the player eventually receives.
  function rollBuriedTrinket(tier, bonusReward = false) {
    const trinkets = window.TrinketSystem; // Shared collection authority used only when rolling a chest reward.
    const options = BURIED_TRINKETS[tier].filter(id => {
      if (!trinkets?.DEFINITIONS?.[id]) return false;
      if (!bonusReward) return true; // Existing base chest rolls remain unchanged.
      const status = trinkets.collectionStatus?.(id); // Registered and Pack copies share the collectible limit.
      return !!status && status.remaining > status.packed;
    }); // Bonus rewards never consume a drop on a fully collected trinket.
    if (!options.length) return null;
    const chance = TREASURE_TIERS[tier].trinket; // The shared bonus rarity curve uses sqrt(p), as in LootRolling.
    if (deps.rnd() >= (bonusReward ? Math.sqrt(chance) : chance)) return null;
    const id = window.TrinketSystem?.pickWeighted?.(options, id => id, () => 1, deps.rnd) ?? options[Math.floor(deps.rnd() * options.length)]; // Preserve the selected tier and drop chance.
    return 'trinket_' + id;
  }

  function _addHigherTierTreasure(bundle, tier) {
    if (tier === 1) {
      const key = rollBuriedTrinket(tier);
      if (key) bundle.trinketKey = key;
      return bundle; // No other higher-tier rewards for Weathered chests.
    }
    const config = TREASURE_TIERS[tier]; // Guaranteed bonus scales with the same tier that controls the lock.
    const [minGold, maxGold] = config.bonusGold; // Each additional gold roll uses an integer range per chest tier.
    bundle.gold += minGold + Math.floor(deps.rnd() * (maxGold - minGold + 1));
    if (bundle.metalKeys.length) { // Respect Loot & Shop Editor's metalBars chance/conditions; tier bonuses cannot override a disabled metal roll.
      for (let i = 0; i < config.extraBars; i++) {
        const metal = _rollTreasureMetalKeys()[0]; // Uses the original Town Value gate; no bypass into advanced metals.
        if (metal) bundle.metalKeys.push(metal);
      }
    }
    const trinketKey = rollBuriedTrinket(tier);
    if (trinketKey) bundle.trinketKey = trinketKey;
    if (deps.rnd() < config.scroll) {
      const masteryPool = tier === 4 ? 'mastery_captain' : 'mastery_tent'; // Existing rank-2–3 and rank-3–4 mastery scroll tables.
      const rolled = window.LootRolling?.rollMasteryPool?.(masteryPool, { random: deps.rnd });
      bundle.masteryScrollKey = Object.keys(rolled || {}).find(key => key.startsWith('masteryScroll:')) || null;
    }
    if (deps.rnd() < config.breeding) {
      const recipes = Object.values(window.AlchemySystem?.RECIPE_DEFS || {}).filter(recipe => recipe?.useMode === 'livestock'); // Any future authored breeding potion joins automatically.
      const recipe = recipes[Math.floor(deps.rnd() * recipes.length)];
      if (recipe) bundle.breedingPotionKey = window.AlchemySystem.ensureRecipeItemDef(recipe.id, Math.floor(deps.rnd() * 3));
    }
    if (deps.rnd() < config.enchanted) bundle.enchantedRelic = window.HarlyaoRelics?.makeRelic?.() || null; // Real bound Harlyao relic; encoded enchantments persist across saves.
    return bundle;
  }

  // A chest's full loot bundle: metal bars and dye items always, plus a
  // chance each of gold, a random alchemy potion, and a random dyed
  // clothing piece — the same clothing-piece/dye generators the General
  // Store's daily stock rolls from (see game.js's generateDailyClothingStock),
  // just freely randomized instead of seeded by day.
  function rollComboManual(source, excludeKeys = null) {
    const roll = window.TechniqueScrolls?.rollComboManeuverManualKey; // Dedicated loot API excludes ordinary treasure, shops and corpses.
    if (!roll || !window.ComboManeuvers?.discoverySources.includes(source) || !_rollTreasureChance('comboManeuverManual', 0.15)) return null;
    return roll({source, random: deps.rnd, excludeKeys});
  }

  function _rollTreasureLootBundle(tier = 1, includeBattleTactic = true, source = 'buried-treasure') {
    const bundle = { metalKeys: [], dyeItemKeys: [], gold: 0, potionKey: null, recipeItemKey: null, combatManualKey: null, clothing: null }; // Full chest contents persisted as the weekly placement's loot object.
    if (_rollTreasureChance('metalBars', 1)) bundle.metalKeys = _rollTreasureMetalKeys();
    if (_rollTreasureChance('mysteryDye', 1)) bundle.dyeItemKeys = _rollTreasureDyeItemKeys();
    if (_rollTreasureChance('gold', 0.7)) {
      const entry = _treasureChestEntry('gold');
      const min = entry?.min ?? 10, max = entry?.max ?? 42, step = entry?.step ?? 8;
      const steps = Math.floor((max - min) / step) + 1;
      bundle.gold = min + Math.floor(deps.rnd() * steps) * step;
    }
    if (_rollTreasureChance('potion', 0.35) && window.AlchemySystem?.RECIPE_DEFS) {
      const recipes = Object.values(window.AlchemySystem.RECIPE_DEFS); // Only explicitly authored valid reactions can enter treasure.
      const chosen = recipes[Math.floor(deps.rnd() * recipes.length)]; // Seeded treasure choice.
      if (chosen && deps.rnd() < 0.25) bundle.recipeItemKey = window.AlchemySystem.ensureRecipeScrollItemDef(chosen.id);
      else if (chosen) bundle.potionKey = window.AlchemySystem.ensureRecipeItemDef(chosen.id, Math.floor(deps.rnd() * 3));
    }
    if (_rollTreasureChance('combatManual', 0.08)) {
      bundle.combatManualKey = window.TechniqueScrolls?.rollManualKey?.({ random: deps.rnd }) || null; // Used as the rare, ability-specific combat-manual roll.
    }
    if (_rollTreasureChance('clothing', 0.25) && window.DyeSystem?.getCatalog && deps.getStoreClothingPieces?.()?.length && window.DyeSystem.getCatalog()?.length) {
      const catalog = window.DyeSystem.getCatalog();
      const pieces = deps.getStoreClothingPieces();
      const piece = pieces[Math.floor(deps.rnd() * pieces.length)];
      const paletteA = window.ClothingDyeGroups?.palette(window.ClothingDyeGroups.groupFor(piece, 'A'), catalog) || catalog;
      const paletteB = window.ClothingDyeGroups?.palette('cloth', catalog) || catalog;
      const dyeA = paletteA[Math.floor(deps.rnd() * paletteA.length)];
      const dyeB = piece.usesB ? paletteB[Math.floor(deps.rnd() * paletteB.length)] : null;
      const dyeLbl = piece.usesB && dyeB ? (dyeA.label + ' & ' + dyeB.label) : dyeA.label;
      bundle.clothing = {
        uid: 'citem_chest_' + Date.now() + '_' + Math.floor(deps.rnd() * 1e6),
        cosmeticId: piece.id, slot: piece.category, label: dyeLbl + ' ' + piece.label, baseLabel: piece.label,
        colorA: window.DyeSystem.toClothingColor(dyeA), colorB: window.DyeSystem.toClothingColor(dyeB), price: piece.price, sellPrice: Math.floor(piece.price * 0.4),
        sprite: deps.clothingSpriteForCosmetic(piece.id),
      };
    }
    _addHigherTierTreasure(bundle, treasureTier(tier));
    const progress = window.EnemyTierProgression?.townProgress?.() ?? 0; // Modest within-tier gold progression, in addition to the existing shift toward rarer tiers.
    bundle.gold = Math.round(bundle.gold * (1 + 0.5 * progress));
    // Only actual buried treasure and Gullet Fish use this extra unique scroll roll. Corpse tables opt out.
    const quickThrowKey=window.BattleTactics?.UNLOCK_ITEMS?.quickThrow?.key;
    if(includeBattleTactic&&quickThrowKey&&deps.ITEM_DEFS?.[quickThrowKey]&&_rollTreasureChance('battleTacticQuickThrow',.08))bundle.battleTacticKey=quickThrowKey;
    const hookKey=window.BattleTactics?.UNLOCK_ITEMS?.hook?.key; // Independent Gullet-only roll; never replaces a Quick-throw reward.
    if(includeBattleTactic&&source==='gulletFish'&&hookKey&&deps.ITEM_DEFS?.[hookKey]&&_rollTreasureChance('battleTacticHook',.08))bundle.hookTacticKey=hookKey;
    // Same buried-treasure/Gullet-only gate. Which pouch is chosen when granted, so an old placement never repeats an unlock.
    if(includeBattleTactic&&_rollTreasureChance('ammoPouch',.12))bundle.ammoPouch=true;
    // Rare, dug-up chests only (not Gullet Fish): upgrade ore from below the unlocked mine tier.
    const ore = includeBattleTactic && source === 'buried-treasure' ? window.MetalReinforcement?.rollLowerTierOreDrop?.('buriedChest', deps.rnd) : null;
    if (ore) bundle.upgradeOre = ore;
    if (includeBattleTactic && source === 'buried-treasure') { // Jump blueprint, super rare, chest-tier tied.
      const jump = window.WagonGarage?.rollJumpBlueprintItem?.(treasureTier(tier), deps.rnd);
      if (jump) bundle.wagonBlueprintKey = Object.keys(jump)[0];
    }
    return bundle;
  }

  // Every chest guarantees at least one Mystery Dye item, averaging 1-3 —
  // dye items are meant to be common treasure filler, unlike the rarer
  // gold/potion/clothing rolls above which can come up empty.
  function _rollTreasureDyeItemKeys() {
    const poolKeys = Object.keys(deps.MYSTERY_DYE_ITEM_KEY_BY_POOL || {});
    if (!poolKeys.length) return [];
    const count = 1 + Math.floor(deps.rnd() * 3); // 1-3, uniform
    const keys = [];
    for (let i = 0; i < count; i++) {
      keys.push(deps.MYSTERY_DYE_ITEM_KEY_BY_POOL[poolKeys[Math.floor(deps.rnd() * poolKeys.length)]]);
    }
    return keys;
  }

  function _ruinReservations(mapId) {
    const ruins=window.RuinSites; // Reserve exposed shafts as well as hidden story/named dig sites.
    if(ruins?.buriedReservations)return ruins.buriedReservations(mapId);
    const story=ruins?.storyVaultSite?.(mapId); // Compatibility for lightweight consumers without the full ruin runtime.
    return [...(story?[story]:[]),...(ruins?.authoredDigSpots?.(mapId)||[])];
  }

  function _scatterTreasureForZone(mapId) {
    const zi = deps._zoneScenes.get(mapId);
    if (!zi) return [];
    const targetCount = 1 + Math.floor((zi.cols * zi.rows) / 3200); // rare — usually 1-2 per zone
    const rng = deps._mbRng(deps._seedFromString(mapId + ':treasure:' + weekIndex()));
    const rules = window.WildernessPlacementRules; // Weekly chests and ruins share the same substrate constraints.
    const blockedTerrainTiles = rules.blockedBuriedTiles(zi,deps.TileType,true); // Weekly respawns may reuse an existing excavation.
    const ruinReservations=_ruinReservations(mapId); // Hidden and open ruin positions have priority over weekly treasure.
    const avoid = [...(deps._zoneReagentPersist.get(mapId)?.placements || []), ...(deps._zoneBerryPersist.get(mapId)?.placements || []), ...blockedTerrainTiles, ...ruinReservations];
    const spots = deps.findZoneFlatEmptyTiles(mapId, targetCount, rng, avoid)
      .map(({col,row},slot)=>({col,row,slot})); // Preserve deterministic weekly claim identity even if a candidate is rejected.
    const holeChance = Number(window.RuinSites?.treasureHoleChance?.()) || 0; // Rare: the "treasure" is the roof of a buried ruin (js/ruin-sites.js).
    const holeRng = deps._mbRng(deps._seedFromString(mapId + ':treasure-ruin-hole:' + weekIndex())); // Ruin-hole placement stays on its independent world-seeded stream.
    const tierRng = deps._mbRng(deps._seedFromString(mapId + ':treasure-tier:' + weekIndex())); // Tier stream does not alter scatter locations or hole rarity.
    return spots.filter(({col,row})=>rules.canPlaceBuried(zi.grid?.[row]?.[col],deps.TileType,true)&&rules.clearOf(col,row,ruinReservations,1)&&!rules.runtimePlacementReserved(deps._zoneLayouts?.get(mapId),col,row,window.WildernessObjectFootprints)).map(({ col, row, slot }) => {
      const ruinHole = holeRng() < holeChance; // A buried ruin replaces the chest; don't roll (or serialize) loot that can never be claimed.
      if (ruinHole) return { col, row, slot, found: false, ruinHole: true };
      const tier = rollTreasureTier(tierRng);
      const loot = _rollTreasureLootBundle(tier); // Persist this placement's manual, not a new roll on opening.
      const comboManualKey = rollComboManual('buriedTreasure'); // Temporary source separate from generic treasure-pool adapters.
      if (comboManualKey) loot.comboManualKey = comboManualKey;
      return { col, row, slot, found: false, tier, loot };
    });
  }

  // Saves created before blocked-terrain exclusion can already contain a
  // current-week chest under a road or waterway. Preserve that chest's
  // rolled loot, but move it to a deterministic legal tile. If a
  // pathological zone has no legal replacement, drop only that inaccessible
  // placement rather than leaving companion hints pointed at an impossible site.
  function _repairBlockedTreasurePlacements(mapId, persisted) {
    const zi = deps._zoneScenes.get(mapId); // Used to inspect the current authored terrain beneath persisted treasure.
    if (!zi?.grid || !persisted?.placements?.length) return 0;
    const rules = window.WildernessPlacementRules; // Save repair uses precisely the same policy as weekly scatter.
    const ruinReservations=_ruinReservations(mapId); // Repair legacy overlaps, not only invalid terrain.
    const layout = deps._zoneLayouts?.get(mapId); // Same live footprint identity used by the scatter mask.
    const footprints = window.WildernessObjectFootprints;
    const blocked = persisted.placements.filter(placement => !placement.found &&
      (!rules.canKeepBuried(zi.grid?.[placement.row]?.[placement.col],deps.TileType)||!rules.clearOf(placement.col,placement.row,ruinReservations,1)
        ||rules.runtimePlacementReserved(layout,placement.col,placement.row,footprints)));
    if (!blocked.length) return 0;
    const blockedSet = new Set(blocked); // Used to retain all unaffected placements without relying on coordinate equality.
    const kept = persisted.placements.filter(placement => !blockedSet.has(placement)); // Used as the repaired placement list and as occupied positions during replacement search.
    const blockedTerrainTiles = rules.blockedBuriedTiles(zi,deps.TileType,true); // Reserve every invalid terrain tile before sampling.
    const avoid = [...(deps._zoneReagentPersist.get(mapId)?.placements || []), ...(deps._zoneBerryPersist.get(mapId)?.placements || []), ...blockedTerrainTiles, ...kept, ...ruinReservations];
    const rng = deps._mbRng(deps._seedFromString(mapId + ':treasure-access-repair:' + weekIndex())); // Used to make save repair deterministic for this zone/week.
    const replacements = deps.findZoneFlatEmptyTiles(mapId, blocked.length, rng, avoid)
       .filter(({col,row})=>rules.canPlaceBuried(zi.grid?.[row]?.[col],deps.TileType,true)&&rules.clearOf(col,row,ruinReservations,1)&&rules.clearOf(col,row,kept,1)&&!rules.runtimePlacementReserved(layout,col,row,footprints)); // Retain only legal, unreserved replacement sites.
    let repaired = 0; // Used for repair diagnostics and to distinguish relocated chests from dropped inaccessible ones.
    for (let i = 0; i < blocked.length; i++) {
      const replacement = replacements[i]; // Used to move this legacy chest while preserving its existing loot bundle.
      if (!replacement) continue;
      blocked[i].col = replacement.col;
      blocked[i].row = replacement.row;
      blocked[i]._mesh = null;
      kept.push(blocked[i]);
      repaired++;
    }
    persisted.placements = kept;
    deps.debugLog?.(`repairZoneTreasureAccess(${mapId}): relocated ${repaired}, dropped ${blocked.length - repaired} inaccessible road/water/terrain chest(s)`);
    return blocked.length;
  }

  const TREASURE_CHEST_TEXTURE_PATH = 'assets/textures/crate_side.png'; // Used by every visible surface of buried/diggable treasure chests.
  let treasureChestTexture = null; // Shared by treasure-chest body/lid materials so each chest does not load another copy.

  function _treasureChestMaterial(color) {
    const material = new THREE.MeshLambertMaterial({ color });
    if (typeof THREE.TextureLoader !== 'function') return material;
    if (!treasureChestTexture) treasureChestTexture = new THREE.TextureLoader().load(TREASURE_CHEST_TEXTURE_PATH, window.CreatureTextureCache?.capFurnitureTexture); // Scaled once at load (source is 1378x1378).
    material.map = treasureChestTexture;
    material.needsUpdate = true;
    return material;
  }

  // Simple wood-and-band chest silhouette — same box+lid shape as
  // game.js's makeSellCrate/makeSupplyBox, now using the shared crate-side
  // surface art while preserving its existing wood/gold tint distinction.
  function _buildTreasureChestMesh(tier = 1) {
    const group = new THREE.Group();
    const woodColors = [0x6b4a2b, 0x63513e, 0x704a35, 0x51435b]; // Different wood tints distinguish uncovered tiers using the existing chest mesh.
    const bandColors = [0xcaa233, 0xb4bfc2, 0xe5b94b, 0xa8dcfa]; // Copper, iron, gold and luminous blue hardware.
    const resolved = treasureTier(tier);
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.42, 0.44), _treasureChestMaterial(woodColors[resolved - 1]));
    body.position.y = 0.21;
    body.castShadow = true;
    const lid = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.07, 0.46), _treasureChestMaterial(bandColors[resolved - 1]));
    lid.position.y = 0.445;
    lid.castShadow = true;
    group.add(body, lid);
    return group;
  }

  // Trench-floor world Y for a tile, for whatever plateau tier it sits
  // on — the same sunken height a real dug trench's own floor renders
  // at (see game.js's TRENCH_TOP/DEPRESSION_TOP) — computed regardless of
  // that tile's CURRENT type, so a chest can sit there genuinely buried
  // before it's ever dug.
  function _treasureChestBuriedY(mapId, col, row) {
    const tile = deps._zoneScenes.get(mapId)?.grid[row]?.[col];
    const tierY = (tile?.elevTier || 0) * deps.PLATEAU_UNIT;
    return deps.NORMAL_TOP + deps.TRENCH_TOP + tierY;
  }

  // A chest is a real world object (getButtons()/onAction()) from the
  // moment its zone is built, sitting at trench-floor depth — but
  // getButtons() only ever offers "Open" once this exact tile is
  // currently a real dug trench, so it can't be cheesed by standing
  // over undisturbed ground, and re-burying it (filling the trench back
  // in before opening) hides the option again.
  function _makeTreasureChestObject(mapId, col, row, placement, mesh) {
    let completingPick = false; // Ephemeral success-only reentry flag; never saved on the persistent placement or restored to bypass a lock.
    const tier = treasureTier(placement.tier); // Old saved chests stay weathered.
    const chestLabel = TREASURE_TIERS[tier].label + ' Buried Chest'; // Shared action, object and lock overlay naming.
    const chestObject = { // The success callback re-enters the live decorated action so discovery rewards still fire.
      id: 'treasurechest_' + mapId + '_' + col + '_' + row, type: 'treasure_chest',
      col, row, mesh,
      label: '🗝️ ' + chestLabel,
      getButtons() {
        if (placement.found || wasClaimed(mapId, placement)) return []; // A rebuilt stale chest offers no interaction.
        const tile = deps._zoneScenes.get(mapId)?.grid[row]?.[col];
        if (tile?.type !== deps.TileType.TRENCH) {
          return [{ icon: '🗝️', label: "Buried — dig a trench here to reach it", action: 'obj_open_treasure_chest', style: 'secondary', allowed: false }];
        }
        return [{ icon: '🗝️', label: 'Open ' + chestLabel + ' (Tier ' + tier + ' lock)', action: 'obj_open_treasure_chest', style: 'primary', allowed: true }];
      },
      onAction(action, lockAward = null) {
        if (action !== 'obj_open_treasure_chest') return { ok: false, message: 'Unknown action.' };
        const tile = deps._zoneScenes.get(mapId)?.grid[row]?.[col];
        if (tile?.type !== deps.TileType.TRENCH) return { ok: false, message: "It's still buried — dig a trench here to reach it." };
        if (placement.found || wasClaimed(mapId, placement)) return { ok: false, message: 'Already opened.' }; // Reject stale interaction buttons after the treasure is claimed.
        if (!completingPick) {
          const valid = () => !placement.found && deps.getCurrentArea() === mapId
            && deps._zoneTreasurePersist.get(mapId)?.placements?.includes(placement)
            && deps._zoneTreasureObjects.get(mapId)?.get(col + ',' + row) === chestObject
            && deps._zoneScenes.get(mapId)?.grid[row]?.[col]?.type === deps.TileType.TRENCH; // A replaced or weekly-rescattered chest cannot pay an obsolete victory.
          const started = window.ChestLockpicking?.open?.({
            id: chestObject.id + ':week:' + weekIndex(), title: chestLabel, tier, valid,
            onSuccess: lockAward => {
              let result; // The decorated action remains the only loot and rare-weapon reward authority.
              try {
                completingPick = true; // Only this synchronous success reentry skips the minigame.
                result = chestObject.onAction('obj_open_treasure_chest', lockAward); // Runs WeaponDiscoveryRewards after the normal treasure loot.
              } finally { completingPick = false; }
              if (result?.message) deps.showToast?.(result.message, result.ok === true);
              if (result?.ok) {
                // The world dispatcher saw an asynchronous false result, so it
                // never saved this successful chest. Persist the live inventory now.
                const saved = window.HobunjiRuntimeSave?.flushNow?.({ reason: 'buried-chest-lockpicked' })
                  ?? (typeof deps.saveMemberWorldData === 'function' ? (deps.saveMemberWorldData(), { ok: true }) : null);
                if (!saved || saved.ok === false || saved.captured === false)
                  deps.showToast?.('Chest opened, but the save was not confirmed. Check Save Diagnostics.', false);
              }
            },
          });
          // A pending minigame is NOT an opened chest. Keep result.ok false so
          // WeaponDiscoveryRewards cannot roll a weapon before a successful pick.
          return { ok: false, message: started ? '' : 'Lockpicking unavailable.', deferMemberSave: true };
        }
        const loot = placement.loot || {}; // Old saves and hand-authored chest placements need not contain any optional new rewards.
        const parts = [];
        const excludedBonusManuals = new Set(window.TechniqueScrolls?.allComboManeuverManuals?.()
          .filter(manual => (Number(deps.inventory[manual.key]) || 0) > 0).map(manual => manual.key) || []); // Exclude manuals waiting in the Pack without rerolling the chest's persisted loot.
        if (loot.comboManualKey) excludedBonusManuals.add(loot.comboManualKey); // The base chest manual must not be repeated by a perfect lock.
        const extraCount = Math.min(4, Math.max(0, Math.floor(Number(lockAward?.bonusDrops) || 0))); // At most four extra single rewards from the same town-value-gated treasure picker.
        let hasJumpBlueprint = !!loot.wagonBlueprintKey; // Limit each chest to one jump blueprint, including its persisted base loot.
        for (let extra = 0; extra < extraCount; extra++) {
          if (!hasJumpBlueprint) {
            const jump = window.WagonGarage?.rollJumpBlueprintItem?.(treasureTier(tier), deps.rnd); // Independent normal-rate opportunity per earned lock bonus.
            const key = jump && Object.keys(jump)[0]; // Shared bundle grant handles inventory caps and reward labels.
            if (key) {
              const grant = () => grantTreasureBundle({ wagonBlueprintKey: key }, 'buried-treasure');
              const labels = window.WorldPopupText?.withBonusReward ? window.WorldPopupText.withBonusReward(grant) : grant();
              if (labels?.length) {
                hasJumpBlueprint = true;
                parts.push(...labels.map(label => '✨ ' + label));
              }
            }
          }
          const manualKey = rollComboManual('buriedTreasure', excludedBonusManuals); // Each earned bonus gets its own normal 15% chance, without duplicating another lesson in this chest.
          if (manualKey && (Number(deps.inventory[manualKey]) || 0) < window.InventoryStacks.MAX_TOTAL) {
            excludedBonusManuals.add(manualKey); // Later bonus draws cannot choose this already-awarded lesson.
            const grant = () => { // Use the shared grant authority so a manual is never credited past the Pack cap.
              return grantTreasureBundle({ comboManualKey: manualKey }, 'buried-treasure');
            };
            const labels = window.WorldPopupText?.withBonusReward ? window.WorldPopupText.withBonusReward(grant) : grant();
            if (labels?.length) { parts.push(...labels.map(label => '✨ ' + label)); continue; }
          }
          const trinketKey = rollBuriedTrinket(tier, true); // Bonus trinkets remain collection-aware; capped pools fall back to metal/gold.
          if (trinketKey && window.TrinketSystem?.claimLoot) {
            const claim = () => {
              const labels = window.TrinketSystem.claimLoot({ [trinketKey]: 1 }, 'buried-treasure');
              return labels;
            };
            const labels = window.WorldPopupText?.withBonusReward ? window.WorldPopupText.withBonusReward(claim) : claim();
            parts.push(...(labels || []).map(label => '✨ ' + label));
            continue;
          }
          const metal = (!deps.getLootPools || _rollTreasureChance('metalBars', 1)) ? _rollTreasureMetalKeys(true)[0] : null; // Earned bars favor higher eligible metals without bypassing authored conditions or Town Value.
          const itemKey = metal && deps.metalBarItemKey(metal);
          if (itemKey && (Number(deps.inventory[itemKey]) || 0) < window.InventoryStacks.MAX_TOTAL) {
            const before = Math.max(0, Number(deps.inventory[itemKey]) || 0);
            const add = () => { deps.inventory[itemKey] = Math.min(window.InventoryStacks.MAX_TOTAL, before + 1); }; // The inventory proxy emits the actual credited bonus quantity.
            if (window.WorldPopupText?.withBonusReward) window.WorldPopupText.withBonusReward(add); else add();
            if (deps.inventory[itemKey] > before) parts.push('✨ ' + (deps.ITEM_DEFS[itemKey]?.label || deps.METAL_DEFS[metal]?.label + ' Bar'));
          } else {
            const add = () => { deps.inventory.gold = (deps.inventory.gold || 0) + 12; }; // Existing currency fallback, also marked as earned.
            if (window.WorldPopupText?.withBonusReward) window.WorldPopupText.withBonusReward(add); else add();
            parts.push('✨ 12g');
          }
        }
        parts.push(...grantTreasureBundle(loot, 'buried-treasure'));
        placement.found = true;
        rememberChestClaim(mapId, placement); // The permanent weekly claim survives even if scene disposal loses the placement array.
        window.HobunjiActivityEvents?.emit('chest_opened', { buried: true, mapId });
        mesh.userData?.disposeChestCollision?.(); // Claimed chest no longer occupies the trench.
        deps._zoneScenes.get(mapId)?.scene.remove(mesh);
        const groups = deps._zoneTreasureMeshGroups.get(mapId);
        if (groups) { const i = groups.indexOf(mesh); if (i >= 0) groups.splice(i, 1); }
        deps._zoneTreasureObjects.get(mapId)?.delete(col + ',' + row);
        const persisted = deps._zoneTreasurePersist.get(mapId);
        if (persisted) persisted.placements = persisted.placements.filter(p => p !== placement);
        deps.refreshItemScroll();
        deps.buildInventoryGrid();
        deps.buildPackClothingSection();
        return { ok: true, message: 'Opened the ' + chestLabel + ': ' + parts.join(', ') };
      },
    };
    return chestObject;
  }

  function _clearZoneTreasureMeshes(mapId) {
    const scene = deps._zoneScenes.get(mapId)?.scene;
    const groups = deps._zoneTreasureMeshGroups.get(mapId);
    if (groups) groups.forEach(g => {g.userData?.disposeChestCollision?.();scene?.remove(g);});
    deps._zoneTreasureMeshGroups.delete(mapId);
    deps._zoneTreasureObjects.delete(mapId);
  }

  // Registers/unregisters a zone's buried chests as getWorldObjectAt
  // objects to match each one's tile's CURRENT type — called after
  // ensureZone and after every refreshZoneGroundVisuals (i.e. any
  // dig/fill/raise/till/smooth in this zone). A chest is only ever
  // registered while its tile is a real dug trench; the moment a tile
  // ISN'T one (never dug yet, or filled back in), it's unregistered —
  // getWorldObjectAt then returns null there, same as any other patch of
  // ground. This is deliberate: registering it unconditionally (even
  // with an always-disabled "buried" button) would make it the ONLY
  // thing the action bar shows at that tile, permanently pre-empting
  // the normal dig/fill/till prompt a player needs to actually reach
  // it. The chest's mesh (placement._mesh) is untouched either way —
  // it's still buried beneath the ground and reappears once dug without
  // rebuilding anything, exactly like before.
  // Surface and buried chests share one model and collision envelope.
  function registerChestCollision(area, id, mesh) {
    if (!mesh?.position) return null;
    const {x,y,z}=mesh.position; // Unscaled scene children, in world tiles.
    return window.WorldCollision?.registerPhysicalProp?.({
      area,id,owner:mesh,
      bounds:{minX:x-.31,maxX:x+.31,minZ:z-.23,maxZ:z+.23,minY:y,maxY:y+.48}
    })?.dispose || null;
  }

  function syncZoneInteractivity(mapId) {
    const persisted = deps._zoneTreasurePersist.get(mapId);
    const zi = deps._zoneScenes.get(mapId);
    if (!persisted || !zi) return;
    let objMap = deps._zoneTreasureObjects.get(mapId);
    if (!objMap) { objMap = new Map(); deps._zoneTreasureObjects.set(mapId, objMap); }
    for (const placement of persisted.placements.slice()) {
      const key = placement.col + ',' + placement.row;
      if (placement.found || wasClaimed(mapId, placement)) {
        placement._mesh?.userData?.disposeChestCollision?.();
        objMap.delete(key); // No stale interaction targets after a restored claim.
        continue;
      }
      const isDug = zi.grid[placement.row]?.[placement.col]?.type === deps.TileType.TRENCH;
      if (placement.ruinHole) {
        // Digging it out opens a shaft into a fresh ruin instead of a chest.
        // The hole's own lifetime (until cleared or the next Tothal Shift)
        // lives in js/ruin-sites.js, not in this weekly treasure record.
        if (isDug && window.RuinSites?.openHole) {
          placement.found = true;
          persisted.placements = persisted.placements.filter(entry => entry !== placement);
          window.RuinSites.openHole(mapId, placement.col, placement.row);
        }
        continue;
      }
      if (!placement._mesh) continue;
      if (isDug && !objMap.has(key)) {
        objMap.set(key, _makeTreasureChestObject(mapId, placement.col, placement.row, placement, placement._mesh));
        const mesh=placement._mesh; // Only exposed wood occupies space; undug/reburied chests remain subterranean.
        if(mesh.userData)mesh.userData.disposeChestCollision=registerChestCollision(mapId,'buried-chest:'+key,mesh);
      } else if (!isDug && objMap.has(key)) {
        placement._mesh.userData?.disposeChestCollision?.();
        if(placement._mesh.userData)delete placement._mesh.userData.disposeChestCollision;
        objMap.delete(key);
      }
    }
  }

  // Called alongside game.js's ensureZoneReagents/window.WildBerries.
  // ensureZone on every zone entry — rescatters only once a new week
  // starts (see weekIndex); otherwise just rebuilds whatever this
  // week's not-yet-found placements still are, each buried at its own
  // trench-floor depth (see _treasureChestBuriedY).
  function ensureZone(mapId) {
    if (typeof WildernessMapGenerator === 'undefined') return;
    const zi = deps._zoneScenes.get(mapId);
    if (!zi) return;
    let persisted = deps._zoneTreasurePersist.get(mapId);
    let suppressedClaims = 0; // A claim found in a stale placement snapshot forces its meshes to be rebuilt.
    if (persisted?.week === weekIndex()) {
      const occupiedSlots = new Set(persisted.placements.map(p => p.slot).filter(s => Number.isInteger(s) && s >= 0)); // Legacy saves predate stable weekly scatter slots.
      let legacySlot = 0; // Assign each remaining legacy chest a distinct ordinal before any future opening can remove it.
      for (const placement of persisted.placements) {
        if (Number.isInteger(placement.slot) && placement.slot >= 0) continue;
        while (occupiedSlots.has(legacySlot)) legacySlot++;
        placement.slot = legacySlot;
        occupiedSlots.add(legacySlot++);
      }
      const before = persisted.placements.length; // An old state restore cannot reinstate a chest that this character already opened.
      persisted.placements = persisted.placements.filter(placement => !wasClaimed(mapId, placement));
      suppressedClaims = before - persisted.placements.length;
      const repairedBlockedPlacements = _repairBlockedTreasurePlacements(mapId, persisted); // Repair invalid saved terrain without changing claimed slots.
      if (deps._zoneTreasureMeshGroups.has(mapId) && repairedBlockedPlacements === 0 && suppressedClaims === 0) return;
    } else {
      const scattered = _scatterTreasureForZone(mapId); // Regeneration may happen after the zone's original placement record was disposed.
      const placements = scattered.filter(placement => !wasClaimed(mapId, placement)); // Preserve actual weekly respawns while blocking collected locations.
      suppressedClaims = scattered.length - placements.length;
      persisted = { week: weekIndex(), placements };
      deps._zoneTreasurePersist.set(mapId, persisted);
    }
    if (suppressedClaims) deps.debugLog?.(`ensureZoneTreasure(${mapId}): restored ${suppressedClaims} opened chest claim(s)`); // In-game mobile log helps diagnose zone churn.
    _clearZoneTreasureMeshes(mapId);
    const groups = [];
    deps._zoneTreasureObjects.set(mapId, new Map());
    for (const placement of persisted.placements) {
      if (placement.found || placement.ruinHole) continue; // A ruin hole has no chest to show once dug.
      const { col, row } = placement;
      const mesh = _buildTreasureChestMesh(placement.tier);
      mesh.position.set(col + 0.5, _treasureChestBuriedY(mapId, col, row), row + 0.5);
      zi.scene.add(mesh);
      groups.push(mesh);
      // Tracked on the placement (not just built here) so
      // syncZoneInteractivity can reach it later without rebuilding —
      // the mesh itself never moves or gets swapped.
      placement._mesh = mesh;
    }
    deps._zoneTreasureMeshGroups.set(mapId, groups);
    // Only registers a chest as an interactable getWorldObjectAt object
    // for tiles that are ALREADY a dug trench (mid-session state, e.g.
    // re-entering a zone after digging one up earlier).
    syncZoneInteractivity(mapId);
    const tierCounts = persisted.placements.filter(p => !p.found && !p.ruinHole).reduce((counts, placement) => {
      const tier = treasureTier(placement.tier);
      counts[tier] = (counts[tier] || 0) + 1;
      return counts;
    }, {}); // Mobile debug log reveals tier counts without the browser console.
    deps.debugLog?.(`ensureZoneTreasure(${mapId}): built ${groups.length} buried chest(s) for week ${weekIndex()} (tiers ${JSON.stringify(tierCounts)})`);
  }

  // Nearest still-buried chest in a zone (its tile isn't a dug trench
  // yet), in the same pixel-space coordinates as creature x/y — used by
  // game.js's updateCompanions treasure-hint branch and updateSparkles.
  const authoredHintCache={area:null,expires:0,spots:[]}; // Prevent a world-metadata clone on every companion frame; terrain checks still filter freshly dug tiles.
  function nearestBuriedPixelPos(mapId, fromX, fromY) {
    const persisted = deps._zoneTreasurePersist.get(mapId);
    const now=Date.now();
    if(authoredHintCache.area!==mapId||now>=authoredHintCache.expires){
      authoredHintCache.area=mapId;
      authoredHintCache.expires=now+750;
      authoredHintCache.spots=window.RuinSites?.authoredDigSpots?.(mapId)||[];
    }
    const authored=authoredHintCache.spots; // Companions can point to the named tomb's excavation tile without repeated saves reads.
    let best = null, bestDist = Infinity;
    for (const placement of [...(persisted?.placements||[]),...authored]) {
      if (placement.found) continue;
      const tile = deps._zoneScenes.get(mapId)?.grid[placement.row]?.[placement.col];
      if (tile?.type === deps.TileType.TRENCH) continue; // already dug — no longer "buried"
      const x = (placement.col + 0.5) * deps.TILE, y = (placement.row + 0.5) * deps.TILE;
      const d = Math.hypot(x - fromX, y - fromY);
      if (d < bestDist) { bestDist = d; best = { x, y, dist: d }; }
    }
    return best;
  }

  // Only rescatters zones whose week has actually gone stale (unlike
  // reagents/berries, treasure isn't meant to reroll every day) — see
  // game.js's advanceDay.
  function respawnAll() {
    if (typeof WildernessMapGenerator === 'undefined') return;
    for (const mapId of WildernessMapGenerator.zoneMapIds()) {
      const persisted = deps._zoneTreasurePersist.get(mapId);
      if (persisted && persisted.week === weekIndex()) continue; // not stale yet
      _clearZoneTreasureMeshes(mapId);
      deps._zoneTreasurePersist.delete(mapId);
    }
    if (deps.isZoneArea(deps.getCurrentArea())) ensureZone(deps.getCurrentArea());
  }

  function serializeState() {
    const out = {};
    deps._zoneTreasurePersist.forEach((v, mapId) => {
      const placements = (v.placements || []).map(placement => {
        const { _mesh, ...savedPlacement } = placement || {}; // Runtime Three.js chest mesh is used only for live interaction/rendering and must never enter save JSON.
        return savedPlacement;
      });
      const claims = claimedChestTilesByZone.get(mapId); // Claimed coordinates are saved even though opened placements themselves are removed.
      out[mapId] = { week: v.week, placements,
        ...(claims?.week === v.week ? { claimedTiles: [...claims.tiles], claimedSlots: [...claims.slots] } : {}) };
    });
    for (const [mapId, claims] of claimedChestTilesByZone) {
      if (!out[mapId] && claims.week === weekIndex() && claims.tiles.size) {
        out[mapId] = { week: claims.week, claimedTiles: [...claims.tiles], claimedSlots: [...claims.slots] }; // Claim-only entry: a lost placement map must not be serialized as an empty complete scatter.
      }
    }
    return out;
  }
  function restoreState(saved) {
    for (const mapId of [...deps._zoneTreasureMeshGroups.keys()]) _clearZoneTreasureMeshes(mapId); // Quick loads and character changes must not keep an old world's mesh/action cache.
    deps._zoneTreasurePersist.clear();
    claimedChestTilesByZone.clear(); // Changing character/world must not inherit the previous character's opened chests.
    Object.entries(saved || {}).forEach(([mapId, v]) => {
      if (!v || !Number.isInteger(v.week)) return;
      if (Array.isArray(v.placements)) deps._zoneTreasurePersist.set(mapId, { week: v.week, placements: v.placements });
      const legacy = (Array.isArray(v.placements) ? v.placements : [])
        .filter(placement => placement?.found && !placement.ruinHole).map(chestTileKey); // Legacy found=true placements remain valid claim tombstones.
      const claimedTiles = [...(Array.isArray(v.claimedTiles) ? v.claimedTiles : []), ...legacy]
        .filter(key => typeof key === 'string' && /^\d+,\d+$/.test(key)); // Reject malformed coordinates in a damaged save.
      const claimedSlots = (Array.isArray(v.claimedSlots) ? v.claimedSlots : [])
        .filter(slot => Number.isInteger(slot) && slot >= 0 && slot < 100000); // Ignore invalid scatter-slot values in damaged saves.
      if (claimedTiles.length || claimedSlots.length)
        claimedChestTilesByZone.set(mapId, { week: v.week, tiles: new Set(claimedTiles), slots: new Set(claimedSlots) });
    });
  }

  // Rising sparkle hint for a still-buried chest within the companion's
  // treasure-hint radius of the player — the only surface sign one exists
  // at all, since the
  // chest itself is genuinely hidden under the ground mesh until dug
  // (see _treasureChestBuriedY). Reuses game.js's action-particle
  // overlay system (spawnActionParticles/updateActionParticles/
  // drawActionParticles) rather than a real 3D emitter, so it renders
  // through the very terrain that's hiding the chest, the way a
  // stylized "something's glowing down there" effect should.
  let _treasureSparkleTimer = 0;
  const TREASURE_SPARKLE_RANGE_PX_MUL = 9; // Match the companion's smell radius so the player sees the same site it is announcing.
  const TREASURE_SPARKLE_PARTICLES = 3; // A single eight-pixel glyph was too easy to miss behind terrain and mobile UI.
  function updateSparkles(dt) {
    const currentArea = deps.getCurrentArea();
    if (!deps.isZoneArea(currentArea)) return;
    _treasureSparkleTimer -= dt;
    if (_treasureSparkleTimer > 0) return;
    _treasureSparkleTimer = 0.3 + Math.random() * 0.3;
    const persisted = deps._zoneTreasurePersist.get(currentArea);
    const authored=window.RuinSites?.authoredDigSpots?.(currentArea)||[]; // Named tombs reuse buried-treasure sparkle hints until excavated.
    if(!persisted&&!authored.length)return;
    const rangePx = deps.TILE * TREASURE_SPARKLE_RANGE_PX_MUL;
    for (const placement of [...(persisted?.placements||[]),...authored]) {
      if (placement.found) continue;
      const tile = deps._zoneScenes.get(currentArea)?.grid[placement.row]?.[placement.col];
      if (tile?.type === deps.TileType.TRENCH) continue; // already dug — no hint needed
      const cx = placement.col + 0.5, cz = placement.row + 0.5;
      const dPx = Math.hypot(cx * deps.TILE - deps.player.x, cz * deps.TILE - deps.player.y);
      if (dPx > rangePx) continue;
      const surfaceY = deps.tileSurfaceYInArea
        ? deps.tileSurfaceYInArea(tile, currentArea)
        : deps.NORMAL_TOP + (tile?.elevTier || 0) * deps.PLATEAU_UNIT;
      for (let particleIndex = 0; particleIndex < TREASURE_SPARKLE_PARTICLES; particleIndex++) {
        if (deps.actionParticles.length >= deps.ACTION_FX_LIMIT) deps.actionParticles.shift();
        deps.actionParticles.push({
          x: cx + (Math.random() - 0.5) * 0.5,
          y: surfaceY + 0.08 + particleIndex * 0.025,
          z: cz + (Math.random() - 0.5) * 0.5,
          vx: (Math.random() - 0.5) * 0.16,
          vy: 0.38 + Math.random() * 0.36,
          vz: (Math.random() - 0.5) * 0.16,
          age: 0,
          maxAge: 1.15 + Math.random() * 0.65,
          size: 13 + Math.random() * 8,
          emoji: particleIndex === 1 ? '✦' : '✨',
          color: particleIndex === 1 ? '#fff3a6' : '#ffe27a',
          gravity: -0.22, // decelerates the rise gently rather than arcing back down
        });
      }
    }
  }

  // Ordinary chest openings retain their richer bundle format. Mixed corpse
  // tables need inventory stacks, so adapt that exact generator output here
  // rather than independently approximating its metal/dye/manual chances.
  function rollTreasureBundle(tier = 1, source = 'buried-treasure') {
    if (!deps?.getLootPools || typeof deps.rnd !== 'function') return null;
    return _rollTreasureLootBundle(tier,true,source);
  }

  // Chest and Gullet rewards share the full grant path, including unique gear,
  // bound relics, potion provenance and the inventory stack cap.
  function grantTreasureBundle(loot, source = 'buried-treasure') {
    if (!loot || !deps?.inventory) return null;
    const parts = [];
    const addStack = (key, fallbackLabel, fallbackIcon, potion = false) => {
      if (typeof key !== 'string' || !key) return;
      const before = Math.max(0, Number(deps.inventory[key]) || 0); // Count only accepted additions, not attempted capped drops.
      if (before >= window.InventoryStacks.MAX_TOTAL) return;
      deps.inventory[key] = Math.min(window.InventoryStacks.MAX_TOTAL, before + 1);
      const added = deps.inventory[key] - before;
      if (added <= 0) return;
      if (potion) window.AlchemySystem?.recordPotionAcquisition?.(key, added);
      parts.push((deps.ITEM_DEFS?.[key]?.icon || fallbackIcon) + ' ' + (deps.ITEM_DEFS?.[key]?.label || fallbackLabel));
    };
    for (const metalKey of (loot.metalKeys || [])) {
      const key = deps.metalBarItemKey?.(metalKey);
      addStack(key, (deps.METAL_DEFS?.[metalKey]?.label || metalKey) + ' Bar', '🔶');
    }
    for (const dyeItemKey of (loot.dyeItemKeys || [])) addStack(dyeItemKey, 'Mystery Dye', '🎨');
    if (loot.gold > 0) {
      deps.inventory.gold = (Number(deps.inventory.gold) || 0) + loot.gold;
      parts.push('💰' + loot.gold + 'g');
    }
    if (loot.upgradeOre?.itemKey) {
      const { itemKey, oreKey, quantity } = loot.upgradeOre;
      const before = Math.max(0, Number(deps.inventory[itemKey]) || 0);
      const added = Math.min(window.InventoryStacks.MAX_TOTAL, before + quantity) - before;
      if (added > 0) {
        deps.inventory[itemKey] = before + added;
        window.TownMine?.recordHeldOres?.([oreKey]);
        parts.push((deps.ITEM_DEFS?.[itemKey]?.icon || '🪨') + ' ' + (deps.ITEM_DEFS?.[itemKey]?.label || oreKey) + '×' + added);
      }
    }
    addStack(loot.potionKey, 'Potion', '🧪', true);
    addStack(loot.recipeItemKey, 'Alchemy Recipe', '📜');
    addStack(loot.combatManualKey, 'Combat Manual', '📕');
    // Gullet catch marks its receipt before calling this grant; reentry cannot pay twice.
    const comboManualKey = source === 'gulletFish' ? rollComboManual('gulletFish') : source === 'buried-treasure' ? loot.comboManualKey : null; // No generic source receives a maneuver lesson.
    addStack(comboManualKey, 'Combo Manual', '📕');
    addStack(loot.battleTacticKey, 'Technique: Quick-throw', '📜');
    if(source==='gulletFish'&&loot.hookTacticKey===window.BattleTactics?.UNLOCK_ITEMS?.hook?.key)addStack(loot.hookTacticKey, 'Technique: Hook', '📜');
    if (loot.ammoPouch) addStack(window.AlchemySystem?.pickAmmoPouch?.(['shrapnel', 'concussive'], deps.rnd), 'Ammo Pouch', '👝');
    if (loot.clothing) {
      const pack = deps.getPackClothing?.(); // Do not claim clothing that the current inventory cannot store.
      if (Array.isArray(pack)) {
        pack.push({ ...loot.clothing });
        parts.push('👘 ' + loot.clothing.label);
      }
    }
    addStack(loot.wagonBlueprintKey, 'Wagon Blueprint', '📐');
    addStack(loot.breedingPotionKey, 'Breeding Potion', '🧪', true);
    addStack(loot.masteryScrollKey, 'Mastery Scroll', '📜');
    if (loot.trinketKey) parts.push(...(window.TrinketSystem?.claimLoot?.({ [loot.trinketKey]: 1 }, source) || [])); // Physical Pack trinkets are registered separately.
    if (loot.enchantedRelic) {
      const key = window.HarlyaoRelics?.encodeBoundKey?.(loot.enchantedRelic); // Encoded shape/enchantments survive save/reload and Garanki unbinding.
      if (key && window.HarlyaoRelics?.ensureBoundItemDef?.(key) && !(deps.inventory[key] > 0)) {
        deps.inventory[key] = 1; // Chest's own canonical save follows placement removal; no early relic-only save.
        parts.push('🗡️ ' + (deps.ITEM_DEFS[key]?.label || 'Bound Enchanted Weapon'));
      }
    }
    return parts;
  }

  function rollTreasureLootAsItems(context = {}) {
    if (!deps?.getLootPools || typeof deps.rnd !== 'function') return null; // A partially initialized dungeon-test / pre-bootstrap wilderness adapter falls back to LootRolling's original flat entries.
    const bundle = _rollTreasureLootBundle(1,false);
    const gained = {}; // Individual quantity stacks consumed by LootRolling and corpse containers.
    const add = (key, amount = 1) => {
      if (typeof key !== 'string' || !key || !(Number(amount) > 0)) return;
      gained[key] = (gained[key] || 0) + Number(amount);
    };
    for (const metal of bundle.metalKeys || []) add(deps?.metalBarItemKey?.(metal)); // Smithing bars use canonical inventory keys, never raw metal-type IDs.
    for (const key of bundle.dyeItemKeys || []) add(key);
    add('gold', bundle.gold);
    for (const key of [bundle.potionKey, bundle.recipeItemKey, bundle.combatManualKey]) add(key);
    // Clothing needs its complete dyed item record, not a fabricated inventory
    // key. Callers that can store garments supply the optional out-array.
    if (bundle.clothing && Array.isArray(context.clothingDrops)) context.clothingDrops.push(bundle.clothing);
    return gained;
  }

  window.WildTreasure = {
    init,
    weekIndex,
    TREASURE_TIERS,
    rollTreasureTier,
    rollTreasureBundle,
    grantTreasureBundle,
    refreshTreasureInventory: () => { deps?.refreshItemScroll?.(); deps?.buildInventoryGrid?.(); deps?.buildPackClothingSection?.(); },
    rollTreasureLootAsItems,
    rollTreasureMetalBarLoot,
    buildChestMesh: _buildTreasureChestMesh, // Shared surface chest model for bandit camps.
    registerChestCollision,
    ensureZone,
    placementReservations: mapId => deps?._zoneTreasurePersist?.get(mapId)?.placements?.filter(p=>!p.found)||[], // Read-only positions used by ruin placement; do not initialize or rescatters here.
    syncZoneInteractivity,
    releaseZone: mapId => { for(const group of deps?._zoneTreasureMeshGroups.get(mapId)||[])group.userData?.disposeChestCollision?.(); }, // Leave meshes attached until the scene owner disposes its geometry.
    nearestBuriedPixelPos,
    DIG_SPOT_PERCEPTION_TILES:TREASURE_SPARKLE_RANGE_PX_MUL, // Shared Stone range anchor, in logical tiles.
    respawnAll,
    serializeState,
    restoreState,
    updateSparkles,
    debugClaims: () => Object.fromEntries([...claimedChestTilesByZone].map(([mapId, record]) =>
      [mapId, { week:record.week, claimed:[...record.tiles], slots:[...record.slots] }])), // In-game/mobile diagnostics show exactly which buried chest tiles cannot respawn.
  };
})();