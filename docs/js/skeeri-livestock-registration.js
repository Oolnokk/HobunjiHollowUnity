// Domestic Skeeri share Pingdort's farm/Nursery/Stable pipeline; ruin enemies stay separate.
(() => {
  'use strict';
  if (window.SkeeriLivestockRegistration) return;
  const KIND = 'skeeri'; // Shared species key for livestock, breeding and Stable records.
  const BABY_ITEM = 'fertileSkeeriEgg'; // Legacy saved inventory/genotype key; displayed and treated as a live Skeeri Baby.
  const FARM_EGG = 'skeeriEgg'; // Legacy item only, retained so old bags do not lose inventory.
  const SPRITES = Object.freeze({
    flying: 'assets/creaturesprites/skeeri_planebent_flying.png',
    perched: 'assets/creaturesprites/skeeri_planebent_perched.png',
    wings: 'assets/creaturesprites/skeeri_wings.png',
  }); // Reuses the existing authored planebent Skeeri artwork.
  const PLANEBENT_COLORS = Object.freeze([
    ['rust', '#854e48'], ['ochre', '#967d55'],
    ['seaglass', '#497a75'], ['blue', '#5f788d'],
    ['indigo', '#56506b'], ['violet', '#6b536d'],
  ]); // Breedable coats drawn from the established three ruin tradition palettes.
  const memory = new Map(); // One clutch count per world, ruin seed and room within this session.
  const debug = {registered:false, babiesCollected:0, clutchesExhausted:0, lastNest:null, lastError:null}; // Mobile-readable diagnostics.
  let deps = null; // WildlifeSpawn's existing inventory, save, and HUD dependency seam.
  const validHex = value => /^#[0-9a-f]{6}$/i.test(String(value || ''));
  const validTheme = value => ['hronal', 'tothal', 'kanthic', 'natural'].includes(value); // 'natural' = non-planebent mine Skeeri (no glowing eyes).

  function configureLivestock() {
    const game = window.SCRATCHBONES_CONFIG?.game;
    if (!game) return false;
    const livestock = game.livestock || (game.livestock = {});
    (livestock.itemKinds || (livestock.itemKinds = {}))[BABY_ITEM] = KIND; // Item-to-animal mapping read by FarmAnimals.
    (livestock.animalWidths || (livestock.animalWidths = {}))[KIND] = .65; // Native small Skeeri width in barn pens.
    (livestock.diet || (livestock.diet = {}))[KIND] = 'predator'; // Same feed restrictions as Pingdort.
    if(livestock.resources) delete livestock.resources[KIND]; // Live-bearing Skeeri never produce farm eggs.
    const genetics = game.creatureGenetics || (game.creatureGenetics = {});
    const palettes = genetics.palettes || (genetics.palettes = {});
    if (Array.isArray(palettes.default) && palettes.default.length) palettes[KIND] = palettes.default; // Reuse canonical mammalian colors; partial editor/test config must not install an undefined palette.
    palettes['skeeri-planebent'] ||= PLANEBENT_COLORS.map(([id,hex]) => ({id,name:id,hex,weight:1})); // Preserve legacy planar breeding colors.
    return true;
  }

  function register(injected = {}) {
    const db = injected.CREATURE_DB;
    if (!db) return false;
    const baseline = db['gar-wolf'] || db.grehlr || {};
    const previous = db[KIND] || {};
    db[KIND] = {...baseline,...previous,label:'Skeeri',hostile:false,diet:'carnivore',
      knockbackResistance:0, // Small companion species retains ordinary knockback.
      defaultSizeClass:'small',modelWidth:.65,spriteAspect:1000/1617,isFlyingSpecies:true,
      attackDamage:5,attackTag:'sharp',attackCooldownS:2.5,attacks:[],
      lootPool:'creature_skeeri-small',
      sprites:{idle:SPRITES.perched,run:[SPRITES.flying,SPRITES.flying]}}; // Separate from hostile skeeri-small/medium/large.
    const render = window.CreatureGeneticsRender?.SPECIES;
    if (render) render[KIND] = {...(render[KIND] || {}),prefix:'skeeri',
      base:{idle:SPRITES.perched,run1:SPRITES.flying,run2:SPRITES.flying},patterns:[],
      baseRecolorKeyHex:'#9dc09c',baseRecolorHueTolerance:24,
      baseRecolorMinSaturationRatio:.4,baseShadeReferenceHex:'#9dc09c', // Farm/Nursery tint the green coat, not eye markers.
      signatureExtra:genotype => genotype?.skeeriTradition === 'natural' ? 'eyes:natural' : 'eyes:' + eyeHexForGenotype(genotype), // Natural eyes are undyed. // Cache key for finishComposite's eye layer + dye.
      finishComposite:(canvas,genotype) => {
        // Every native card (farm pen, Nursery, perched companion, shoulder pet,
        // portraits) gets the same dyed, glowing eye as the live flying rig.
        if (!window.SkeeriRuins?.paintEyeGlow) throw new Error('SkeeriRuins eye glow unavailable');
        window.SkeeriRuins.paintEyeGlow(canvas, eyeHexForGenotype(genotype), {natural: genotype?.skeeriTradition === 'natural'}); // Bodies are eyeless; this draws the authored eye layer.
        return canvas;
      }};
    const items = injected.ITEM_DEFS;
    if (items) {
      items[BABY_ITEM] = {...(items[BABY_ITEM] || {}),label:'Skeeri Baby',
        icon:'🐾',cat:'livestock',sellPrice:42,tags:['Livestock','Baby','Skeeri'],
        desc:'A live Skeeri baby. Raise it on the farm or in your personal Stable.'};
      items[FARM_EGG] = {...(items[FARM_EGG] || {}),label:'Legacy Skeeri Egg',
        icon:'🥚',cat:'ingredient',sellPrice:8,tags:['Egg','Legacy'],
        desc:'An obsolete inventory item retained for older saves. Skeeri no longer produce eggs.'};
    }
    if (Array.isArray(injected.inventoryItems)) for (const key of [BABY_ITEM,FARM_EGG])
      if (!injected.inventoryItems.some(item => item?.key === key))
        injected.inventoryItems.push({key,icon:key===BABY_ITEM?'🐾':'🥚',
          label:key===BABY_ITEM?'SKEERI BABY':'LEGACY SKEERI EGG',max:99});
    debug.registered = true;
    registerShoulderRest();
    return configureLivestock();
  }

  // Same authored shoulder curl as Pingdort, from Skeeri's own flying rig (js/flying-shoulder-rest.js).
  function registerShoulderRest() {
    return window.FlyingShoulderRest?.register?.(KIND,{loadPerchSpline:() => window.SkeeriRuins.loadPerchSpline()}) || false;
  }
  function shoulderHeadRig(authored) {
    return window.FlyingShoulderRest?.headRig?.(authored) || authored;
  }
  function attachShoulderRest(actor,avatar,headRig) {
    registerShoulderRest();
    return window.FlyingShoulderRest?.attach?.(actor,avatar,headRig,KIND) || Promise.resolve(false);
  }

  function init(injected = {}) {
    if (injected.inventory) deps = {...deps,...injected}; // Keep the live Pack and callbacks supplied by both canonical runtime initialization seams.
    debug.inventoryReady = !!deps?.inventory;
    return configureLivestock();
  }
  function nestKey(seed,roomId) {
    const world = String(window.__hobunjiPlayerProfile?.worldId || 'world');
    return 'skeeri:ruin-eggs:' + world + ':' + String(seed) + ':' + String(roomId);
  }
  function remainingBabies({seed,roomId,count} = {}) {
    const total = Math.max(0,Math.min(3,Math.floor(Number(count) || 0)));
    if (!roomId || !total) return 0;
    const key = nestKey(seed,roomId);
    let saved = window.LivestockItemGenotypePersistence?.ruinBroodRemaining?.(key) ?? (memory.has(key) ? memory.get(key) : null);
    if (saved === null) {
      try {
        const raw = localStorage.getItem(key);
        if (raw?.startsWith('n:')) saved = Number(raw.slice(2));
      } catch (error) { debug.lastError = String(error); }
    }
    return saved === null || !Number.isFinite(saved)
      ? total : Math.max(0,Math.min(total,Math.floor(saved)));
  }
  function paletteForGenotype(genotype,identity = 'stable') {
    const theme = validTheme(genotype?.skeeriTradition) ? genotype.skeeriTradition : 'hronal';
    const palette = window.SkeeriRuins?.paletteFor?.(theme,identity) || {};
    return {...palette,
      body: validHex(genotype?.base?.color) ? genotype.base.color : (palette.body || '#854e48'),
      pattern: validHex(genotype?.secondary?.color) ? genotype.secondary.color : (validHex(genotype?.skeeriPattern) ? genotype.skeeriPattern : (palette.pattern || '#967d55')),
      eyes: validHex(genotype?.skeeriEyes) ? genotype.skeeriEyes
        : (window.SkeeriRuins?.paletteFor?.(theme,'stable')?.eyes || palette.eyes || '#ff8027'), // Same fallback eye on native cards and live rigs, whatever identity the caller passes.
    }; // Existing flying rig supports separately tinted fur, markings and glowing eyes.
  }
  function eyeHexForGenotype(genotype) {
    // Identity-independent so a bird's native card and its live flying rig always agree.
    return paletteForGenotype(genotype,'stable').eyes;
  }
  function inheritAppearance(child,parentA,parentB) {
    if (!child || typeof child !== 'object') return child;
    const sources = [parentA,parentB].filter(parent=>parent && typeof parent === 'object');
    if (!sources.length) return child;
    const donor = sources[Math.floor(Math.random()*sources.length)]; // Choose a parent once, including untyped legacy parents.
    child.skeeriTradition = validTheme(donor.skeeriTradition) ? donor.skeeriTradition : 'hronal'; // Same fallback as paletteForGenotype and native cards.
    if (child.secondary?.color) child.skeeriPattern = child.secondary.color; // Compatibility mirror for external callers.
    if (child.skeeriTradition !== 'natural' && validHex(donor.skeeriEyes)) child.skeeriEyes = donor.skeeriEyes; // Natural eyes ignore any legacy dye.
    return child;
  }
  // One genotype conversion for sleeping previews and the eventual collected baby.
  function genotypeForNestBaby({seed,theme,palette:broodPalette} = {}) {
    const genotype = window.CreatureGenetics?.makeDefaultGenotype?.(KIND);
    if (!genotype?.base) return null;
    const palette = (['body','pattern','eyes'].every(key=>validHex(broodPalette?.[key]))?broodPalette:null)
      || window.SkeeriRuins?.dungeonPalette?.(theme,seed)
      || window.SkeeriRuins?.paletteFor?.(theme,String(Number(seed)>>>0)+':dungeon-skeeri') || {}; // Match every wild size and the displayed hatchlings.
    if (validHex(palette.body)) genotype.base.color = palette.body;
    genotype.sizeClass = 'small'; // Found babies are small; breeding can produce companion-sized variants.
    genotype.skeeriTradition = validTheme(theme) ? theme : 'hronal';
    if (validHex(palette.pattern)) { genotype.secondary = { color: palette.pattern, copies: 2, inheritance: 'dominant' }; genotype.skeeriPattern = palette.pattern; }
    if (validHex(palette.eyes)) genotype.skeeriEyes = palette.eyes;
    return genotype;
  }
  function collectNestBaby({seed,roomId,count,theme,palette:broodPalette,expectedRemaining,areaId} = {}) {
    const remaining = remainingBabies({seed,roomId,count});
    if(expectedRemaining!=null&&expectedRemaining!==remaining)return {ok:false,remaining,message:'This brood has changed; revisit the nest.'};
    if (!remaining) return {ok:false,remaining:0,message:'No Skeeri babies remain in this nest.'};
    if (!deps?.inventory) {
      debug.lastError = 'Live Pack was not injected by either nest or wildlife initialization.';
      return {ok:false,remaining,message:'Inventory unavailable.'};
    }
    const bag = deps.inventory;
    const capacity = Math.max(1,Number(window.InventoryStacks?.MAX_TOTAL) || 99);
    if ((Number(bag[BABY_ITEM]) || 0) >= capacity)
      return {ok:false,remaining,message:'No room for a Skeeri Baby.'};
    const genotype = genotypeForNestBaby({seed,theme,palette:broodPalette});
    if (!genotype) return {ok:false,remaining,message:'Skeeri genetics are not ready.'};
    const next = remaining - 1;
    const key = nestKey(seed,roomId); // Keep the existing per-world seed/room identity for old collected nests.
    const area=areaId||'map_i_dev_random_ruin';
    if(window.LivestockItemGenotypePersistence?.acquireNestItem?.(BABY_ITEM,genotype,bag,{
      areaId:area,liveBirth:true,remaining:next,
      ruinBroodKey:area==='map_i_dev_random_ruin'?key:null, // Town Mine floors regenerate per visit: bag + genes only, no saved world brood.
    })!==true){
      debug.lastError='Could not commit Skeeri Baby pickup.';
      return {ok:false,remaining,message:'Could not save this baby. It remains in the nest.'};
    }
    memory.set(key,next); // The durable world record is authoritative; no separate clutch/inventory writes.
    debug.lastError = null;
    debug.babiesCollected++;
    if (!next) debug.clutchesExhausted++;
    debug.lastNest = {world:window.__hobunjiPlayerProfile?.worldId || null,seed,roomId,remaining:next};
    return {ok:true,remaining:next,message:'🐾 Took a Skeeri Baby.'};
  }

  configureLivestock(); // Must run before game.js snapshots itemKinds, just like PingdortRegistration.
  registerShoulderRest(); // At load (js/flying-shoulder-rest.js precedes this file), so saved shoulder pets get the curl before wildlife init.
  window.SkeeriLivestockRegistration = Object.freeze({
    KIND,BABY_ITEM,FERTILE_EGG:BABY_ITEM,FARM_EGG,SPRITES,configureLivestock,register,init,
    remainingBabies,collectNestBaby,genotypeForNestBaby,paletteForGenotype,eyeHexForGenotype,inheritAppearance,shoulderHeadRig,attachShoulderRest,
    debugSnapshot:()=>({...debug,activeNests:memory.size}),
  });
})();
