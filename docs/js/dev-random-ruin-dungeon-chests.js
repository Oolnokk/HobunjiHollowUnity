// Dungeon Chests for the Random Test Ruin. Each chest rolls its tier's pool
// from docs/config/loot/loot-pools.json (dungeonChest_tier1..4, authored in
// the loot-shop editor) through the shared
// LootRolling.rollLootPool(), and grants the result with DevSpawner's
// grantLoot dep. Puzzle modules create chests with create(); opening is an
// ordinary nearby world interaction supplied by the owning module.
(() => {
  'use strict';

  const DS = window.DynamicSurfaces;
  const DevSpawner = window.DevSpawner;
  if (!window.THREE || !DS || !DevSpawner) return;

  const TIERS = Object.freeze({
    1:{ name:'Weathered', band:0x6b5a44, glow:0xb8a78a },
    2:{ name:'Bronze-bound', band:0x7c858c, glow:0xc9d6df },
    3:{ name:'Gilded', band:0xd4a632, glow:0xffd66a },
    4:{ name:'Ancient', band:0x6fd1c4, glow:0x9ff5ff },
  });
  const LID_OPEN_ANGLE = -1.95;
  const LID_SPEED = 2.4; // Radians per second.

  let deps = null;
  const nativeDevInit = DevSpawner.init;
  DevSpawner.init = function (injectedDeps) {
    deps = injectedDeps;
    return nativeDevInit.call(this, injectedDeps);
  };

  const chests = new Set();
  let haloTexture = null;

  function basic(color) {
    return window.ProceduralFurniture.makePartMaterial({materialTexture:'carved_smooth.png',materialLighting:'unlit',color:'#7a746b',materialFillMode:'never'});
  }

  function bronze() {
    return window.ProceduralFurniture.makePartMaterial({materialTexture:'carved_smooth.png',materialLighting:'unlit',color:'#b08d57',materialFillEnabled:true,materialFillColor:'#b08d57',materialFillMode:'always'});
  }

  function halo(color) {
    if (!haloTexture) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const ctx = canvas.getContext('2d');
      const gradient = ctx.createRadialGradient(32, 32, 2, 32, 32, 31);
      gradient.addColorStop(0, 'rgba(255,255,255,.95)');
      gradient.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, 64, 64);
      haloTexture = new THREE.CanvasTexture(canvas);
    }
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map:haloTexture, color, transparent:true, depthWrite:false, fog:false, opacity:.55 }));
    sprite.scale.set(1.1, 1.1, 1);
    sprite.userData.devRuinFootprintIgnore = true;
    return sprite;
  }

  // ── Upgrade-ore rewards ───────────────────────────────────────────────────
  // T = the deepest UNLOCKED mine tier (TownMine.unlockedMineTier). Ruin tier
  // (cave I / hole II / lich III), not chest rarity, decides the band. Extra
  // higher-tier ore in the final vault is in addition to a guaranteed current-tier batch.
  const RUIN_TIER_INDEX = Object.freeze({ cave: 1, hole: 2, lich: 3 });
  const ORE_REWARDS = Object.freeze({
    ordinaryTier1Chance: 0.35,   // Tier I ordinary chest: chance of 2–3 T.
    outerTier2NextChance: 0.20,  // Tier II outer vault chest: small extra chance of 2–3 T+1.
    outerTier3AdvancedChance: 0.35, // Tier III outer vault chest: chance of the advanced sub-pool.
    advancedTwoAheadChance: 0.25, // Advanced sub-pool: 75% 4–6 T+1, 25% 2–3 T+2.
  });
  function ruinTierIndex(chest) {
    return RUIN_TIER_INDEX[chest.formulaTier] || (Number.isInteger(chest.formulaTier) ? Math.max(1, Math.min(3, chest.formulaTier)) : 1);
  }
  function oreKeyForMineTier(tier) {
    const mats = (window.MetalReinforcement?.REFORGE_MATERIALS || []).filter(m => m.obtainable);
    if (!mats.length) return null;
    const capped = Math.max(1, Math.min(mats[mats.length - 1].mineTier, tier)); // Above Kanthium falls back to Kanthium; Adamaercium never enters the economy.
    return 'ore_' + (mats.find(m => m.mineTier === capped) || mats[mats.length - 1]).key;
  }
  function rollUpgradeOre(chest, rnd = random) {
    if (chest.culture === 'hachutu') return {};
    const T = Math.max(1, Math.floor(Number(window.TownMine?.unlockedMineTier?.()) || 1));
    const ruin = ruinTierIndex(chest);
    const role = chest.rewardRole || 'ordinary';
    const out = {};
    const add = (tier, min, max) => {
      const key = oreKeyForMineTier(tier);
      if (!key) return;
      out[key] = (out[key] || 0) + min + Math.floor(rnd() * (max - min + 1));
    };
    const advanced = () => (rnd() < ORE_REWARDS.advancedTwoAheadChance ? add(T + 2, 2, 3) : add(T + 1, 4, 6));
    if (role === 'ordinary') {
      if (ruin === 1) { if (rnd() < ORE_REWARDS.ordinaryTier1Chance) add(T, 2, 3); }
      else if (ruin === 2) add(T, 4, 6);
      else add(T + 1, 2, 3);
    } else if (role === 'outer') {
      add(T, 4, 6);
      if (ruin === 2 && rnd() < ORE_REWARDS.outerTier2NextChance) add(T + 1, 2, 3);
      if (ruin === 3 && rnd() < ORE_REWARDS.outerTier3AdvancedChance) advanced();
    } else if (role === 'central') {
      add(T, 4, 6);
      if (ruin <= 2) add(T + 1, 2, 3); // Tier I and II central vaults guarantee the next obtainable ore.
      if (ruin === 3) advanced();
    }
    return out;
  }
  function clampTier(tier) {
    return Math.max(1, Math.min(4, Math.round(Number(tier) || 1)));
  }

  // Builds a chest facing +Z in its own frame; `yaw` turns that face toward
  // wherever the player approaches from.
  function create(options = {}) {
    const tier = clampTier(options.tier);
    const look = TIERS[tier];
    const authored = window.DevRandomRuinFurniturePieces?.solid?.('ruinDungeonChestT' + tier); // docs/config/furniture-authored/ruinDungeonChestT1-4.json
    const group = authored || new THREE.Group();
    group.name = 'dev_ruin_dungeon_chest_' + (options.id || chests.size);
    group.userData.devRuinDungeonChest = true;
    group.userData.interactive3D = true;
    group.userData.devRuinInteractionType = 'dungeonChest';
    let hinge;
    if (authored) hinge = window.DevRandomRuinFurniturePieces.pivotParts(group, ['lid', 'lid_band', 'lock'], new THREE.Vector3(0, .43, -.26), 'hinge');
    else {
    const body = new THREE.Mesh(new THREE.BoxGeometry(.78, .42, .52), basic(0x5a3b22));
    body.position.y = .21;
    const trim = new THREE.Mesh(new THREE.BoxGeometry(.82, .06, .56), bronze());
    trim.position.y = .40;
    const bandL = new THREE.Mesh(new THREE.BoxGeometry(.07, .44, .56), bronze());
    bandL.position.set(-.26, .22, 0);
    const bandR = bandL.clone();
    bandR.position.x = .26;
    hinge = new THREE.Group(); // Pivot on the back edge so the lid swings open away from the player.
    hinge.position.set(0, .43, -.26);
    const lid = new THREE.Mesh(new THREE.BoxGeometry(.8, .16, .54), basic(0x6b4728));
    lid.position.set(0, .08, .27);
    const lidBand = new THREE.Mesh(new THREE.BoxGeometry(.82, .05, .56), bronze());
    lidBand.position.set(0, .16, .27);
    const lock = new THREE.Mesh(new THREE.BoxGeometry(.12, .14, .04), bronze());
    lock.position.set(0, .02, .55);
    hinge.add(lid, lidBand, lock);
    group.add(body, trim, bandL, bandR, hinge);
    }
    const glow = halo(look.glow);
    glow.position.y = .5;
    group.add(glow);
    group.position.set(Number(options.x) || 0, Number(options.y) || 0, Number(options.z) || 0);
    group.rotation.y = Number(options.yaw) || 0;
    (options.parent || null)?.add?.(group);

    const chest = {
      id:String(options.id || group.name),
      tier,
      tierName:look.name,
      poolId:'dungeonChest_tier' + tier,
      boss:options.boss === true, // Boss-vault weapon rewards draw the final formula pool.
      rewardRole:options.rewardRole==='outer'||options.rewardRole==='central'?options.rewardRole:'ordinary', // Explicit final-vault position for upgrade-ore rewards (never inferred from mesh size).
      secret:options.secret===true, // Optional room caches use the low-tier lock but the same equipment split.
      secretRevealed:options.secret!==true||options.initialRevealed===true, // Glow is extremely faint until the hiding mechanism is discovered.
      culture:options.culture==='hachutu'?'hachutu':'harlyao', // Only the dev Hachutu temple requests this culture.
      formulaTier:window.DevRandomRuin?.getRuntimeContext?.()?.tier || tier, // Capture the owning ruin rarity at creation.
      theme:options.theme || window.DevRandomRuin?.getState?.()?.theme || null, // Capture the owning ruin's theme so another generated ruin cannot change this chest's loot family.
      group, hinge, glow,
      opened:false,
      lidAngle:0,
      loot:null,
      ruinSeed:window.DevRandomRuin?.getSeed?.()??null, // Captures the active generated ruin identity before leaving or rerolling its scene.
    };
    if(chest.ruinSeed!==null&&window.RuinSites?.isActiveRuinChestOpened?.(chest.id,chest.ruinSeed)===true){
      chest.opened=true;chest.lidAngle=LID_OPEN_ANGLE;
      if(chest.hinge)chest.hinge.rotation.x=LID_OPEN_ANGLE;
      if(chest.glow?.material)chest.glow.material.opacity=0; // Re-entered ruins show the opened lid and cannot grant rewards twice.
    }
    chest.control = {
      kind:'dungeonChest', object:group, promptRoot:group, range:1.6, priority:22, claimAction1:true, touchIcon:'🗝️',
      available:() => !chest.opened, // Engagement does not prevent opening a chest.
      label:() => `Open ${look.name} Dungeon Chest`,
      onPress:() => pickLock(chest),
    };
    chests.add(chest);
    return chest;
  }

  function pickLock(chest) {
    if (!chest || chest.opened) return false;
    const started = window.ChestLockpicking?.open?.({
      id: chest.id + ':ruin:' + String(chest.ruinSeed ?? 'local'), title: chest.tierName + ' Dungeon Chest', tier: chest.tier,
      valid: () => !chest.opened && inScene(chest.group), // Avoid granting loot after a generated chest is removed.
      onSuccess: award => open(chest, award), // Reuse existing reward authority and pass through the earned clean-streak bonus.
    });
    if (!started && !window.ChestLockpicking?.isActive?.()) deps?.showToast?.('Lockpicking unavailable.', false);
    return !!started;
  }

  const random = () => window.GameRandom?.random?.() ?? Math.random(); // One equipment category roll per chest.
  function isTrinket(key) { return String(key || '').startsWith('trinket_'); }

  function selectChestTrinket(chest) {
    const loot = window.LootRolling;
    const definitions = window.TrinketSystem?.DEFINITIONS || {};
    const world = loot?.lootShopWorldState?.();
    const entries = loot?.getLootPools?.()?.[chest.poolId]?.entries || [];
    let choices = entries.filter(entry => isTrinket(entry.itemKey)
      && definitions[entry.itemKey.slice(8)] && Number(entry.chance) > 0
      && (!world || window.ConditionRegistry?.entryEligible?.(entry, world) !== false))
      .map(entry => ({key:entry.itemKey, weight:Number(entry.chance)})); // Existing authored chances become relative weights, not independent drops.
    if (!choices.length) {
      choices = Object.values(definitions).filter(item => item.source === 'harlyaoRuin'
        && (!chest.secret || item.attunementCost <= 2)).map(item => ({key:'trinket_'+item.id, weight:1}));
    }
    if(!choices.length)choices=Object.values(definitions).filter(item=>item.source==='harlyaoRuin').map(item=>({key:'trinket_'+item.id,weight:1}));
    if (!choices.length) return null;
    const selected = window.TrinketSystem?.pickWeighted?.(choices, entry => entry.key.slice(8), entry => entry.weight, random);
    if (selected) return selected.key;
    let pick = random() * choices.reduce((sum, entry) => sum + entry.weight, 0);
    for (const entry of choices) {
      pick -= entry.weight;
      if (pick < 0) return entry.key;
    }
    return choices[choices.length-1].key;
  }

  function grantChestEquipment(chest, gained) {
    // Strip legacy/locally authored independent trinkets even if a loot provider ignores excludeTrinkets.
    for (const key of Object.keys(gained)) if (isTrinket(key)) delete gained[key];
    const weaponChosen = random() < .5; // Category is the first draw, independent of trinket weights.
    const trinketKey = selectChestTrinket(chest);
    if (weaponChosen || !trinketKey) {
      const relics = window.HarlyaoRelics;
      const source = chest.boss ? 'final' : 'ruinChest';
      const tier = chest.formulaTier || window.DevRandomRuin?.getRuntimeContext?.()?.tier || chest.tier;
      const relic = relics?.makeRelic?.(undefined, 'Harlyao', source, tier);
      if (relic && relics.grantBoundRelic?.(relic)) {
        chest.equipmentReward = 'weapon'; // Mobile/debug snapshot records the mutually exclusive outcome.
        return ['🗡️ Bound enchanted weapon'];
      }
      // If a weapon could not be constructed or saved, still attempt the equipment reward.
    }
    const key = trinketKey;
    if (!key) { chest.equipmentReward = 'unavailable'; return []; }
    gained[key] = 1;
    chest.equipmentReward = 'trinket';
    return [];
  }

  function open(chest, lockAward = null) {
    if (!chest || chest.opened) return false;
    if(chest.ruinSeed!=null&&window.RuinSites?.isInSite?.()
      &&window.RuinSites?.markActiveRuinChestOpened?.(chest.id,Number(chest.ruinSeed))===false){
      deps?.showToast?.('Cannot save this dungeon chest. Check save storage before opening.',false);
      return false; // Prevent generating untracked repeatable loot when the canonical world save is unavailable.
    }
    chest.opened = true;
    window.GameFeel?.treasureFanfare?.(chest.tier, !!chest.boss); // Chests were silent; the lid swing now lands on a treasure motif.
    if (chest.glow?.material) chest.glow.material.opacity = 1.25; // Light bursts out of the opening lid, then fades through the existing per-frame decay.
    window.HobunjiActivityEvents?.emit('chest_opened', { buried: false, boss: !!chest.boss });
    const gained = chest.culture==='hachutu' ? (window.ArtifactCollection?.rollArtifacts?.(chest.tier,'hachutu') || {hachutuMoneyBones:1}) : (window.LootRolling?.rollLootPool?.(chest.poolId, { boss: chest.boss, theme: chest.theme, excludeTrinkets:true }) || {});
    const extraCount = Math.min(4, Math.max(0, Math.floor(Number(lockAward?.bonusDrops) || 0))); // At most four individually rolled bonus drops, never four complete boss rewards.
    const earned = {}; // Separate quantities let the grant authority mark only the bonus acquisition popups.
    for (let bonusIndex = 0; bonusIndex < extraCount; bonusIndex++) {
      const bonusPool = chest.culture === 'hachutu'
        ? (window.ArtifactCollection?.rollArtifacts?.(chest.tier, 'hachutu', true) || {})
        : (window.LootRolling?.rollLootPool?.(chest.poolId, { boss:chest.boss, theme:chest.theme, excludeTrinkets:true, bonusReward:true }) || {});
      const options = Object.entries(bonusPool).filter(([key, count]) => !isTrinket(key) && Number(count) > 0); // Select one actual item per bonus roll, not a whole additional chest.
      const pick = Math.max(0, Math.min(1 - Number.EPSILON, Number(window.GameRandom?.random?.() ?? Math.random()) || 0)); // Bounded index even at an inclusive RNG endpoint.
      const choice = options[Math.floor(pick * options.length)];
      const key = choice?.[0] || (chest.culture === 'hachutu' ? 'hachutuMoneyBones' : 'harlyaoCopperCoin');
      const quantity = choice ? Math.max(1, Math.floor(Number(choice[1]) || 1)) : 1;
      earned[key] = (Number(earned[key]) || 0) + quantity;
    }
    // Upgrade ore: rolled exactly once per chest, outside the lockpick bonus loop,
    // so bonus drops can never repeat a guaranteed high-tier batch.
    const upgradeOre = rollUpgradeOre(chest);
    for (const [key, quantity] of Object.entries(upgradeOre)) gained[key] = (Number(gained[key]) || 0) + quantity;
    chest.upgradeOre = upgradeOre;
    // Old/local pool overrides and config load failures still award a guaranteed artifact batch.
    if (!Object.keys(gained).some(key => window.ArtifactCollection?.ARTIFACTS?.[key] && gained[key] > 0)) {
      Object.assign(gained, window.ArtifactCollection?.rollArtifacts?.(chest.tier,chest.culture) || (chest.culture==='hachutu'?{hachutuMoneyBones:1}:{harlyaoCopperCoin:1}));
    }
    const relicParts = chest.culture === 'hachutu'
      ? (chest.boss ? window.HachutuRelics?.grantBossWeapon?.() || [] : [])
      : grantChestEquipment(chest, gained);
    const trinketParts = window.TrinketSystem?.claimLoot?.(gained, chest.culture==='hachutu'?'hachutuRuin':'harlyaoRuin') || []; // Claim at most one equipment trinket into Pack.
    for (const [key, quantity] of Object.entries(earned)) gained[key] = (Number(gained[key]) || 0) + quantity;
    const parts = [...(deps?.grantLoot?.(gained, earned) || []), ...trinketParts, ...relicParts];
    chest.bonusLoot = earned; // Mobile chest snapshot distinguishes earned from ordinary rolls.
    chest.loot = gained;
    const title = `${chest.tierName} Dungeon Chest`;
    deps?.showToast?.(parts.length ? `${title}: ${parts.join(', ')}` : `${title}: artifact recovered.`, true);
    window.__farmLog?.(`[random-ruin] opened ${chest.id} tier ${chest.tier}, bonus drops ${extraCount}: ${JSON.stringify(gained)}`, 'world');
    return true;
  }

  function inScene(object) {
    for (let node = object; node; node = node.parent) if (node.isScene) return true;
    return false;
  }

  let lastFrame = performance.now();
  DS.addBeforeRenderClient(() => {
    const now = performance.now(), dt = Math.min(.05, (now - lastFrame) / 1000);
    lastFrame = now;
    const pulse = .5 + .5 * Math.sin(now * .003);
    for (const chest of chests) {
      if (!inScene(chest.group)) { chests.delete(chest); continue; }
      if (chest.opened && chest.lidAngle > LID_OPEN_ANGLE) {
        chest.lidAngle = Math.max(LID_OPEN_ANGLE, chest.lidAngle - LID_SPEED * dt);
        chest.hinge.rotation.x = chest.lidAngle;
      }
      chest.glow.material.opacity = chest.opened ? Math.max(0, chest.glow.material.opacity - dt)
        : chest.secret&&!chest.secretRevealed?.035+.045*pulse:.35+.3*pulse; // Stone corners keep a subdued clue, not a bright loot beacon.
    }
  });

  window.DevRandomRuinDungeonChests = Object.freeze({
    TIERS,
    create,
    open,
    // Controls for chests still unopened; the owning puzzle module merges
    // these into its own interaction list.
    ORE_REWARDS,
    rollUpgradeOre,
    controlsFor:list => (list || []).filter(chest => chest && !chest.opened).map(chest => chest.control),
    snapshot:() => [...chests].map(chest => ({ id:chest.id, tier:chest.tier, culture:chest.culture, theme:chest.theme, poolId:chest.poolId, opened:chest.opened, rewardRole:chest.rewardRole, upgradeOre:chest.upgradeOre||null, secret:chest.secret, equipmentReward:chest.equipmentReward || null, formulaTier:chest.formulaTier || null, loot:chest.loot, bonusLoot:chest.bonusLoot, x:+chest.group.position.x.toFixed(3), y:+chest.group.position.y.toFixed(3), z:+chest.group.position.z.toFixed(3) })),
  });
})();
