(() => {
  'use strict';

  // Trait alchemy owns authored reactions, exact mixed-source enumeration,
  // recipe discovery, stored potency, active buffs, and contextual scoring.
  let deps = null; // Used by inventory/UI/save side effects after init().
  const TRAIT_CATEGORIES = Object.freeze(['humour', 'drive', 'magnetism']); // Used by the one legal-source enumerator.
  const HUMOURS = Object.freeze(['breath', 'bones', 'flesh', 'blood', 'bile', 'senses']); // Used to validate authored data.
  const DRIVES = Object.freeze(['restore', 'afflict', 'greaten', 'lighten']); // Used to validate authored data.
  const MAGNETISMS = Object.freeze(['water', 'fire', 'earth', 'wind']); // Used to validate authored data.
  const ELEMENT_DURATION_S = Object.freeze({ water: 90, earth: 90, wind: 52, fire: 15 }); // Shared timed-effect tuning.
  const RAW_POTENCY_FACTOR = 0.25; // Used by raw reagent consumption without skill scaling.
  const POTENCY_TIER_MULTIPLIERS = Object.freeze([1, 1.15, 1.3, 1.45, 1.6]); // Stored brewed potency tiers.
  const TARGET_CHANCE_MIN = 0.5; // Intentional-brew chance at Alchemy 0.
  const TARGET_CHANCE_MAX = 0.93; // Intentional-brew chance at Alchemy 20.
  const MAX_REAGENTS = 3; // Existing Alchemy Table capacity.
  const DEFAULT_SPLASH_RADIUS_TILES = 1.35; // Flask fallback radius.
  const FAMILY_ORDER = Object.freeze(['damage', 'control', 'offensiveDebuff', 'defensiveDebuff']); // Four Cures-button families.
  const STRENGTH_FOOTING_DAMAGE_RATIO = 1.5; // Used to make Strength's damage magnitude grant 1.5x as much Footing damage (+75% at base potency).
  const STRENGTH_WORK_SPEED_RATIO = 1.5; // Used to make Strength's damage magnitude grant 1.5x as much chop/dig/mine speed (+75% at base potency).
  const traitKey = traits => `${traits.humour}.${traits.drive}.${traits.magnetism}`; // Canonical reaction lookup.
  const recipe = (id, humour, drive, magnetism, data) => Object.freeze({ // Central recipe metadata constructor.
    id, traits: Object.freeze({ humour, drive, magnetism }),
    traitKey: `${humour}.${drive}.${magnetism}`,
    basePotency: 1, brewWeight: 1, elementalTuning: magnetism, baseBatch: 1, ...data,
  });

  const RECIPE_DEFS = Object.freeze({
    healingPotion: recipe('healingPotion', 'flesh', 'restore', 'water', { baseBatch: 2, label: 'Healing Potion', icon: '🧪', useMode: 'drink', application: 'restoreHealth', amount: 32, desc: 'Instantly restores Health.' }),
    greaterHealingPotion: recipe('greaterHealingPotion', 'flesh', 'restore', 'fire', { baseBatch: 2, label: 'Greater Healing Potion', icon: '🧪', useMode: 'drink', application: 'restoreHealth', amount: 68, desc: 'Instantly restores substantially more Health.' }),
    staminaPotion: recipe('staminaPotion', 'breath', 'restore', 'water', { baseBatch: 2, label: 'Stamina Potion', icon: '⚗️', useMode: 'drink', application: 'restoreStamina', amount: 34, exhaustionAmount: 28, desc: 'Restores Stamina and black-Stamina debt.' }),
    greaterStaminaPotion: recipe('greaterStaminaPotion', 'breath', 'restore', 'fire', { baseBatch: 2, label: 'Greater Stamina Potion', icon: '⚗️', useMode: 'drink', application: 'restoreStamina', amount: 72, exhaustionAmount: 62, desc: 'Restores substantially more Stamina and Exhaustion.' }),
    potionOfBalance: recipe('potionOfBalance', 'bones', 'restore', 'water', { baseBatch: 2, label: 'Potion of Balance', icon: '⚖️', useMode: 'drink', application: 'restoreFooting', amount: 45, desc: 'Restores Footing.' }),
    controlRemedy: recipe('controlRemedy', 'bones', 'restore', 'earth', { baseBatch: 2, label: 'Control Remedy', icon: '🪨', useMode: 'drink', application: 'cleanseFamily', family: 'control', amount: 42, desc: 'Removes Control-family afflictions.' }),
    woundRemedy: recipe('woundRemedy', 'blood', 'restore', 'water', { baseBatch: 2, label: 'Wound Remedy', icon: '🩹', useMode: 'drink', application: 'cleanseFamily', family: 'damage', amount: 48, desc: 'Removes Damage-family afflictions.' }),
    mendingDraught: recipe('mendingDraught', 'flesh', 'restore', 'earth', { baseBatch: 2, label: 'Mending Draught', icon: '🫗', useMode: 'drink', application: 'cleanseFamily', family: 'offensiveDebuff', amount: 42, desc: 'Removes Offensive-Debuff-family afflictions.' }),
    potionOfClarity: recipe('potionOfClarity', 'senses', 'restore', 'water', { baseBatch: 2, label: 'Potion of Clarity', icon: '👁️', useMode: 'drink', application: 'cleanseFamily', family: 'defensiveDebuff', amount: 42, desc: 'Removes Defensive-Debuff-family afflictions.' }),
    antidote: recipe('antidote', 'bile', 'restore', 'water', { baseBatch: 2, label: 'Antidote', icon: '🌿', useMode: 'drink', application: 'cleanseTag', tag: 'toxin', amount: 50, desc: 'Removes toxin-tagged afflictions across families.' }),
    soberingDraught: recipe('soberingDraught', 'bile', 'restore', 'fire', { baseBatch: 2, label: 'Sobering Draught', icon: '☕', useMode: 'drink', application: 'cleanseTag', tag: 'alcohol', amount: 65, desc: 'Rapidly reduces drunkenness.' }),

    // Persistent spouse gifts: the alchemy reaction defines the resulting kiss blessing,
    // while RomanceSystem owns which perfume the spouse currently wears.
    perfumeOfBlossoms: recipe('perfumeOfBlossoms', 'senses', 'greaten', 'water', { label: 'Blossom Perfume', icon: '🌸', useMode: 'gift', application: 'spousePerfume', kissStat: 'healthRegen', kissEffectLabel: 'Health recovery', kissBonus: 0.10, desc: 'Gift to your spouse. Their kisses grant increased Health recovery until you give them another perfume.' }),
    perfumeOfStone: recipe('perfumeOfStone', 'senses', 'greaten', 'earth', { label: 'Stoneflower Perfume', icon: '🪻', useMode: 'gift', application: 'spousePerfume', kissStat: 'maxFooting', kissEffectLabel: 'Maximum Footing', kissBonus: 0.10, desc: 'Gift to your spouse. Their kisses grant increased maximum Footing until you give them another perfume.' }),
    perfumeOfEmbers: recipe('perfumeOfEmbers', 'senses', 'greaten', 'fire', { label: 'Ember Perfume', icon: '🌺', useMode: 'gift', application: 'spousePerfume', kissStat: 'maxStamina', kissEffectLabel: 'Maximum Stamina', kissBonus: 0.10, desc: 'Gift to your spouse. Their kisses grant increased maximum Stamina until you give them another perfume.' }),
    perfumeOfZephyrs: recipe('perfumeOfZephyrs', 'senses', 'lighten', 'wind', { label: 'Zephyr Perfume', icon: '🌼', useMode: 'gift', application: 'spousePerfume', kissStat: 'footingRegen', kissEffectLabel: 'Footing recovery', kissBonus: 0.10, desc: 'Gift to your spouse. Their kisses grant increased Footing recovery until you give them another perfume.' }),

    perfumeOfVigor: recipe('perfumeOfVigor', 'senses', 'restore', 'earth', { label: 'Heartwood Perfume', icon: '💞', useMode: 'gift', application: 'spousePerfume', kissStat: 'staminaRegen', kissEffectLabel: 'Stamina recovery', kissBonus: 0.10, desc: 'Gift to your spouse. Kisses increase stamina recovery until a different perfume is gifted.' }),
    perfumeOfMight: recipe('perfumeOfMight', 'blood', 'greaten', 'wind', { label: 'Valor Perfume', icon: '💪', useMode: 'gift', application: 'spousePerfume', kissStat: 'outgoingDamage', kissEffectLabel: 'Outgoing damage', kissBonus: 0.10, desc: 'Gift to your spouse. Kisses increase outgoing damage until a different perfume is gifted.' }),
    perfumeOfImpact: recipe('perfumeOfImpact', 'bones', 'greaten', 'wind', { label: 'Thunder Perfume', icon: '💥', useMode: 'gift', application: 'spousePerfume', kissStat: 'footingDamage', kissEffectLabel: 'Footing damage', kissBonus: 0.10, desc: 'Gift to your spouse. Kisses increase footing damage until a different perfume is gifted.' }),
    perfumeOfQuickness: recipe('perfumeOfQuickness', 'senses', 'lighten', 'water', { label: 'Spark Perfume', icon: '⚡', useMode: 'gift', application: 'spousePerfume', kissStat: 'attackSpeed', kissEffectLabel: 'Attack speed', kissBonus: 0.10, desc: 'Gift to your spouse. Kisses increase attack speed until a different perfume is gifted.' }),
    perfumeOfFleetness: recipe('perfumeOfFleetness', 'bones', 'lighten', 'earth', { label: 'Fleetfoot Perfume', icon: '🏃', useMode: 'gift', application: 'spousePerfume', kissStat: 'movementSpeed', kissEffectLabel: 'Movement speed', kissBonus: 0.10, desc: 'Gift to your spouse. Kisses increase movement speed until a different perfume is gifted.' }),
    perfumeOfEfficiency: recipe('perfumeOfEfficiency', 'breath', 'lighten', 'earth', { label: 'Feather Perfume', icon: '🪶', useMode: 'gift', application: 'spousePerfume', kissStat: 'staminaSpend', kissEffectLabel: 'Stamina costs', kissBonus: 0.10, kissReduces: true, desc: 'Gift to your spouse. Kisses reduce stamina costs until a different perfume is gifted.' }),
    perfumeOfThickblood: recipe('perfumeOfThickblood', 'blood', 'restore', 'earth', { label: 'Thickblood Perfume', icon: '🩸', useMode: 'gift', application: 'spousePerfume', kissStat: 'incomingDamageAffliction', kissEffectLabel: 'Harmful Damage-affliction buildup', kissBonus: 0.10, kissReduces: true, desc: 'Gift to your spouse. Kisses reduce harmful damage-affliction buildup until a different perfume is gifted.' }),
    perfumeOfDevotion: recipe('perfumeOfDevotion', 'blood', 'lighten', 'wind', { label: 'Devotion Perfume', icon: '💝', useMode: 'gift', application: 'spousePerfume', kissStat: 'positiveFavor', kissEffectLabel: 'Positive Favor gains', kissBonus: 0.10, desc: 'Gift to your spouse. Kisses increase positive favor gains until a different perfume is gifted.' }),
    perfumeOfInsight: recipe('perfumeOfInsight', 'senses', 'lighten', 'earth', { label: 'Insight Perfume', icon: '👁️', useMode: 'gift', application: 'spousePerfume', kissStat: 'perception', kissEffectLabel: 'Perception', kissBonus: 0.10, desc: 'Gift to your spouse. Kisses increase perception until a different perfume is gifted.' }),

    potionOfFertility: recipe('potionOfFertility', 'blood', 'lighten', 'water', { brewWeight: 0.1, label: 'Potion of Fertility', icon: '🥚', useMode: 'livestock', application: 'reduceBreedingDays', daysReduced: 1, desc: 'Reduces an active breeding pair’s remaining time by one in-game day. Administer to either parent or through the Farm tab.' }),
    breedingGigantism: recipe('breedingGigantism', 'bones', 'greaten', 'water', { brewWeight: 0.1, label: 'Breeding Potion of Gigantism', icon: '🐘', useMode: 'livestock', application: 'nextOffspringSize', sizeShift: 1, desc: "Raises the affected animal's next offspring by one Size class." }),
    potionOfPoise: recipe('potionOfPoise', 'bones', 'greaten', 'earth', { label: 'Potion of Poise', icon: '🗿', useMode: 'drink', application: 'buff', stat: 'maxFooting', magnitude: 0.35, durationS: 90, desc: 'Temporarily increases maximum Footing.' }),
    potionOfImpact: recipe('potionOfImpact', 'bones', 'greaten', 'fire', { label: 'Potion of Impact', icon: '💥', useMode: 'drink', application: 'buff', stat: 'footingDamage', magnitude: 1.5, durationS: 15, desc: 'Enormously increases knockback and Footing damage briefly.' }),
    potionOfRegeneration: recipe('potionOfRegeneration', 'flesh', 'greaten', 'water', { label: 'Potion of Regeneration', icon: '💚', useMode: 'drink', application: 'buff', stat: 'healthRegen', magnitude: 1, durationS: 90, desc: 'Increases existing Health regeneration.' }),
    potionOfStrength: recipe('potionOfStrength', 'flesh', 'greaten', 'earth', { label: 'Potion of Strength', icon: '💪', useMode: 'drink', application: 'buff', stat: 'outgoingDamage', magnitude: 0.5, durationS: 90, desc: 'Increases outgoing damage, Footing damage, and chopping, digging, and mining speed.' }),
    potionOfFury: recipe('potionOfFury', 'flesh', 'greaten', 'fire', { label: 'Potion of Fury', icon: '🔥', useMode: 'drink', application: 'buff', stat: 'outgoingDamage', magnitude: 1, durationS: 15, desc: 'Greatly increases outgoing damage very briefly.' }),
    potionOfQuickness: recipe('potionOfQuickness', 'flesh', 'greaten', 'wind', { label: 'Potion of Quickness', icon: '⚡', useMode: 'drink', application: 'buff', stat: 'attackSpeed', magnitude: 0.42, durationS: 52, desc: 'Increases attack and action speed.' }),
    potionOfEndurance: recipe('potionOfEndurance', 'breath', 'greaten', 'water', { label: 'Potion of Endurance', icon: '🫁', useMode: 'drink', application: 'buff', stat: 'maxStamina', secondaryStat: 'staminaRegen', magnitude: 0.35, durationS: 90, desc: 'Increases Stamina capacity and regeneration.' }),
    potionOfVigor: recipe('potionOfVigor', 'breath', 'greaten', 'fire', { label: 'Potion of Vigor', icon: '⚡', useMode: 'drink', application: 'buff', stat: 'staminaRegen', magnitude: 2.4, durationS: 15, desc: 'Provides extremely strong Stamina recovery briefly.' }),
    thickbloodPotion: recipe('thickbloodPotion', 'blood', 'greaten', 'earth', { label: 'Thickblood Potion', icon: '🩸', useMode: 'drink', application: 'buff', stat: 'incomingDamageAffliction', magnitude: 0.55, durationS: 90, desc: 'Reduces incoming Damage-family affliction buildup.' }),
    lovePotion: recipe('lovePotion', 'blood', 'greaten', 'fire', { label: 'Love Potion', icon: '💗', useMode: 'drink', application: 'buff', stat: 'positiveFavor', magnitude: 1, durationS: 15, desc: 'Temporarily doubles positive NPC favor gains.' }),
    potionOfPerception: recipe('potionOfPerception', 'senses', 'greaten', 'wind', { label: 'Potion of Perception', icon: '👁️', useMode: 'drink', application: 'buff', stat: 'perception', magnitude: 0.6, durationS: 52, desc: 'Boosts existing Perception-weighted mechanics.' }),

    breedingPygmation: recipe('breedingPygmation', 'bones', 'lighten', 'water', { brewWeight: 0.1, label: 'Breeding Potion of Pygmation', icon: '🐁', useMode: 'livestock', application: 'nextOffspringSize', sizeShift: -1, desc: "Lowers the affected animal's next offspring by one Size class." }),
    potionOfSpeed: recipe('potionOfSpeed', 'bones', 'lighten', 'wind', { label: 'Potion of Speed', icon: '🏃', useMode: 'drink', application: 'buff', stat: 'movementSpeed', magnitude: 0.45, durationS: 52, desc: 'Increases movement speed.' }),
    potionOfEfficiency: recipe('potionOfEfficiency', 'breath', 'lighten', 'wind', { label: 'Potion of Efficiency', icon: '🪶', useMode: 'drink', application: 'buff', stat: 'staminaSpend', magnitude: 0.38, durationS: 52, desc: 'Reduces Stamina costs.' }),

    fireFlask: recipe('fireFlask','senses','afflict','fire',{
      baseBatch:2,label:'Fire Flask',icon:'🔥',useMode:'throw',application:'groundFire',
      splashRadius:1.15,amount:8,particleColors:['#ff9b28','#ff4b1e'],
      desc:'Shatters into a lingering burning patch. Fire catches on stone sconces and creatures.'
    }),
    blastingFlask: recipe('blastingFlask','bones','afflict','fire',{
      baseBatch:2,label:'Blasting Flask',icon:'💥',useMode:'throw',application:'blast',
      splashRadius:2,amount:10.5,particleColors:['#d8b783','#b66a32'],particleIntensity:1.2,
      desc:'Bursts into a small explosive shockwave, knocking creatures back and breaking harvestable rocks and trees into rubble.'
    }),
    hemorrhageFlask: recipe('hemorrhageFlask', 'blood', 'afflict', 'fire', { baseBatch: 2, label: 'Hemorrhage Flask', icon: '🧨', useMode: 'throw', application: 'affliction', afflictionId: 'bleedingHealth', amount: 48, splashRadius: 1.45, particleColors: ['#b3132b', '#ff5668'], particleIntensity: 1.35, desc: 'Applies a large amount of Bleeding Health in a splash.' }),
    woundingFlask: recipe('woundingFlask', 'blood', 'afflict', 'water', { baseBatch: 2, label: 'Wounding Flask', icon: '🫙', useMode: 'throw', application: 'affliction', afflictionId: 'woundedStamina', amount: 28, splashRadius: 1.35, particleColors: ['#6aa8d9', '#bb263f'], desc: 'Applies Wounded Stamina in a splash.' }),
    congealingFlask: recipe('congealingFlask', 'blood', 'afflict', 'earth', { baseBatch: 2, label: 'Congealing Flask', icon: '🫙', useMode: 'throw', application: 'affliction', afflictionId: 'congealedHealth', amount: 30, splashRadius: 1.3, particleColors: ['#6d2c31', '#9b7452'], desc: 'Applies Congealed Health in a splash.' }),
    bruisingFlask: recipe('bruisingFlask', 'flesh', 'afflict', 'earth', { baseBatch: 2, label: 'Bruising Flask', icon: '🫙', useMode: 'throw', application: 'affliction', afflictionId: 'bruisedHealth', amount: 34, splashRadius: 1.3, particleColors: ['#5c427f', '#bf8c72'], desc: 'Applies Bruised Health in a splash.' }),
    venomFlask: recipe('venomFlask', 'bile', 'afflict', 'fire', { baseBatch: 2, label: 'Venom Flask', icon: '☠️', useMode: 'throw', application: 'affliction', afflictionId: 'poisonedHealth', amount: 46, splashRadius: 1.4, particleColors: ['#8cff37', '#8433ad'], particleIntensity: 1.35, desc: 'Applies a high amount of Poisoned Health in a splash.' }),
    enervatingVenomFlask: recipe('enervatingVenomFlask', 'bile', 'afflict', 'wind', { baseBatch: 2, label: 'Enervating Venom Flask', icon: '☠️', useMode: 'throw', application: 'affliction', afflictionId: 'poisonedStamina', amount: 46, splashRadius: 1.4, particleColors: ['#8cff37', '#8433ad'], particleIntensity: 1.35, desc: 'Poisons Stamina to amplify later Stamina afflictions.' }),
    unbalancingVenomFlask: recipe('unbalancingVenomFlask', 'bile', 'afflict', 'earth', { baseBatch: 2, label: 'Unbalancing Venom Flask', icon: '☠️', useMode: 'throw', application: 'affliction', afflictionId: 'poisonedFooting', amount: 46, splashRadius: 1.4, particleColors: ['#8cff37', '#8433ad'], particleIntensity: 1.35, desc: 'Poisons Footing to amplify later Footing afflictions.' }),
    sickeningFlask: recipe('sickeningFlask', 'bile', 'afflict', 'water', { baseBatch: 2, label: 'Sickening Flask', icon: '🤢', useMode: 'throw', application: 'affliction', afflictionId: 'infectedStamina', amount: 28, splashRadius: 1.35, particleColors: ['#7aae70', '#89d7c5'], desc: 'Applies Infected Stamina in a splash.' }),
    windingFlask: recipe('windingFlask', 'breath', 'afflict', 'earth', { baseBatch: 2, label: 'Winding Flask', icon: '💨', useMode: 'throw', application: 'affliction', afflictionId: 'windedStamina', amount: 32, splashRadius: 1.3, particleColors: ['#f1d66e', '#7b9f9c'], desc: 'Applies Winded Stamina in a splash.' }),
    rushNarcotic: recipe('rushNarcotic', 'bones', 'afflict', 'wind', { label: 'Rush Narcotic', icon: '🌀', useMode: 'drink', application: 'narcotic', stat: 'movementSpeed', magnitude: 0.75, durationS: 52, drawback: { type: 'footing', amount: 35 }, desc: 'Greatly increases speed while sacrificing Footing.' }),
    frenzyNarcotic: recipe('frenzyNarcotic', 'flesh', 'afflict', 'wind', { label: 'Frenzy Narcotic', icon: '😈', useMode: 'drink', application: 'narcotic', stat: 'attackSpeed', magnitude: 0.72, durationS: 52, drawback: { type: 'affliction', id: 'bruisedHealth', amount: 24 }, desc: 'Greatly increases attack speed while applying Bruised Health.' }),
  });
  // Pouches permanently unlock a special ammo. Alchemy owns the registry and opening; treasure and bandit loot ask pickAmmoPouch().
  const AMMO_POUCHES = Object.freeze(Object.fromEntries([
    ['shrapnel', 'Shrapnel Ammo Pouch', 80], ['concussive', 'Concussive Ammo Pouch', 80],
    ['venom', 'Venom Ammo Pouch', 100], ['enervatingVenom', 'Enervating Venom Ammo Pouch', 100], ['unbalancingVenom', 'Unbalancing Venom Ammo Pouch', 100],
    ['triVenom', 'Tri-Venom Ammo Pouch', 180],
    ['blastShattershot', 'Blasting Shattershot Pouch', 120, 'shattershot_pouch_blasting'], ['flameShattershot', 'Fire Shattershot Pouch', 120, 'shattershot_pouch_fire'],
  ].map(([ammoId, label, sellPrice, itemKey = `ammo_pouch_${ammoId}`]) => [ammoId, Object.freeze({ ammoId, label, sellPrice, itemKey })])));
  // Rare alternate brew results: the pouch replaces the flask batch. Rolls are cumulative, rarest first.
  const venomBrew = ammoId => Object.freeze([{ ammoId: 'triVenom', chance: 0.03 }, { ammoId, chance: 0.15 }]);
  const BREW_POUCHES = Object.freeze({
    blastingFlask: Object.freeze([{ ammoId: 'blastShattershot', chance: 0.08 }]),
    fireFlask: Object.freeze([{ ammoId: 'flameShattershot', chance: 0.08 }]),
    venomFlask: venomBrew('venom'),
    enervatingVenomFlask: venomBrew('enervatingVenom'),
    unbalancingVenomFlask: venomBrew('unbalancingVenom'),
  });
  const RECIPE_BY_TRAITS = Object.freeze(Object.fromEntries(Object.values(RECIPE_DEFS).map(definition => [definition.traitKey, definition]))); // Enumerator lookup.

  const REAGENT_DEFS = Object.freeze({
    frostcapMoss:{label:'Frostcap Moss',icon:'🥶',zone:'map_northern_cliffs',habitat:'waterEdge',color:0x9fd8e6,sellPrice:3,traits:{humour:'bones',drive:'restore',magnetism:'water'}},
    graniteThistle:{label:'Granite Thistle',icon:'🌵',zone:'map_northern_cliffs',habitat:'cliffBase',color:0x8a8a78,sellPrice:3,traits:{humour:'bones',drive:'greaten',magnetism:'earth'}},
    palehartLichen:{label:'Palehart Lichen',icon:'🍂',zone:'map_northern_cliffs',habitat:'rockEdge',color:0xc9c2a0,sellPrice:3,traits:{humour:'blood',drive:'restore',magnetism:'water'}},
    cinderveinBramble:{label:'Cindervein Bramble',icon:'🌿',zone:'map_northern_cliffs',habitat:'cliffBase',color:0xb5493a,sellPrice:3,traits:{humour:'flesh',drive:'greaten',magnetism:'fire'}},
    shalefrondFern:{label:'Shalefrond Fern',icon:'🌾',zone:'map_northern_cliffs',habitat:'rockEdge',color:0x6f8f7a,sellPrice:3,traits:{humour:'bones',drive:'restore',magnetism:'earth'}},
    frostgillMushroom:{label:'Frostgill Mushroom',icon:'🍄',form:'mushroom',zone:'map_northern_cliffs',habitat:'rockEdge',color:0x8fcbd5,sellPrice:4,traits:{humour:'bones',drive:'restore',magnetism:'water'}},
    flintcapMushroom:{label:'Flintcap Mushroom',icon:'🍄',form:'mushroom',zone:'map_northern_cliffs',habitat:'cliffBase',color:0xd58d58,sellPrice:4,traits:{humour:'blood',drive:'afflict',magnetism:'fire'}},
    mistpetalBloom:{label:'Mistpetal Bloom',icon:'🌸',zone:'map_southern_cloud_forest',habitat:'waterEdge',color:0xd7b7e8,sellPrice:3,traits:{humour:'senses',drive:'restore',magnetism:'water'}},
    duskcapMushroom:{label:'Duskcap Mushroom',icon:'🍄',form:'mushroom',zone:'map_southern_cloud_forest',habitat:'treeRoots',color:0x5a4a78,sellPrice:3,traits:{humour:'flesh',drive:'afflict',magnetism:'wind'}},
    moonveilMushroom:{label:'Moonveil Mushroom',icon:'🍄',form:'mushroom',zone:'map_southern_cloud_forest',habitat:'treeRoots',color:0xc1a8dc,sellPrice:4,traits:{humour:'senses',drive:'restore',magnetism:'water'}},
    amberbellMushroom:{label:'Amberbell Mushroom',icon:'🍄',form:'mushroom',zone:'map_southern_cloud_forest',habitat:'shrubEdge',color:0xe5b85c,sellPrice:4,traits:{humour:'flesh',drive:'greaten',magnetism:'wind'}},
    silverfernFrond:{label:'Silverfern Frond',icon:'🌿',zone:'map_southern_cloud_forest',habitat:'treeRoots',color:0xc8d8c0,sellPrice:3,traits:{humour:'flesh',drive:'greaten',magnetism:'wind'}},
    cloudberryVine:{label:'Cloudberry Vine',icon:'🫐',zone:'map_southern_cloud_forest',habitat:'treeRoots',color:0x8ec6e0,sellPrice:3,traits:{humour:'bones',drive:'lighten',magnetism:'wind'}},
    hazewortSprig:{label:'Hazewort Sprig',icon:'🌱',zone:'map_southern_cloud_forest',habitat:'shrubEdge',color:0xa0b090,sellPrice:3,traits:{humour:'blood',drive:'greaten',magnetism:'earth'}},
    windrootBulb:{label:'Windroot Bulb',icon:'🧅',zone:'map_western_slope',habitat:'cliffBase',color:0xe8d27a,sellPrice:3,traits:{humour:'breath',drive:'lighten',magnetism:'wind'}},
    goldbrushWeed:{label:'Goldbrush Weed',icon:'🌾',zone:'map_western_slope',habitat:'rockEdge',color:0xdba936,sellPrice:3,traits:{humour:'flesh',drive:'greaten',magnetism:'earth'}},
    larkspurTuft:{label:'Larkspur Tuft',icon:'💐',zone:'map_western_slope',habitat:'cliffBase',color:0x7fb0e0,sellPrice:3,traits:{humour:'senses',drive:'greaten',magnetism:'wind'}},
    sunbarleyHead:{label:'Sunbarley Head',icon:'🌾',zone:'map_western_slope',habitat:'shrubEdge',color:0xe0c95f,sellPrice:3,traits:{humour:'breath',drive:'greaten',magnetism:'fire'}},
    thistledownCap:{label:'Thistledown Cap',icon:'🌼',zone:'map_western_slope',habitat:'waterEdge',color:0xeee4c0,sellPrice:3,traits:{humour:'flesh',drive:'restore',magnetism:'water'}},
    snowsporeMushroom:{label:'Snowspore Mushroom',icon:'🍄',form:'mushroom',zone:'map_western_slope',habitat:'rockEdge',color:0x94d9c8,sellPrice:4,traits:{humour:'breath',drive:'restore',magnetism:'water'}},
    pineknobMushroom:{label:'Pineknob Mushroom',icon:'🍄',form:'mushroom',zone:'map_western_slope',habitat:'treeRoots',color:0x97764f,sellPrice:4,traits:{humour:'bones',drive:'greaten',magnetism:'earth'}},
    bogwortLeaf:{label:'Bogwort Leaf',icon:'🍃',zone:'map_eastern_mire',habitat:'shrubEdge',color:0x4a6b3a,sellPrice:3,traits:{humour:'flesh',drive:'afflict',magnetism:'earth'}},
    mireLotusBud:{label:'Mire Lotus Bud',icon:'🪷',zone:'map_eastern_mire',habitat:'waterEdge',color:0xc06090,sellPrice:3,traits:{humour:'bile',drive:'restore',magnetism:'water'}},
    sporeclusterCap:{label:'Sporecluster Cap',icon:'🍄',form:'mushroom',zone:'map_eastern_mire',habitat:'shrubEdge',color:0x6a5a3a,sellPrice:3,traits:{humour:'bile',drive:'afflict',magnetism:'water'}},
    lanternrotMushroom:{label:'Lanternrot Mushroom',icon:'🍄',form:'mushroom',zone:'map_eastern_mire',habitat:'shrubEdge',color:0xe2cf65,sellPrice:4,traits:{humour:'bile',drive:'afflict',magnetism:'water'}},
    bloodcupMushroom:{label:'Bloodcup Mushroom',icon:'🍄',form:'mushroom',zone:'map_eastern_mire',habitat:'waterEdge',color:0xb34d69,sellPrice:4,traits:{humour:'blood',drive:'restore',magnetism:'water'}},
    weepingReed:{label:'Weeping Reed',icon:'🌾',zone:'map_eastern_mire',habitat:'waterEdge',color:0x3a5a4a,sellPrice:3,traits:{humour:'breath',drive:'afflict',magnetism:'earth'}},
    muckmelonRind:{label:'Muckmelon Rind',icon:'🍈',zone:'map_eastern_mire',habitat:'shrubEdge',color:0x8a9a3a,sellPrice:3,traits:{humour:'bile',drive:'afflict',magnetism:'fire'}},
  });


  const STANDARD_RECIPE_INGREDIENTS = Object.freeze({
    healingPotion: ['mistpetalBloom', 'duskcapMushroom', 'mireLotusBud'],
    greaterHealingPotion: ['cinderveinBramble', 'goldbrushWeed', 'mireLotusBud'],
    staminaPotion: ['frostcapMoss', 'shalefrondFern', 'weepingReed'],
    greaterStaminaPotion: ['cinderveinBramble', 'mireLotusBud', 'weepingReed'],
    potionOfBalance: ['frostcapMoss', 'mistpetalBloom', 'thistledownCap'],
    controlRemedy: ['frostcapMoss', 'cloudberryVine', 'hazewortSprig'],
    woundRemedy: ['frostcapMoss', 'hazewortSprig', 'mireLotusBud'],
    mendingDraught: ['duskcapMushroom', 'mireLotusBud', 'weepingReed'],
    potionOfClarity: ['mistpetalBloom', 'larkspurTuft', 'mireLotusBud'],
    antidote: ['frostcapMoss', 'shalefrondFern', 'muckmelonRind'],
    soberingDraught: ['cinderveinBramble', 'thistledownCap', 'mireLotusBud'],
    perfumeOfBlossoms: ['cinderveinBramble', 'mistpetalBloom', 'mireLotusBud'],
    perfumeOfStone: ['cinderveinBramble', 'mistpetalBloom', 'goldbrushWeed'],
    perfumeOfEmbers: ['cinderveinBramble', 'larkspurTuft', 'sunbarleyHead'],
    perfumeOfZephyrs: ['duskcapMushroom', 'cloudberryVine', 'larkspurTuft'],
    perfumeOfVigor: ['frostcapMoss', 'larkspurTuft', 'weepingReed'],
    perfumeOfMight: ['cloudberryVine', 'hazewortSprig', 'goldbrushWeed'],
    perfumeOfImpact: ['silverfernFrond', 'cloudberryVine', 'windrootBulb'],
    perfumeOfQuickness: ['mistpetalBloom', 'windrootBulb', 'mireLotusBud'],
    perfumeOfFleetness: ['shalefrondFern', 'windrootBulb', 'goldbrushWeed'],
    perfumeOfEfficiency: ['windrootBulb', 'goldbrushWeed', 'sunbarleyHead'],
    perfumeOfThickblood: ['palehartLichen', 'mistpetalBloom', 'goldbrushWeed'],
    perfumeOfDevotion: ['palehartLichen', 'silverfernFrond', 'windrootBulb'],
    perfumeOfInsight: ['cloudberryVine', 'goldbrushWeed', 'larkspurTuft'],
    potionOfFertility: ['palehartLichen', 'cloudberryVine', 'mireLotusBud'],
    breedingGigantism: ['mistpetalBloom', 'cloudberryVine', 'larkspurTuft'],
    potionOfPoise: ['graniteThistle', 'silverfernFrond', 'goldbrushWeed'],
    potionOfImpact: ['frostcapMoss', 'sunbarleyHead', 'muckmelonRind'],
    potionOfRegeneration: ['goldbrushWeed', 'sunbarleyHead', 'sporeclusterCap'],
    potionOfStrength: ['duskcapMushroom', 'larkspurTuft', 'weepingReed'],
    potionOfFury: ['cinderveinBramble', 'goldbrushWeed', 'bogwortLeaf'],
    potionOfQuickness: ['goldbrushWeed', 'larkspurTuft', 'bogwortLeaf'],
    potionOfEndurance: ['windrootBulb', 'sunbarleyHead', 'thistledownCap'],
    potionOfVigor: ['cinderveinBramble', 'goldbrushWeed', 'sunbarleyHead'],
    thickbloodPotion: ['hazewortSprig', 'goldbrushWeed', 'bogwortLeaf'],
    lovePotion: ['palehartLichen', 'cinderveinBramble', 'sunbarleyHead'],
    potionOfPerception: ['graniteThistle', 'mistpetalBloom', 'duskcapMushroom'],
    breedingPygmation: ['graniteThistle', 'windrootBulb', 'sporeclusterCap'],
    potionOfSpeed: ['frostcapMoss', 'cloudberryVine', 'larkspurTuft'],
    potionOfEfficiency: ['duskcapMushroom', 'windrootBulb', 'weepingReed'],
    fireFlask: ['cinderveinBramble', 'mistpetalBloom', 'duskcapMushroom'],
    blastingFlask: ['graniteThistle', 'duskcapMushroom', 'sunbarleyHead'],
    hemorrhageFlask: ['hazewortSprig', 'bogwortLeaf', 'muckmelonRind'],
    woundingFlask: ['hazewortSprig', 'mireLotusBud', 'sporeclusterCap'],
    congealingFlask: ['hazewortSprig', 'bogwortLeaf', 'weepingReed'],
    bruisingFlask: ['goldbrushWeed', 'sporeclusterCap', 'weepingReed'],
    venomFlask: ['cinderveinBramble', 'mireLotusBud', 'muckmelonRind'],
    enervatingVenomFlask: ['mireLotusBud', 'sporeclusterCap', 'duskcapMushroom'],
    unbalancingVenomFlask: ['mireLotusBud', 'sporeclusterCap', 'bogwortLeaf'],
    sickeningFlask: ['frostcapMoss', 'duskcapMushroom', 'sporeclusterCap'],
    windingFlask: ['duskcapMushroom', 'bogwortLeaf', 'weepingReed'],
    rushNarcotic: ['graniteThistle', 'duskcapMushroom', 'sporeclusterCap'],
    frenzyNarcotic: ['duskcapMushroom', 'goldbrushWeed', 'sporeclusterCap'],
  }); // Frozen, authored legal mixed-source ingredient trios for all found/shop alchemy items.
  for (const keys of Object.values(STANDARD_RECIPE_INGREDIENTS)) Object.freeze(keys);

  function recipeSpriteColor(recipeId) {
    const standard = STANDARD_RECIPE_INGREDIENTS[recipeId]; // Potion color comes from its standard three-reagent recipe.
    if (standard) return mixColor(standard);
    let hash = 2166136261; // Deterministic fallback only for pre-refactor legacy effect keys.
    for (const char of String(recipeId)) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
    const hue = (hash % 360) / 60; // HSV sector for previously unrecorded old effects.
    const chroma = 0.82 * 0.67, x = chroma * (1 - Math.abs(hue % 2 - 1)), m = 0.82 - chroma; // Stable saturated pigment.
    const sector = hue < 1 ? [chroma,x,0] : hue < 2 ? [x,chroma,0] : hue < 3 ? [0,chroma,x]
      : hue < 4 ? [0,x,chroma] : hue < 5 ? [x,0,chroma] : [chroma,0,x]; // Conversion to RGB.
    return sector.map(channel => Math.round((channel + m) * 255)).reduce((hex, channel) => (hex << 8) | channel, 0);
  }

  const POTION_ITEMS = {}; // Item key -> stored recipe/potency payload.
  const potionBatches = new Map(); // Tracks the number of bottles produced by each reagent trio in an inventory stack.
  const discoveredRecipes = new Set(); // Recipe-level discovery state.
  let activeEffects = []; // Timed alchemy effects exposed through EffectBuffBar.
  const POTION_TOLERANCE_ID = 'potionTolerance'; // Shared ResourceSystem timed-debuff identity for HUD, consumption and saves.
  const POTION_TOLERANCE_DURATION_S = 30; // Refresh window for the entire tolerance stack.
  let selectedReagents = []; // Existing table selection state.
  let targetedRecipeId = null; // Current intentional known recipe.
  let favoriteRecipes = []; // Per-character three-reagent assemblies, with optional known reaction targets.
  let activeFavoriteId = null; // Used to consume the highest held quality when a saved assembly is brewed.
  let lastBrewDiagnostics = null; // Last exact source-assignment report.
  let lastContextSignature = ''; // Thresholded selector refresh state.

  function init(injectedDeps = {}) {
    deps = injectedDeps; // All runtime adapters remain injected by game.js.
    window.EffectBuffBar?.registerProvider('alchemy', () => {
      const now = performance.now() / 1000; // Convert expiries to HUD seconds.
      const entries = activeEffects.map(effect => ({ ...effect, sourceLabel: 'Alchemy', timeBasis: 'real', description: RECIPE_DEFS[effect.recipeId]?.desc || effect.desc || 'Temporary alchemy effect.', remainingS: effect.expiresAt - now })); // Existing boon entries remain independent of tolerance.
      const tolerance = potionTolerance(playerEntity()); // Read the entity’s authoritative debuff for the HUD and gear menu.
      if (tolerance) entries.push({ key: POTION_TOLERANCE_ID, label: tolerance.name, icon: '🧪', kind: 'bane', sourceLabel: 'Alchemy', timeBasis: 'real', durationS: POTION_TOLERANCE_DURATION_S, remainingS: tolerance.remainingS, stacks: tolerance.stacks, description: `Next potion: ${Number((tolerance.modifiers.potionEfficacy * 100).toFixed(2))}% efficacy. Each drink refreshes all stacks for 30 seconds.` });
      return entries;
    });
    registerReagentItemDefs();
    registerAmmoPouchDefs();
  }
  function reagentsForZone(mapId) { return Object.keys(REAGENT_DEFS).filter(key => REAGENT_DEFS[key].zone === mapId); }
  function validateTraits(traits) { return !!traits && HUMOURS.includes(traits.humour) && DRIVES.includes(traits.drive) && MAGNETISMS.includes(traits.magnetism); }
  function nativeRecipeForReagent(key) { const definition = REAGENT_DEFS[key]; return definition ? RECIPE_BY_TRAITS[traitKey(definition.traits)] || null : null; } // Native trio resolver.

  // Every brew uses exactly three distinct reagents. Each reagent must supply
  // exactly one of Humour / Drive / Magnetism, so cheaper two-reagent recipes
  // cannot collapse the outcome pool and make targeting artificially easier.
  function enumerateRecipes(reagentKeys) {
    const keys = [...(reagentKeys || [])]; // Keep caller selection immutable.
    if (keys.length !== MAX_REAGENTS || new Set(keys).size !== keys.length || keys.some(key => !REAGENT_DEFS[key])) return [];
    const outcomes = new Map(); // Deduplicate recipe IDs while retaining assignments.
    const sources = keys.map((_key, index) => index); // Category source candidates.
    for (const h of sources) for (const d of sources) for (const m of sources) {
      if (new Set([h, d, m]).size !== MAX_REAGENTS) continue;
      const traits = { humour: REAGENT_DEFS[keys[h]].traits.humour, drive: REAGENT_DEFS[keys[d]].traits.drive, magnetism: REAGENT_DEFS[keys[m]].traits.magnetism }; // Mixed trio.
      const definition = RECIPE_BY_TRAITS[traitKey(traits)]; // Undefined permutations intentionally vanish.
      if (!definition) continue;
      const sourceByCategory = { humour: keys[h], drive: keys[d], magnetism: keys[m] }; // Diagnostics source map.
      const assignment = { ...sourceByCategory, contributes: Object.fromEntries(keys.map(key => [key, TRAIT_CATEGORIES.filter(category => sourceByCategory[category] === key)])) }; // Per-input contribution proof.
      const outcome = outcomes.get(definition.id) || { recipeId: definition.id, recipe: definition, traits, assignments: [] }; // Dedup target.
      outcome.assignments.push(assignment); outcomes.set(definition.id, outcome);
    }
    return [...outcomes.values()];
  }
  function canCompleteSelection(reagentKeys) {
    const keys = [...(reagentKeys || [])]; // Used by UI compatibility checks while the player is still choosing.
    if (keys.length > MAX_REAGENTS || new Set(keys).size !== keys.length || keys.some(key => !REAGENT_DEFS[key])) return false;
    if (keys.length === MAX_REAGENTS) return enumerateRecipes(keys).length > 0;
    const remaining = Object.keys(REAGENT_DEFS).filter(key => !keys.includes(key)); // Candidate fillers used only for the tiny 20-reagent compatibility search.
    if (keys.length === 2) return remaining.some(key => enumerateRecipes([...keys, key]).length > 0);
    if (keys.length === 1) {
      for (let i = 0; i < remaining.length - 1; i++) for (let j = i + 1; j < remaining.length; j++) {
        if (enumerateRecipes([...keys, remaining[i], remaining[j]]).length) return true;
      }
      return false;
    }
    return true;
  }
  function canAddReagent(selected, candidate) { return canCompleteSelection([...(selected || []), candidate]); } // Partial selections stay selectable only when at least one legal three-reagent completion remains.
  function alchemyLevel() { return Math.max(0, Math.min(20, Number(window.SkillSystem?.level?.('alchemy')) || 0)); }
  function potencyTierForLevel(level = alchemyLevel()) { return Math.min(4, Math.floor(Math.max(0, Math.min(20, Number(level) || 0)) / 5)); }
  function potencyMultiplier(tier) { return POTENCY_TIER_MULTIPLIERS[Math.max(0, Math.min(4, Math.floor(Number(tier) || 0)))]; }
  function outcomeWeight(outcome) {
    const definition = outcome?.recipe || RECIPE_DEFS[outcome?.recipeId] || outcome; // Accept either an outcome wrapper or a recipe definition.
    return Math.max(0.01, Number(definition?.brewWeight) || 1);
  }
  function weightedOutcome(outcomes, random = deps?.random || window.GameRandom?.random || Math.random) {
    if (!outcomes?.length) return null;
    const total = outcomes.reduce((sum, outcome) => sum + outcomeWeight(outcome), 0); // Natural reaction rarity pool.
    let roll = Math.max(0, Math.min(0.999999999, Number(random()) || 0)) * total;
    for (const outcome of outcomes) {
      roll -= outcomeWeight(outcome);
      if (roll < 0) return outcome;
    }
    return outcomes[outcomes.length - 1];
  }
  function targetingProbability(level = alchemyLevel(), outcomesOrCount = 2, targetId = null) {
    const outcomes = Array.isArray(outcomesOrCount) ? outcomesOrCount : null; // Full outcomes allow recipe rarity to affect targeting.
    const possibleCount = outcomes ? outcomes.length : Number(outcomesOrCount) || 0;
    if (possibleCount <= 1) return possibleCount === 1 ? 1 : 0;
    const ratio = Math.max(0, Math.min(1, Number(level) / 20)); // One centralized reliability curve.
    const perkBonus = (window.PerkSystem?.rank('alchemy', 'increasePrecision') || 0) * 0.03; // Increase Precision perk.
    const baseChance = Math.min(0.99, TARGET_CHANCE_MIN + (TARGET_CHANCE_MAX - TARGET_CHANCE_MIN) * ratio + perkBonus);
    if (!outcomes || !targetId) return baseChance; // Backward-compatible common-recipe curve for callers without a specific outcome.
    const target = outcomes.find(outcome => outcome.recipeId === targetId);
    if (!target) return 0;
    const highestWeight = Math.max(...outcomes.map(outcomeWeight));
    const rarityFactor = Math.sqrt(Math.min(1, outcomeWeight(target) / highestWeight)); // Rare recipes remain targetable, but never as reliably as equally weighted reactions.
    return Math.min(0.99, baseChance * rarityFactor);
  }
  function setTargetRecipe(recipeId) { targetedRecipeId = recipeId && discoveredRecipes.has(recipeId) && RECIPE_DEFS[recipeId] ? recipeId : null; activeFavoriteId = null; renderPanel(); return targetedRecipeId; }
  function chooseOutcome(outcomes, targetId = targetedRecipeId, random = deps?.random || window.GameRandom?.random || Math.random, levelOverride = null) {
    if (!outcomes.length) return null;
    const target = outcomes.find(outcome => outcome.recipeId === targetId); // Produce target only when ingredients allow it.
    if (!target) return weightedOutcome(outcomes, random);
    if (outcomes.length === 1 || random() < targetingProbability(levelOverride ?? alchemyLevel(), outcomes, target.recipeId)) return target;
    const alternatives = outcomes.filter(outcome => outcome.recipeId !== target.recipeId); // Failed targeting still brews according to each remaining reaction's natural rarity.
    return weightedOutcome(alternatives, random);
  }
  // Empower Flasks / Empower Healing Potions and Cures / Empower Buff Potions —
  // each scales both the applied magnitude (here) and, for Flasks/Healing &
  // Cures, the batch size a single brew yields (see batchCountFor below).
  function empowerRankFor(definition) {
    const isFlask = definition.useMode === 'throw';
    const isHealingCure = definition.application === 'restoreHealth' || definition.application === 'cleanseFamily' || definition.application === 'cleanseTag';
    const isBuff = definition.application === 'buff' || definition.application === 'narcotic';
    const perkId = isFlask ? 'empowerFlasks' : isHealingCure ? 'empowerHealingCures' : isBuff ? 'empowerBuffPotions' : null;
    return perkId ? (window.PerkSystem?.rank('alchemy', perkId) || 0) : 0;
  }
  function empowerFactor(definition) { return 1 + empowerRankFor(definition) * 0.15; }
  // Every potion/flask recipe now brews a base batch (recipe.baseBatch, most
  // commonly 2 for medicine potions and flasks) instead of a single item.
  // Empower Flasks/Empower Healing Potions and Cures each further multiply
  // that batch: rank 1 doubles it, rank 2 triples it.
  function batchCountFor(recipeId) {
    const definition = RECIPE_DEFS[recipeId];
    if (!definition) return 1;
    const isFlask = definition.useMode === 'throw';
    const isHealingCure = definition.application === 'restoreHealth' || definition.application === 'cleanseFamily' || definition.application === 'cleanseTag';
    const rank = isFlask ? (window.PerkSystem?.rank('alchemy', 'empowerFlasks') || 0) : isHealingCure ? (window.PerkSystem?.rank('alchemy', 'empowerHealingCures') || 0) : 0;
    const batchMultiplier = 1 + Math.min(2, rank); // rank0 = base, rank1 = double, rank2 = triple.
    return Math.max(1, Math.round((definition.baseBatch || 1) * batchMultiplier));
  }
  function discoverRecipe(recipeId, reason = 'discovered recipe') {
    if (!RECIPE_DEFS[recipeId] || discoveredRecipes.has(recipeId)) return false;
    discoveredRecipes.add(recipeId);
    window.SkillSystem?.award?.('alchemy', window.SkillSystem?.XP_GAINS?.alchemyDiscovery || 18, reason);
    deps?.showToast?.(`📖 Discovered: ${RECIPE_DEFS[recipeId].label}`, true);
    document.dispatchEvent(new CustomEvent('hobunji-alchemy-change', { detail: { type: 'discovery', recipeId } }));
    return true;
  }
  function serializeKnownRecipes() { return [...discoveredRecipes].filter(id => RECIPE_DEFS[id]); }
  function restoreKnownRecipes(saved, legacy = null) {
    discoveredRecipes.clear();
    const ids = Array.isArray(saved) ? saved : Array.isArray(saved?.recipes) ? saved.recipes : []; // Accept compact/versioned new saves.
    ids.forEach(id => { if (RECIPE_DEFS[id]) discoveredRecipes.add(id); });
    const old = legacy || (!Array.isArray(saved) && saved && !saved.recipes ? saved : null); // Safe old knownReagentEffects migration.
    Object.entries(old || {}).forEach(([key, indices]) => { const native = Array.isArray(indices) && indices.length && nativeRecipeForReagent(key); if (native) discoveredRecipes.add(native.id); });
  }
  const serializeKnownEffects = serializeKnownRecipes; // Old save-caller compatibility.
  const restoreKnownEffects = saved => restoreKnownRecipes(saved, saved); // Old save-caller compatibility.
  const discoveryCount = () => discoveredRecipes.size;
  const isRecipeKnown = id => discoveredRecipes.has(id);

  function itemKeyForRecipe(recipeId, tier = 0) { return `alchemy_${recipeId}_p${Math.max(0, Math.min(4, Math.floor(Number(tier) || 0)))}`; }
  function parseBrewedItemKey(key) { const match = /^alchemy_([A-Za-z0-9]+)_p([0-4])$/.exec(String(key || '')); return match && RECIPE_DEFS[match[1]] ? { recipeId: match[1], potencyTier: Number(match[2]) } : null; } // Immutable potency parser.
  function getPerfumeEffect(recipeId, potencyTier = 0) {
    const definition = RECIPE_DEFS[recipeId]; // Canonical effect of a saved spouse perfume, independent of inventory ownership.
    if (definition?.application !== 'spousePerfume' || definition.useMode !== 'gift') return null;
    const tier = Math.max(0, Math.min(4, Math.floor(Number(potencyTier) || 0))); // Crafted potency remains fixed after the bottle is gifted.
    const magnitude = Math.round(definition.kissBonus * potencyMultiplier(tier) * 10000) / 10000; // Positive magnitude feeds existing alchemy multiplier formulas, even for cost/resistance reductions.
    const multiplier = Math.round((1 + (definition.kissReduces ? -magnitude : magnitude)) * 10000) / 10000; // Stable 10–16% strength; the buff lifetime is unchanged.
    const percentage = Math.round(magnitude * 1000) / 10; // Human-readable HUD/toast bonus.
    return { recipeId, potencyTier: tier, label: definition.label, icon: definition.icon, stat: definition.kissStat, magnitude, multiplier, effectLabel: `${definition.kissReduces ? '-' : '+'}${percentage}% ${definition.kissEffectLabel}` };
  }
  function perfumeFromItemKey(itemKey) {
    const payload = parseBrewedItemKey(itemKey); // Only genuine authored, tiered perfume recipes may change a spouse's kiss.
    return payload ? getPerfumeEffect(payload.recipeId, payload.potencyTier) : null;
  }
  function mixColor(keys, fallback = 0x8a5fb0) {
    let red = 0, green = 0, blue = 0, count = 0; // Existing reagent-color average.
    (keys || []).forEach(key => { const color = REAGENT_DEFS[key]?.color; if (color == null) return; red += color >> 16 & 255; green += color >> 8 & 255; blue += color & 255; count++; });
    return count ? Math.round(red / count) << 16 | Math.round(green / count) << 8 | Math.round(blue / count) : fallback;
  }

  function standardRecipeFor(recipeId) { return STANDARD_RECIPE_INGREDIENTS[recipeId]?.slice() || null; } // Caller receives an editable copy.
  function normalizedPotionIngredients(reagentKeys, recipeId) {
    if (!Array.isArray(reagentKeys) || reagentKeys.length !== MAX_REAGENTS) return null;
    const keys = [...reagentKeys].sort(); // Combining the same ingredients in any order gives one color group.
    if (new Set(keys).size !== MAX_REAGENTS || keys.some(key => !REAGENT_DEFS[key])) return null;
    return enumerateRecipes(keys).some(result => result.recipeId === recipeId) ? keys : null; // Reject invalid saved provenance.
  }
  function ingredientSignature(keys) { return keys.join('|'); } // Canonical identity for a three-reagent group.
  function groupTotal(record) { return record.groups.reduce((sum, group) => sum + group.count, 0); } // Bottles accounted for by provenance.
  function dominantGroup(record) {
    if (!record?.groups.length) return null;
    let winner = record.groups.find(group => ingredientSignature(group.keys) === record.leader) || record.groups[0]; // Preserve the old color during ties.
    for (const group of record.groups) if (group.count > winner.count) winner = group; // The most common trio wins.
    record.leader = ingredientSignature(winner.keys);
    return winner;
  }
  function addIngredientGroup(record, keys, count) {
    if (!Number.isInteger(count) || count <= 0) return;
    const identity = ingredientSignature(keys); // A repeated brew of identical ingredients extends its group.
    const found = record.groups.find(group => ingredientSignature(group.keys) === identity);
    if (found) found.count += count;
    else record.groups.push({ keys: keys.slice(), count });
  }
  function paintPotionStack(itemKey, record) {
    const definition = deps?.ITEM_DEFS?.[itemKey]; // The icon metadata shared by Pack, HUD, held items and shops.
    const payload = parseBrewedItemKey(itemKey);
    if (!definition || !payload) return;
    const winner = dominantGroup(record); // Exactly one ingredient trio decides the stacked item's liquid tint.
    const keys = winner?.keys || standardRecipeFor(payload.recipeId);
    const color = keys ? mixColor(keys) : recipeSpriteColor(payload.recipeId); // Real reagent pigments mixed with the existing alchemy rule.
    if (RECIPE_DEFS[payload.recipeId].useMode === 'throw') {
      applyThrowingFlaskSprite(definition, throwingFlaskColors(keys, color, color), winner ? 'stack-majority' : 'standard');
    } else {
      definition.spriteIcon = 'bottle_potion.png';
      definition.spriteColor = color;
      definition.spriteMode = 'keyed';
      definition.alchemyPotionColorSource = winner ? 'stack-majority' : 'standard';
    }
    definition.alchemyPotionLeadingIngredients = keys?.slice() || []; // Mobile-readable explanation of the liquid tint.
    definition.alchemyPotionMajorityCount = winner?.count || 0; // The winning batch's bottle count.
  }
  function syncPotionStack(itemKey, countOverride = null, paint = true) {
    if (typeof itemKey !== 'string' || !itemKey.startsWith('alchemy_')) return null; // Ordinary inventory icons skip potion parsing entirely.
    const actual = countOverride == null ? Number(deps?.inventory?.[itemKey]) : Number(countOverride); // Actual stack or pre-grant quantity.
    const target = Math.max(0, Math.min(window.InventoryStacks?.MAX_TOTAL || 9999, Math.floor(actual) || 0)); // Reject negative/corrupted totals.
    let record = potionBatches.get(itemKey); // Cached ingredient ledger for this inventory stack.
    if (record?.lastCount === target) return record; // Warm HUD/Pack repaint no longer allocates a regex-match/payload object.
    const payload = parseBrewedItemKey(itemKey);
    if (!payload) return null;
    if (!record) record = { groups: [], leader: null, lastCount: -1 }; // Missing saves use the found potion's standard recipe.
    let excess = groupTotal(record) - target; // Consumption, sale, gift, thrown flask or transfer.
    while (excess > 0 && record.groups.length) {
      const group = dominantGroup(record); // Indistinguishable bottles are consumed from the visibly dominant group first.
      const removed = Math.min(excess, group.count);
      group.count -= removed;
      excess -= removed;
      if (group.count <= 0) record.groups.splice(record.groups.indexOf(group), 1);
    }
    if (target > groupTotal(record)) {
      const keys = normalizedPotionIngredients(standardRecipeFor(payload.recipeId), payload.recipeId); // Untracked rewards are standard finds.
      if (keys) addIngredientGroup(record, keys, target - groupTotal(record));
    }
    record.lastCount = target;
    if (target > 0) potionBatches.set(itemKey, record);
    else potionBatches.delete(itemKey); // No old provenance leaks into a future stack after depletion.
    if (paint) paintPotionStack(itemKey, record);
    return record;
  }
  function recordPotionAcquisition(itemKey, quantity, reagentKeys = null) {
    const payload = parseBrewedItemKey(itemKey);
    if (!payload) return false;
    const owned = Math.max(0, Math.floor(Number(deps?.inventory?.[itemKey]) || 0)); // Authoritative total after grant.
    const admitted = Math.min(owned, Math.max(0, Math.floor(Number(quantity) || 0))); // Only actual additions count near capacity.
    if (!admitted) { syncPotionStack(itemKey); return false; }
    const record = syncPotionStack(itemKey, owned - admitted, false); // Reconcile old bottles BEFORE adding the new recipe.
    const keys = normalizedPotionIngredients(reagentKeys, payload.recipeId)
      || normalizedPotionIngredients(standardRecipeFor(payload.recipeId), payload.recipeId); // Loot and shop bottles use standard recipe.
    if (!keys) { syncPotionStack(itemKey); return false; }
    addIngredientGroup(record, keys, admitted);
    record.lastCount = owned;
    potionBatches.set(itemKey, record);
    paintPotionStack(itemKey, record);
    return true;
  }
  function normalizeContainerPotionRecord(itemKey, container, count) {
    const payload = parseBrewedItemKey(itemKey);
    if (!payload || !container || typeof container !== 'object') return null;
    const quantity = Math.max(0, Math.floor(Number(count) || 0)); // Storage can hold more than the bag's 9999-unit ceiling; do not lose its recipe history.
    const original = container[itemKey]; // Stored plain JSON record, not a live Map entry.
    const record = { groups: [], leader: typeof original?.leader === 'string' ? original.leader : null }; // Rebuild with validated reagent trios only.
    for (const group of Array.isArray(original?.groups) ? original.groups : []) {
      const keys = normalizedPotionIngredients(group?.keys, payload.recipeId);
      const requested = Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(group?.count) || 0))); // Retain real stored groups before reconciling sold/transferred amounts.
      if (keys && requested) addIngredientGroup(record, keys, requested);
    }
    let excess = groupTotal(record) - quantity; // Shipping sales remove units from the dominant recipe, not arbitrarily from the first saved group.
    while (excess > 0 && record.groups.length) {
      const group = dominantGroup(record);
      const removed = Math.min(excess, group.count);
      group.count -= removed;
      excess -= removed;
      if (!group.count) record.groups.splice(record.groups.indexOf(group), 1);
    }
    if (quantity > groupTotal(record)) {
      const standard = normalizedPotionIngredients(standardRecipeFor(payload.recipeId), payload.recipeId); // Older storage had no provenance.
      if (standard) addIngredientGroup(record, standard, quantity - groupTotal(record));
    }
    if (quantity > 0) { dominantGroup(record); container[itemKey] = record; } // Recompute winner after sold/moved units, never persist a stale leading recipe.
    else delete container[itemKey];
    return record;
  }
  function movePotionProvenance(itemKey, count, direction, container, containerCountBefore = 0) {
    const payload = parseBrewedItemKey(itemKey);
    if (!payload || !container || (direction !== 'deposit' && direction !== 'withdraw')) return false;
    const moved = Math.max(0, Math.floor(Number(count) || 0)); // Exact units admitted by the shipping/storage transaction.
    if (!moved) return false;
    const priorBagCount = Math.max(0, Math.floor(Number(deps?.inventory?.[itemKey]) || 0)); // Caller invokes this BEFORE changing its bag count.
    const priorContainerCount = Math.max(0, Math.floor(Number(containerCountBefore) || 0)); // Container snapshot must also precede mutation.
    if (direction === 'deposit' ? moved > priorBagCount : moved > priorContainerCount) return false;
    const bag = syncPotionStack(itemKey); // Reconcile any previous consumption against the bag before moving units.
    const external = normalizeContainerPotionRecord(itemKey, container, priorContainerCount); // Restores real historical recipe mixes for the target/source storage.
    if (!bag || !external) return false;
    const source = direction === 'deposit' ? bag : external; // Provenance flows in the same direction as the real inventory.
    const destination = direction === 'deposit' ? external : bag; // Duplicate trios merge on arrival.
    let remaining = moved; // Keeps the transfer all-or-nothing if records were incomplete.
    while (remaining > 0) {
      const group = dominantGroup(source);
      if (!group) return false; // Source integrity is checked against the current count above.
      const quantity = Math.min(remaining, group.count);
      addIngredientGroup(destination, group.keys, quantity);
      group.count -= quantity;
      if (!group.count) source.groups.splice(source.groups.indexOf(group), 1);
      remaining -= quantity;
    }
    const nextBagCount = priorBagCount + (direction === 'withdraw' ? moved : -moved); // Anticipated count after the caller commits the inventory mutation.
    const nextContainerCount = priorContainerCount + (direction === 'deposit' ? moved : -moved); // Expected external quantity after the transfer.
    bag.lastCount = nextBagCount;
    if (nextBagCount) potionBatches.set(itemKey, bag);
    else potionBatches.delete(itemKey);
    if (nextContainerCount) {
      dominantGroup(external);
      container[itemKey] = { leader: external.leader, groups: external.groups.map(group => ({ keys: group.keys.slice(), count: group.count })) }; // Serializable world storage / crate payload.
    } else delete container[itemKey];
    paintPotionStack(itemKey, bag); // Both inventory HUD and held potion can respond to the new majority.
    return true;
  }
  function reconcilePotionContainer(itemKey, container, currentCount) {
    if (!parseBrewedItemKey(itemKey)) return false;
    normalizeContainerPotionRecord(itemKey, container, currentCount); // Used after shipping sales remove items permanently.
    return true;
  }

  function serializePotionBatches() {
    const stacks = {}; // World-member sidecar, never added as a fake inventory key.
    for (const key of Object.keys(deps?.inventory || {})) {
      if (!parseBrewedItemKey(key)) continue;
      const record = syncPotionStack(key); // Reconcile all untracked reward/sale paths before saving.
      if (!record?.groups.length) continue;
      const winner = dominantGroup(record);
      stacks[key] = { leader: winner ? ingredientSignature(winner.keys) : null,
        groups: record.groups.map(group => ({ keys: group.keys.slice(), count: group.count })) };
    }
    return { version: 1, stacks };
  }
  function restorePotionBatches(saved, inventory = deps?.inventory) {
    potionBatches.clear(); // Per-world/per-character provenance must never cross a save switch.
    const stacks = saved?.version === 1 && saved.stacks && typeof saved.stacks === 'object' ? saved.stacks : {};
    for (const [key, entry] of Object.entries(stacks)) {
      const payload = parseBrewedItemKey(key);
      const owned = Math.max(0, Math.floor(Number(inventory?.[key]) || 0));
      if (!payload || !owned || !Array.isArray(entry?.groups)) continue;
      const record = { groups: [], leader: typeof entry.leader === 'string' ? entry.leader : null, lastCount: -1 };
      for (const group of entry.groups) {
        const keys = normalizedPotionIngredients(group?.keys, payload.recipeId); // Validate every restored recipe.
        const count = Math.max(0, Math.min(owned, Math.floor(Number(group?.count) || 0)));
        if (keys && count) addIngredientGroup(record, keys, Math.min(count, owned - groupTotal(record)));
        if (groupTotal(record) >= owned) break;
      }
      if (record.groups.length) potionBatches.set(key, record);
    }
    for (const key of Object.keys(inventory || {})) if (parseBrewedItemKey(key)) syncPotionStack(key); // Backfill old saves with standard recipes.
  }
  function potionStackDiagnostics(itemKey) {
    const record = syncPotionStack(itemKey); // Mobile debug can show every counted recipe variation.
    const winner = dominantGroup(record);
    return record ? { itemKey, total: record.lastCount, majority: winner ? { reagents: winner.keys.slice(), count: winner.count } : null,
      groups: record.groups.map(group => ({ reagents: group.keys.slice(), count: group.count })) } : null;
  }

  function throwingFlaskColors(reagentKeys, fallbackPrimary = recipeSpriteColor('fireFlask'), fallbackSecondary = fallbackPrimary) {
    const validKeys = [...(reagentKeys || [])].filter(key => REAGENT_DEFS[key]); // Used to keep stale/unknown reagent keys out of procedural flask colors.
    const afflictKeys = validKeys.filter(key => REAGENT_DEFS[key].traits?.drive === 'afflict'); // Used exclusively for the throwing flask's yellow Afflict-color target.
    const otherKeys = validKeys.filter(key => REAGENT_DEFS[key].traits?.drive !== 'afflict'); // Used exclusively for the original green bottle-color target.
    const allColor = mixColor(validKeys, fallbackPrimary); // Uses the recipe color for ingredient-free shop/save items.
    const afflictColor = mixColor(afflictKeys, validKeys.length ? allColor : fallbackSecondary); // Used to mix every ingredient whose native Drive is Afflict.
    const primaryColor = mixColor(otherKeys, allColor); // Used to mix every remaining ingredient, regardless of the trait category it supplied to the recipe.
    return { validKeys, afflictKeys, otherKeys, primaryColor, afflictColor };
  }
  function flaskColorHex(color) { return (Number(color) & 0xffffff).toString(16).padStart(6, '0'); } // Used by spriteMode metadata and mobile-readable diagnostics.
  function applyThrowingFlaskSprite(itemDef, colors, colorSource) {
    itemDef.spriteIcon = 'throwing_flask.png';
    itemDef.spriteColor = colors.primaryColor;
    itemDef.spriteSecondaryColor = colors.afflictColor; // Used by diagnostics/future renderers; current shared rendering carries the same value in spriteMode.
    itemDef.spriteMode = `dual-keyed:${flaskColorHex(colors.afflictColor)}`;
    itemDef.alchemyFlaskColorSource = colorSource; // Used to let a real brew replace a provenance-free shop/treasure fallback exactly once.
    itemDef.alchemyFlaskAfflictKeys = [...colors.afflictKeys]; // Used by mobile diagnostics to show which ingredients supplied the secondary color.
    itemDef.alchemyFlaskOtherKeys = [...colors.otherKeys]; // Used by mobile diagnostics to show which ingredients supplied the original color.
    return itemDef;
  }
  function ensureRecipeItemDef(recipeId, tier = 0, reagentKeys = null) {
    const definition = RECIPE_DEFS[recipeId]; // Authored potion identity, regardless of source.
    if (!definition) return null;
    const safeTier = Math.max(0, Math.min(4, Math.floor(Number(tier) || 0))); // Potency remains encoded in the item key.
    const key = itemKeyForRecipe(recipeId, safeTier); // Shared inventory identity.
    const actualIngredients = normalizedPotionIngredients(reagentKeys, recipeId); // Prevent invalid preview trios from pretending to brew this recipe.
    const previewKeys = actualIngredients || standardRecipeFor(recipeId); // Legal crafted or standard found-item recipe.
    POTION_ITEMS[key] = Object.freeze({ recipeId, potencyTier: safeTier });
    if (deps?.ITEM_DEFS && !deps.ITEM_DEFS[key]) {
      const modeTag = definition.useMode === 'throw' ? 'Flask' : definition.useMode === 'livestock' ? 'Livestock' : definition.useMode === 'gift' ? 'Perfume' : 'Potion'; // Existing filter label.
      deps.ITEM_DEFS[key] = { icon: definition.icon, label: definition.label + (safeTier ? ' · Potency ' + (safeTier + 1) : ''), cat: 'processed', sellPrice: 24 + safeTier * 12 + (definition.useMode === 'throw' ? 8 : 0), tags: ['Alchemy', modeTag, definition.traits.drive, definition.traits.magnetism], desc: definition.desc, alchemyRecipeId: recipeId, alchemyPotencyTier: safeTier, useMode: definition.useMode, spriteIcon: 'bottle_potion.png', spriteColor: recipeSpriteColor(recipeId), spriteMode: 'keyed' };
    }
    const itemDef = deps?.ITEM_DEFS?.[key]; // Re-registering an owned stack must not overwrite its dominant brewed ingredients.
    if (itemDef) {
      if ((deps?.inventory?.[key] || 0) > 0) {
        const record = syncPotionStack(key); // This may be an unchanged restored count whose ITEM_DEFS was just recreated.
        paintPotionStack(key, record); // New definition must receive the restored majority even when the ledger cache is already warm.
      }
      else if (definition.useMode === 'throw') {
        const color = mixColor(previewKeys, recipeSpriteColor(recipeId)); // Correct flask preview before bottles enter inventory.
        applyThrowingFlaskSprite(itemDef, throwingFlaskColors(previewKeys, color, color), actualIngredients ? 'ingredients-preview' : 'standard');
      } else {
        itemDef.spriteColor = mixColor(previewKeys, recipeSpriteColor(recipeId));
        itemDef.spriteMode = 'keyed';
        itemDef.alchemyPotionColorSource = actualIngredients ? 'ingredients-preview' : 'standard';
      }
    }
    return key;
  }
  function recipeScrollKey(recipeId) { return RECIPE_DEFS[recipeId] ? `alchemy_recipe_${recipeId}` : null; } // Common shops/quests/treasure recipe-item key.
  function ensureRecipeScrollItemDef(recipeId) {
    const definition = RECIPE_DEFS[recipeId]; // Authored recipe taught by the physical item.
    const key = recipeScrollKey(recipeId); // Stable recipe-item identity.
    if (!definition || !key) return null;
    if (deps?.ITEM_DEFS && !deps.ITEM_DEFS[key]) deps.ITEM_DEFS[key] = { icon: '📜', label: `Recipe: ${definition.label}`, cat: 'processed', sellPrice: 35, tags: ['Alchemy', 'Recipe'], desc: `Read to learn the ${definition.traits.humour} + ${definition.traits.drive} + ${definition.traits.magnetism} reaction.`, alchemyRecipeScrollId: recipeId };
    return key;
  }
  function readRecipeItem(itemKey) {
    const recipeId = String(itemKey || '').replace(/^alchemy_recipe_/, ''); // Recipe taught by this physical item.
    const definition = RECIPE_DEFS[recipeId]; // Validation and feedback source.
    if (!definition || (deps?.inventory?.[itemKey] || 0) < 1) return { ok: false, message: 'No readable alchemy recipe.' };
    deps.inventory[itemKey]--; deps.clampInventoryStack?.(itemKey);
    const learned = discoverRecipe(recipeId, 'read physical recipe'); // Idempotent recipe discovery.
    return { ok: true, learned, recipeId, message: learned ? `📜 Learned ${definition.label}.` : `📜 You already knew ${definition.label}.` };
  }
  function ensurePotionItemDef(value, reagentKeys) {
    if (typeof value === 'string' && RECIPE_DEFS[value]) return ensureRecipeItemDef(value, 0, reagentKeys);
    if (value?.recipeId) return ensureRecipeItemDef(value.recipeId, value.potencyTier, reagentKeys);
    const effects = Array.isArray(value) ? value : null; // Legacy-only payload.
    if (!effects?.length) return null;
    const key = `potion_${effects.slice().sort().join('_')}`; // Preserve old stacks without creating new ones.
    POTION_ITEMS[key] = Object.freeze({ legacyEffects: effects.slice() });
    const legacyColor = recipeSpriteColor(key); // Stable fallback per old effect combination, even when its reagent history is gone.
    if (deps?.ITEM_DEFS && !deps.ITEM_DEFS[key]) deps.ITEM_DEFS[key] = { icon: '🧪', label: `Legacy Potion of ${effects.join(' & ')}`, cat: 'processed', sellPrice: 12, tags: ['Potion', 'Alchemy', 'Legacy'], desc: 'A preserved pre-refactor potion.', spriteIcon: 'bottle_potion.png', spriteColor: legacyColor, spriteMode: 'keyed' };
    if (deps?.ITEM_DEFS?.[key]) deps.ITEM_DEFS[key].spriteColor = legacyColor; // Repairs previously loaded purple legacy definitions.
    return key;
  }
  function getPotionEffectsFromKey(key) { const modern = parseBrewedItemKey(key); if (modern) return modern; if (!String(key || '').startsWith('potion_')) return null; const legacyEffects = String(key).slice(7).split('_').filter(Boolean); return legacyEffects.length ? { legacyEffects } : null; } // Old loader compatibility.
  function migrateLegacyPotionInventory(inventory = deps?.inventory) {
    const obvious = { strength:'potionOfStrength', fortitude:'potionOfPoise', vigor:'potionOfVigor', speed:'potionOfSpeed', perception:'potionOfPerception' }; // Honest one-effect equivalents only.
    Object.keys(inventory || {}).forEach(key => {
      const payload = getPotionEffectsFromKey(key);
      if (!payload?.legacyEffects || payload.legacyEffects.length !== 1 || !obvious[payload.legacyEffects[0]]) return;
      const count = Math.max(0, Number(inventory[key]) || 0);
      const modernKey = ensureRecipeItemDef(obvious[payload.legacyEffects[0]], 0);
      inventory[modernKey] = Math.min(window.InventoryStacks.MAX_TOTAL, (inventory[modernKey] || 0) + count);
      delete inventory[key];
    });
    return inventory;
  }
  function registerReagentItemDefs() {
    Object.entries(REAGENT_DEFS).forEach(([key, definition]) => {
      if (!deps?.ITEM_DEFS) return;
      const item = deps.ITEM_DEFS[key] ||= { // New mushroom species use the same inventory definition authority as all existing reagents.
        icon: definition.icon, label: definition.label, cat: 'material',
        sellPrice: definition.sellPrice, tags: ['Reagent', 'Consumable'],
      };
      if (definition.form === 'mushroom') {
        item.spriteIcon = 'mushroom.png'; // Shared authored off-white stalk / mint-cap sprite, expected in assets/objectsprites.
        item.spriteColor = definition.color; // The cap receives the mushroom's standard reagent color in the sprite recolorer.
        item.spriteMode = 'mushroom'; // Cap-only tint preserves the neutral stalk, shading and transparent outline.
      }
      item.desc = `${String(item.desc || definition.label).split(' Traits:')[0]} Traits: ${definition.traits.humour}, ${definition.traits.drive}, ${definition.traits.magnetism}. Eat raw for a weak native reaction.`;
      item.tags = [...new Set([...(item.tags || []), 'Reagent', 'Consumable'])];
    });
  }

  function registerAmmoPouchDefs() {
    for (const pouch of Object.values(AMMO_POUCHES)) {
      if (deps?.ITEM_DEFS) deps.ITEM_DEFS[pouch.itemKey] ||= { icon: '👝', label: pouch.label, cat: 'processed', sellPrice: pouch.sellPrice, tags: ['Alchemy', 'Ammo'], ammoPouchId: pouch.ammoId, desc: 'Open to permanently unlock this special ammo. Pick it in a ranged weapon’s Special Ammo slot.' };
    }
  }
  // No pouch once this character has the ammo or is already carrying the pouch.
  function wantsAmmoPouch(ammoId) {
    const pouch = AMMO_POUCHES[ammoId];
    const ranged = window.RangedWeapons;
    return !!pouch && !!ranged?.isSpecialAmmoUnlocked && !ranged.isSpecialAmmoUnlocked(ammoId) && !(deps?.inventory?.[pouch.itemKey] > 0);
  }
  // Loot sources: one still-needed pouch item key from this list, or null.
  function pickAmmoPouch(ammoIds, random = deps?.random || window.GameRandom?.random || Math.random) {
    const wanted = ammoIds.filter(wantsAmmoPouch);
    return wanted.length ? AMMO_POUCHES[wanted[Math.min(wanted.length - 1, Math.floor(random() * wanted.length))]].itemKey : null;
  }
  function rollBrewPouch(recipeId, random) {
    const options = (BREW_POUCHES[recipeId] || []).filter(option => wantsAmmoPouch(option.ammoId));
    if (!options.length) return null;
    let roll = random();
    for (const option of options) {
      if (roll < option.chance) return AMMO_POUCHES[option.ammoId];
      roll -= option.chance;
    }
    return null;
  }
  function openAmmoPouch(itemKey) {
    const pouch = Object.values(AMMO_POUCHES).find(entry => entry.itemKey === itemKey);
    if (!pouch || (deps?.inventory?.[itemKey] || 0) < 1) return { ok: false, message: 'No pouch to open.' };
    if (!window.RangedWeapons?.unlockSpecialAmmo?.(pouch.ammoId)) return { ok: false, message: window.RangedWeapons?.isSpecialAmmoUnlocked?.(pouch.ammoId) ? 'You already have this ammo.' : 'You cannot open that right now.' };
    deps.inventory[itemKey]--; deps.clampInventoryStack?.(itemKey);
    return { ok: true, ammoId: pouch.ammoId, message: `👝 Unlocked ${pouch.label.replace(' Pouch', '')}. Slot it from a ranged weapon’s loadout.` };
  }

  function brewFrom(reagentKeys, options = {}) {
    const keys = [...(reagentKeys || [])]; // Exact selection submitted.
    if (keys.length !== MAX_REAGENTS) return { ok: false, message: 'Select exactly 3 reagents.', consumed: [] };
    if (keys.some(key => (deps?.inventory?.[key] || 0) < 1)) return { ok: false, message: 'A selected reagent is no longer in your bag.', consumed: [] };
    const outcomes = enumerateRecipes(keys); // Shared runtime/UI/compatibility enumerator.
    if (!outcomes.length) return { ok: false, message: 'These ingredients have no valid mixed-source reaction.', consumed: [], outcomes };
    const target = options.targetRecipeId ?? targetedRecipeId; // Optional intentional recipe.
    const targetLevel = options.targetAlchemyLevel ?? alchemyLevel(); // Herbalist caps this away from a real Alchemy Table; potency below stays at the real level.
    const chosen = chooseOutcome(outcomes, target, options.random, targetLevel); // Always a valid defined recipe.
    const tier = potencyTierForLevel(options.alchemyLevel ?? alchemyLevel()); // Potency fixed at creation.
    const selectedQuality = {}; // Tracks quality actually consumed by a saved assembly, visible in diagnostics for mobile.
    keys.forEach(key => {
      const stars = options.preferBestQuality
        ? window.CookingSystem?.consumeBestQuality?.(key, 1)
        : window.CookingSystem?.consumeLowestQuality?.(key, 1);
      if (stars != null) selectedQuality[key] = stars;
      else { deps.inventory[key]--; deps.clampInventoryStack?.(key); }
    });
    const pouch = rollBrewPouch(chosen.recipeId, options.random || deps?.random || window.GameRandom?.random || Math.random); // Replaces the whole flask batch.
    const itemKey = pouch ? pouch.itemKey : ensureRecipeItemDef(chosen.recipeId, tier, keys); // One recipe per result.
    const batch = pouch ? 1 : batchCountFor(chosen.recipeId); // Base batch (see recipe.baseBatch), scaled by Empower Flasks/Healing & Cures.
    const previousCount = Math.max(0, Number(deps.inventory[itemKey]) || 0); // Existing bottles, so we account only for new ones that fit.
    deps.inventory[itemKey] = Math.min(window.InventoryStacks.MAX_TOTAL, previousCount + batch);
    if (!pouch) recordPotionAcquisition(itemKey, deps.inventory[itemKey] - previousCount, keys); // Exact brewed trio contributes its actual bottle count.
    const discovered = discoverRecipe(chosen.recipeId, 'brewed new recipe'); // One-time discovery XP.
    window.SkillSystem?.award?.('alchemy', window.SkillSystem?.XP_GAINS?.alchemyBrew || 8, 'brewed potion');
    window.HobunjiActivityEvents?.emit('potion_brewed', { itemKey, recipeId: chosen.recipeId });
    if (target && chosen.recipeId === target) window.SkillSystem?.award?.('alchemy', window.SkillSystem?.XP_GAINS?.alchemyTarget || 5, 'targeted recipe');
    const brewedItemDef = deps?.ITEM_DEFS?.[itemKey]; // Used to expose the actual stored flask colors in mobile-safe diagnostics.
    const flaskSprite = !pouch && RECIPE_DEFS[chosen.recipeId]?.useMode === 'throw' ? { spriteIcon: brewedItemDef?.spriteIcon || null, primaryColor: brewedItemDef?.spriteColor == null ? null : `#${flaskColorHex(brewedItemDef.spriteColor)}`, afflictColor: brewedItemDef?.spriteSecondaryColor == null ? null : `#${flaskColorHex(brewedItemDef.spriteSecondaryColor)}`, afflictKeys: [...(brewedItemDef?.alchemyFlaskAfflictKeys || [])], otherKeys: [...(brewedItemDef?.alchemyFlaskOtherKeys || [])], colorSource: brewedItemDef?.alchemyFlaskColorSource || null } : null; // Dev report for the special throwing-flask palette split.
    lastBrewDiagnostics = { keys, selectedQuality, preferredHighestQuality: !!options.preferBestQuality, outcomes, target, probability: target ? targetingProbability(targetLevel, outcomes, target) : null, chosenRecipeId: chosen.recipeId, potencyTier: tier, batch, flaskSprite, everyIngredientContributes: outcomes.every(outcome => outcome.assignments.every(a => Object.values(a.contributes).every(list => list.length))) }; // Dev report.
    document.dispatchEvent(new CustomEvent('hobunji-alchemy-change', { detail: { type: 'brew', recipeId: chosen.recipeId, itemKey } }));
    return { ok: true, message: `⚗️ Brewed ${batch > 1 ? `${batch}× ` : ''}${pouch ? `something rare: ${pouch.label}` : RECIPE_DEFS[chosen.recipeId].label}${discovered ? ' — new reaction discovered!' : ''}`, consumed: keys, recipeId: chosen.recipeId, itemKey, potencyTier: tier, batch, outcomes };
  }
  let campfireBrewing = false; // Set while the Alchemy panel was opened via the Herbalist campfire flow.
  function setCampfireBrewing(active) { campfireBrewing = !!active; }
  function herbalistPrecisionFraction() {
    const rank = window.PerkSystem?.rank('alchemy', 'herbalist') || 0;
    return Math.max(0, Math.min(1, rank * 0.2)); // Rank 1-5 = 20%-100% of normal precision.
  }
  function brew() {
    const brewOptions = campfireBrewing ? { targetAlchemyLevel: alchemyLevel() * herbalistPrecisionFraction() } : {};
    const favorite = favoriteRecipes.find(entry => entry.id === activeFavoriteId); // Saved assemblies always choose the best available quality at brew time.
    if (favorite && favoriteId(selectedReagents, targetedRecipeId) === activeFavoriteId) brewOptions.preferBestQuality = true;
    const result = brewFrom(selectedReagents, brewOptions);
    if (result.ok) {
      // Keep the same three reagents ready for another batch, dropping only exhausted stacks.
      selectedReagents = selectedReagents.filter(key => (deps?.inventory?.[key] || 0) > 0);
      // A missing reagent invalidates the previous target until a complete reaction is selected again.
      if (targetedRecipeId && !enumerateRecipes(selectedReagents).some(outcome => outcome.recipeId === targetedRecipeId)) targetedRecipeId = null;
    }
    deps?.refreshItemScroll?.();
    return result;
  } // Existing table adapter; also used by the campfire Herbalist flow via setCampfireBrewing.
  function playerEntity() { return deps?.getPlayer?.() || window.Combat?.deps?.player || null; }
  function addTimedEffect(definition, factor, tier = 0) {
    const now = performance.now() / 1000; // Absolute runtime expiry basis.
    const durationPerkRank = window.PerkSystem?.rank('alchemy', 'increasePotionDuration') || 0; // Increase Potion Duration perk.
    const durationS = (definition.durationS || ELEMENT_DURATION_S[definition.traits?.magnetism] || 60) * (1 + durationPerkRank * 0.15); // Shared elemental duration.
    const effect = { recipeId: definition.id, key: definition.id, label: definition.label, icon: definition.icon, kind: 'boon', stat: definition.stat, secondaryStat: definition.secondaryStat, magnitude: (Number(definition.magnitude) || 0) * factor, durationS, expiresAt: now + durationS, potencyTier: tier }; // HUD/query payload.
    const existing = activeEffects.find(entry => entry.recipeId === definition.id); // Refresh same buff.
    if (existing) Object.assign(existing, effect); else activeEffects.push(effect);
    window.EffectBuffBar?.refresh(true);
  }
  function applyRecipeToEntity(recipeId, factor = 1, entity = playerEntity(), options = {}) {
    const definition = RECIPE_DEFS[recipeId]; // Authoritative effect record.
    if (!definition || !entity || !(factor > 0)) return { ok: false, message: 'That alchemical reaction cannot be applied.' };
    if (options.skipEmpower !== true) factor *= empowerFactor(definition); // Player-made effects keep perk scaling; NPC/environment flask hits can explicitly bypass the player's perk.
    const amount = (Number(definition.amount) || 0) * factor; // Instant magnitude.
    if (definition.application === 'restoreHealth') {
      if (window.ResourceSystem?.applyHealthRecovery && Number(entity?.health) > 0) window.ResourceSystem.applyHealthRecovery(entity, amount); // Living actors respect Berserker's Bargain and central healing modifiers.
      else entity.health = Math.min(window.ResourceSystem?.getEffectiveMax?.(entity, 'health') ?? entity.maxHealth, (Number(entity.health) || 0) + amount); // Preserve the original zero-Health/restorative-preview behavior; the central recovery API intentionally refuses to resurrect a dead actor.
    }
    else if (definition.application === 'restoreStamina') {
      window.ResourceSystem?.restoreStamina?.(entity, amount, {
        exhaustionAmount: (Number(definition.exhaustionAmount) || 0) * factor,
      });
    } else if (definition.application === 'restoreFooting') entity.footing = Math.min(window.ResourceSystem?.getEffectiveMax?.(entity, 'footing') ?? entity.maxFooting, (Number(entity.footing) || 0) + amount);
    else if (definition.application === 'cleanseFamily') window.ResourceSystem?.removeAfflictionsByFamily?.(entity, definition.family, amount);
    else if (definition.application === 'cleanseTag') window.ResourceSystem?.removeAfflictionsByTag?.(entity, definition.tag, amount);
    else if (definition.application === 'affliction' || definition.application === 'groundFire') {
      const id = definition.application === 'groundFire' ? 'burningHealth' : definition.afflictionId; // Instant splash; ground fire also persists in the world.
      const resource = window.ResourceSystem;
      const impactOpts = { environmental: true, responsibleActor: Object.hasOwn(options,'responsibleActor') ? options.responsibleActor : options.killCreditAttacker ?? null, killCreditAttacker: options.killCreditAttacker, damageSource: 'flask' }; // Keep combat responsibility independent of rewards.
      let added; // Actual accepted buildup for the impact popup, after resistance and caps.
      if (!options.skipEmpower && options.killCreditAttacker && resource?.addAttackAffliction) added = resource.addAttackAffliction(entity, id, amount, impactOpts); // Retain the existing player splash path.
      else {
        added = resource?.addAffliction?.(entity, id, amount); // Preserve the NPC splash's existing magnitude rules.
        if (resource?.AFFLICTIONS?.[id]?.family && resource.AFFLICTIONS[id].family !== 'enhanced') resource.recordCombatImpact?.(entity, impactOpts, added);
        if (added > 0 && (resource?.AFFLICTIONS?.[id]?.family === 'damage' || resource?.AFFLICTIONS?.[id]?.tags?.includes('poison') || ['entrancedHealth','bruisedHealth','frostbittenStamina'].includes(id))) window.PlayerDowned?.recordDamageContribution?.(entity, impactOpts, added);
      }
      // Alchemical buildup is not a weapon hit: present its actual delta without changing combat attribution or modifiers.
      if (options.splash && added > 0) {
        const popup = window.WorldPopupText; // Shared combat text, local ownership and visible target rules.
        if (popup?.isLocalCombatSource?.(impactOpts.responsibleActor)) popup.showCombatEffect?.(entity, id, added, true, 'flask');
      }
    }
    else if (definition.application === 'buff') addTimedEffect(definition, factor, options.potencyTier || 0);
    else if (definition.application === 'narcotic') {
      addTimedEffect(definition, factor, options.potencyTier || 0);
      if (definition.drawback.type === 'footing') window.ResourceSystem?.spendFooting?.(entity, definition.drawback.amount * factor, definition.label);
      else window.ResourceSystem?.addAffliction?.(entity, definition.drawback.id, definition.drawback.amount * factor);
    } else return { ok: false, message: 'This recipe must be administered to livestock.' };
    window.ResourceSystem?.enforceCaps?.(entity);
    return { ok: true, message: `${definition.icon} ${definition.label} applied.`, recipeId, amount };
  }
  function consumeRawReagent(key, entity = playerEntity()) {
    const definition = REAGENT_DEFS[key]; // Raw stack identity.
    const native = nativeRecipeForReagent(key); // Native visible trio.
    if (!definition || !native || (deps?.inventory?.[key] || 0) < 1) return { ok: false, message: 'No reagent to eat.' };
    deps.inventory[key]--; deps.clampInventoryStack?.(key);
    const result = applyRecipeToEntity(native.id, RAW_POTENCY_FACTOR, entity, { raw: true, potencyTier: 0 }); // Harmful Afflict stays harmful.
    discoverRecipe(native.id, 'ate native reagent'); deps?.refreshItemScroll?.(); deps?.saveMemberWorldData?.();
    return { ...result, raw: true, potencyFactor: RAW_POTENCY_FACTOR, message: `${definition.icon} Ate ${definition.label}: a weak ${native.label} reaction.` };
  }
  function potionTolerance(entity) {
    return window.ResourceSystem?.getTimedDebuff?.(entity, POTION_TOLERANCE_ID) || null;
  }
  function addPotionTolerance(entity) {
    window.ResourceSystem?.applyTimedDebuff?.(entity, POTION_TOLERANCE_ID, POTION_TOLERANCE_DURATION_S, { source: 'alchemy' });
    window.EffectBuffBar?.refresh(true);
  }
  function drinkPotion(itemKey, entity = playerEntity()) {
    const payload = POTION_ITEMS[itemKey] || parseBrewedItemKey(itemKey) || getPotionEffectsFromKey(itemKey); // Modern/legacy stack payload.
    if (!payload || !entity || (deps?.inventory?.[itemKey] || 0) < 1) return { ok: false, message: 'No potion to drink.' };
    const efficacy = window.ResourceSystem?.timedDebuffModifier?.(entity, 'potionEfficacy') ?? 1; // Only pre-existing stacks affect this drink.
    if (payload.recipeId) {
      const definition = RECIPE_DEFS[payload.recipeId]; // Explicit use mode.
      if (definition.useMode !== 'drink') return { ok: false, message: definition.useMode === 'throw' ? 'That is a throwing flask.' : definition.useMode === 'gift' ? 'Gift that perfume to your spouse.' : 'That must be administered to livestock.' };
      const result = applyRecipeToEntity(payload.recipeId, potencyMultiplier(payload.potencyTier) * efficacy, entity, { potencyTier: payload.potencyTier });
      if (!result.ok) return result;
      deps.inventory[itemKey]--; deps.clampInventoryStack?.(itemKey);
      syncPotionStack(itemKey); // Consumption can change which recipe forms the majority.
      addPotionTolerance(entity); // Only a successfully consumed potion adds a stack.
      return { ok: true, message: `${definition.icon} Drank ${definition.label}.`, recipeId: payload.recipeId };
    }
    deps.inventory[itemKey]--; deps.clampInventoryStack?.(itemKey); // Preserve legacy item rather than delete on migration.
    if (payload.legacyEffects?.includes('speed')) addTimedEffect({ id: `legacy-${itemKey}`, label: 'Legacy Speed', icon: '🏃', stat: 'movementSpeed', magnitude: 0.25, durationS: 60 }, efficacy, 0);
    addPotionTolerance(entity);
    return { ok: true, message: `🧪 Drank preserved legacy potion (${payload.legacyEffects?.join(', ') || 'unknown effect'}).` };
  }

  const RESOURCE_KISS_STATS = new Set(['healthRegen', 'staminaRegen', 'footingRegen', 'maxFooting', 'maxStamina']); // ResourceSystem already owns these kiss channels; never count them twice through potion multipliers.
  function isResourceKissStat(stat) { return RESOURCE_KISS_STATS.has(stat); } // Shared with RomanceSystem's single-player ResourceSystem provider.
  function statMagnitude(stat) {
    const now = performance.now() / 1000; // Real alchemy potions keep their existing wall-clock lifetime.
    const potionMagnitude = activeEffects.filter(effect => effect.expiresAt > now && (effect.stat === stat || effect.secondaryStat === stat)).reduce((sum, effect) => sum + effect.magnitude * (window.DevotionRestBuffs?.potionStackScale?.(effect) ?? 1), 0); // Existing potion stacks remain unchanged.
    const perfume = !isResourceKissStat(stat) ? window.RomanceSystem?.activeKissPerfumeEffect?.() : null; // Perfume uses the existing alchemy getter for non-resource buffs only, never a second fake potion timer.
    return potionMagnitude + (perfume?.stat === stat ? perfume.magnitude : 0); // Keeps alchemy Strength/Fury/Speed/etc. consumers and existing HUD formulas authoritative.
  }
  function recipeMagnitude(recipeId) { const now = performance.now() / 1000; return activeEffects.filter(effect => effect.expiresAt > now && effect.recipeId === recipeId).reduce((sum, effect) => sum + effect.magnitude * (window.DevotionRestBuffs?.potionStackScale?.(effect) ?? 1), 0); } // Used by Strength's recipe-specific secondary effects while preserving stored potency.
  const getMovementSpeedMultiplier = () => 1 + statMagnitude('movementSpeed');
  const getSpeedMul = getMovementSpeedMultiplier;
  const getAttackSpeedMultiplier = () => 1 + statMagnitude('attackSpeed');
  const getOutgoingDamageMultiplier = () => 1 + statMagnitude('outgoingDamage');
  const getStaminaSpendMultiplier = () => Math.max(0.2, 1 - statMagnitude('staminaSpend'));
  const getHealthRegenMultiplier = () => 1 + statMagnitude('healthRegen');
  const getStaminaRegenMultiplier = () => 1 + statMagnitude('staminaRegen');
  const getMaxFootingMultiplier = () => 1 + statMagnitude('maxFooting');
  const getMaxStaminaMultiplier = () => 1 + statMagnitude('maxStamina');
  const getIncomingDamageAfflictionMultiplier = () => Math.max(0.15, 1 - statMagnitude('incomingDamageAffliction'));
  const getPositiveFavorMultiplier = () => 1 + statMagnitude('positiveFavor');
  const getPerceptionMultiplier = () => 1 + statMagnitude('perception');
  const getFootingDamageMultiplier = () => 1 + statMagnitude('footingDamage') + recipeMagnitude('potionOfStrength') * STRENGTH_FOOTING_DAMAGE_RATIO;
  const getWorkSpeedMultiplier = () => 1 + recipeMagnitude('potionOfStrength') * STRENGTH_WORK_SPEED_RATIO;
  function serializeActiveEffects() {
    const now = performance.now() / 1000; // Existing wall-clock potion boons retain their original lifetime.
    const records = activeEffects.map(effect => ({ recipeId: effect.recipeId, remainingS: effect.expiresAt - now, magnitude: effect.magnitude, potencyTier: effect.potencyTier || 0 })).filter(effect => effect.remainingS > 0); // Existing save format remains an array.
    const tolerance = potionTolerance(playerEntity()); // Save the status once in the local character’s alchemy data.
    if (tolerance) records.push({ recipeId: POTION_TOLERANCE_ID, remainingS: tolerance.remainingS, stacks: tolerance.stacks });
    return records;
  }
  function restoreActiveEffects(saved) {
    activeEffects = [];
    const now = performance.now() / 1000; // New page clock.
    const legacyMap = { strength:'potionOfStrength', speed:'potionOfSpeed', perception:'potionOfPerception', vigor:'potionOfVigor', fortitude:'potionOfPoise' }; // Honest legacy mappings.
    const entity = playerEntity(); // Restoring a character replaces their previous tolerance instead of accumulating stacks.
    window.ResourceSystem?.clearTimedDebuff?.(entity, POTION_TOLERANCE_ID);
    const records = Array.isArray(saved) ? saved : []; // Older or malformed character data must not interrupt loading.
    const tolerance = records.find(record => record?.recipeId === POTION_TOLERANCE_ID); // Optional in older saves.
    if (Number.isFinite(tolerance?.remainingS) && tolerance.remainingS > 0 && Number.isSafeInteger(tolerance.stacks) && tolerance.stacks > 0) {
      window.ResourceSystem?.applyTimedDebuff?.(entity, POTION_TOLERANCE_ID, Math.min(POTION_TOLERANCE_DURATION_S, tolerance.remainingS), { stacks: tolerance.stacks, source: 'alchemy' });
    }
    records.forEach(record => {
      if (!record || typeof record !== 'object') return;
      const definition = RECIPE_DEFS[record.recipeId || record.key] || RECIPE_DEFS[legacyMap[record.key]]; // Resolve old potion identifiers as before.
      const remainingS = Number(record.remainingS); // Reject non-finite saved lifetimes instead of creating permanent effects.
      if (!definition || !Number.isFinite(remainingS) || !(remainingS > 0) || !['buff','narcotic'].includes(definition.application)) return;
      const tier = Math.max(0, Math.min(4, Number(record.potencyTier) || 0)); // Preserve authored potency tiers.
      const savedMagnitude = record.magnitude == null ? NaN : Number(record.magnitude); // A zero magnitude is valid for extremely diminished potions, not a request to restore full strength.
      const magnitude = Number.isFinite(savedMagnitude) ? savedMagnitude : definition.magnitude * potencyMultiplier(tier);
      activeEffects.push({ recipeId: definition.id, key: definition.id, label: definition.label, icon: definition.icon, kind: 'boon', stat: definition.stat, secondaryStat: definition.secondaryStat, magnitude, durationS: definition.durationS, expiresAt: now + remainingS, potencyTier: tier });
    });
    window.EffectBuffBar?.refresh(true);
  }
  function contextSignature() {
    const entity = playerEntity(); // Thresholded to avoid DOM churn during per-frame regeneration.
    const totals = afflictionTotals(entity);
    const resourceBuckets = ['health','stamina','footing'].map(key => Math.floor((Number(entity?.[key]) || 0) / 5));
    const afflictionBuckets = [...Object.values(totals.families), ...Object.values(totals.tags)].map(value => Math.floor(value / 5));
    const inventoryState = ownedRecipeItems().map(entry => `${entry.itemKey}:${entry.count}`).sort();
    return JSON.stringify([resourceBuckets, afflictionBuckets, inventoryState, activeEffects.map(effect => effect.recipeId).sort(), !!deps?.getInCombat?.()]);
  }
  let _lastContextCheckAt = 0; // contextSignature() walks the whole inventory and JSON.stringifies it — too costly to run at 60fps unthrottled.
  const CONTEXT_CHECK_INTERVAL_S = 0.25; // Bucketed to /5 already, so a quarter-second staleness here is imperceptible.
  function update() {
    const now = performance.now() / 1000; // Shared active-effect clock.
    const before = activeEffects.length; // Used to refresh the shared buff bar only on expiry.
    let anyExpired = false; // Scan first so the common no-expiry frame allocates no filtered array.
    for (let i = 0; i < activeEffects.length; i++) { if (!(activeEffects[i].expiresAt > now)) { anyExpired = true; break; } }
    if (anyExpired) activeEffects = activeEffects.filter(effect => effect.expiresAt > now);
    const expired = before !== activeEffects.length;
    if (expired) window.EffectBuffBar?.refresh(true);
    // An expiry always forces an immediate re-check (rare, and the recipeId
    // list inside the signature just changed); otherwise poll on a throttle.
    if (!expired && now - _lastContextCheckAt < CONTEXT_CHECK_INTERVAL_S) return;
    _lastContextCheckAt = now;
    const signature = contextSignature();
    if (signature !== lastContextSignature) {
      lastContextSignature = signature;
      document.dispatchEvent(new CustomEvent('hobunji-alchemy-change', { detail: { type: expired ? 'buff-expired' : 'context' } }));
    }
  }
  function ownedRecipeItems(filter = () => true) { return Object.keys(deps?.inventory || {}).map(itemKey => ({ itemKey, count: deps.inventory[itemKey] || 0, payload: POTION_ITEMS[itemKey] || parseBrewedItemKey(itemKey) })).filter(entry => entry.count > 0 && entry.payload?.recipeId && filter(RECIPE_DEFS[entry.payload.recipeId], entry)); } // Inventory query.
  function afflictionTotals(entity = playerEntity()) {
    const families = Object.fromEntries(FAMILY_ORDER.map(family => [family, window.ResourceSystem?.afflictionTotalByFamily?.(entity, family) || 0])); // Family totals.
    const tags = { toxin: window.ResourceSystem?.afflictionTotalByTag?.(entity, 'toxin') || 0, alcohol: window.ResourceSystem?.afflictionTotalByTag?.(entity, 'alcohol') || 0 }; // Independent tag totals.
    return { families, tags };
  }
  function restorativeScore(definition, entity = playerEntity()) {
    if (!definition || definition.useMode !== 'drink' || definition.traits.drive !== 'restore' || !entity) return 0;
    const totals = afflictionTotals(entity); // Overlap-aware state.
    if (definition.application === 'restoreHealth') { const missing = Math.max(0, entity.maxHealth - entity.health); return missing * (entity.health <= entity.maxHealth * .3 ? 2.2 : 1); }
    if (definition.application === 'restoreStamina') return Math.max(0, entity.maxStamina - entity.stamina) + (entity.exhaustion?.active ? 65 : 0);
    if (definition.application === 'restoreFooting') return Math.max(0, entity.maxFooting - entity.footing);
    if (definition.application === 'cleanseFamily') return totals.families[definition.family] || 0;
    if (definition.application === 'cleanseTag') return (totals.tags[definition.tag] || 0) * 1.15;
    return 0;
  }
  function contextualRestoratives(entity = playerEntity()) { return ownedRecipeItems(definition => definition.traits.drive === 'restore' && definition.useMode === 'drink').map(entry => ({ ...entry, recipe: RECIPE_DEFS[entry.payload.recipeId], score: restorativeScore(RECIPE_DEFS[entry.payload.recipeId], entity) })).filter(entry => entry.score > 0).sort((a,b) => b.score - a.score); }
  function cureCoverage(entity = playerEntity()) {
    const owned = ownedRecipeItems(definition => definition.traits.drive === 'restore'); // Coverage even when healthy.
    const totals = afflictionTotals(entity); // Current emphasis.
    return Object.fromEntries(FAMILY_ORDER.map(family => { const remedies = owned.filter(entry => { const definition = RECIPE_DEFS[entry.payload.recipeId]; return definition.family === family || (definition.tag && window.ResourceSystem?.afflictionIdsByFamily?.(family)?.some(id => window.ResourceSystem?.afflictionHasTag?.(id, definition.tag))); }); return [family, { owned: remedies.length > 0, activeAmount: totals.families[family] || 0, urgentMissing: (totals.families[family] || 0) > 0 && !remedies.length }]; }));
  }
  function potionCategoryState(entity = playerEntity()) {
    const missingHealth = Math.max(0, (entity?.maxHealth || 0) - (entity?.health || 0)); // Healing state.
    const healing = ownedRecipeItems(definition => definition.application === 'restoreHealth'); // Owned healing.
    const buffs = ownedRecipeItems(definition => definition.useMode === 'drink' && ['buff','narcotic'].includes(definition.application) && definition.traits.drive !== 'restore'); // Owned buffs.
    const usefulBuffs = buffs.filter(entry => !activeEffects.some(effect => effect.recipeId === entry.payload.recipeId)); // Inactive first.
    const flasks = ownedRecipeItems(definition => definition.useMode === 'throw'); // All owned flasks.
    const cures = contextualRestoratives(entity).filter(entry => ['cleanseFamily','cleanseTag'].includes(entry.recipe.application)); // Useful current cures.
    return { inCombat:!!deps?.getInCombat?.(), healing:{needed:missingHealth>0,owned:healing.length>0,usefulItems:missingHealth>0?healing:[],urgentMissing:missingHealth>0&&!healing.length}, cures:{needed:cures.length>0,usefulItems:cures,coverage:cureCoverage(entity)}, buffs:{owned:buffs.length>0,usefulItems:usefulBuffs,items:[...usefulBuffs,...buffs.filter(entry=>!usefulBuffs.includes(entry))]}, flasks:{owned:flasks.length>0,items:flasks}, recommendation:contextualRestoratives(entity)[0]||null };
  }

  function favoriteId(keys, targetId = null) {
    return [...keys].sort().join('|') + '::' + (targetId || 'any'); // Order-independent source identity plus intentional recipe.
  }
  function serializeFavorites() {
    return favoriteRecipes.map(entry => ({ keys: [...entry.keys], targetRecipeId: entry.targetRecipeId }));
  }
  function restoreFavorites(saved) {
    favoriteRecipes = (Array.isArray(saved) ? saved : []).filter(entry =>
      Array.isArray(entry?.keys) && entry.keys.length === MAX_REAGENTS
      && new Set(entry.keys).size === MAX_REAGENTS
      && entry.keys.every(key => REAGENT_DEFS[key])
      && (!entry.targetRecipeId || RECIPE_DEFS[entry.targetRecipeId])
      && enumerateRecipes(entry.keys).some(outcome => !entry.targetRecipeId || outcome.recipeId === entry.targetRecipeId)
    ).map(entry => ({
      keys: [...entry.keys],
      targetRecipeId: entry.targetRecipeId || null,
      id: favoriteId(entry.keys, entry.targetRecipeId),
    })); // Ignore malformed/stale favorite inputs without breaking a character load.
    activeFavoriteId = null;
  }
  function toggleFavorite() {
    if (selectedReagents.length !== MAX_REAGENTS || !enumerateRecipes(selectedReagents).length) return false;
    const id = favoriteId(selectedReagents, targetedRecipeId); // Quality is deliberately not part of a saved recipe.
    const index = favoriteRecipes.findIndex(entry => entry.id === id);
    if (index >= 0) {
      favoriteRecipes.splice(index, 1);
      if (activeFavoriteId === id) activeFavoriteId = null;
    } else {
      favoriteRecipes.push({ id, keys: [...selectedReagents], targetRecipeId: targetedRecipeId });
      activeFavoriteId = id;
    }
    deps?.saveMemberWorldData?.();
    renderPanel();
    return true;
  }
  function loadFavorite(id) {
    const favorite = favoriteRecipes.find(entry => entry.id === id);
    if (!favorite) return false;
    if (favorite.keys.some(key => (deps?.inventory?.[key] || 0) < 1)) {
      deps?.showToast?.('Some reagents for that favorite are missing.', false);
      return false;
    }
    selectedReagents = [...favorite.keys];
    targetedRecipeId = favorite.targetRecipeId && discoveredRecipes.has(favorite.targetRecipeId) ? favorite.targetRecipeId : null;
    activeFavoriteId = id;
    renderPanel();
    return true;
  }

  function toggleReagent(key) { activeFavoriteId = null; const index = selectedReagents.indexOf(key); if (index >= 0) selectedReagents.splice(index, 1); else if (selectedReagents.length < MAX_REAGENTS && (!selectedReagents.length || canAddReagent(selectedReagents, key))) selectedReagents.push(key); if (targetedRecipeId && !enumerateRecipes(selectedReagents).some(outcome => outcome.recipeId === targetedRecipeId)) targetedRecipeId = null; renderPanel(); } // Existing table selection.
  function renderPanel() {
    const list = document.getElementById('alchemyReagentList'); // Existing reagent list.
    const selectedHost = document.getElementById('alchemySelectedStrip'); // Existing selection strip.
    const preview = document.getElementById('alchemyEffectPreview'); // Existing reaction preview.
    if (!list) return;
    selectedReagents = selectedReagents.filter(key => (deps?.inventory?.[key] || 0) > 0);
    if (targetedRecipeId && !enumerateRecipes(selectedReagents).some(outcome => outcome.recipeId === targetedRecipeId)) targetedRecipeId = null; // Inventory may change while this panel is open.
    const held = Object.keys(REAGENT_DEFS).filter(key => (deps?.inventory?.[key] || 0) > 0); // Owned rows.
    list.innerHTML = '';
    held.forEach(key => { const definition = REAGENT_DEFS[key]; const selected = selectedReagents.includes(key); const compatible = selected || !selectedReagents.length || canAddReagent(selectedReagents, key); const row = document.createElement('div'); row.className = `shop-row alch-reagent-row${selected?' selected':''}${compatible?'':' incompatible'}`; row.innerHTML = `<div class="sh-icon">${definition.icon}</div><div class="sh-info"><div class="sh-name">${definition.label} <span class="alch-count">×${deps.inventory[key]}</span></div><div class="alch-effects"><span class="alch-effect humour">${definition.traits.humour}</span><span class="alch-effect drive">${definition.traits.drive}</span><span class="alch-effect magnetism">${definition.traits.magnetism}</span></div></div><button class="shop-buy-btn" data-act="toggle" ${compatible?'':'disabled'}>${selected?'Selected':compatible?'Select':'Incompatible'}</button>`; row.querySelector('[data-act="toggle"]')?.addEventListener('click', () => toggleReagent(key)); list.appendChild(row); });
    if (!held.length) list.innerHTML = '<div class="delivery-row"><span class="dr-icon">🌿</span><span class="dr-name">No reagents in your bag.</span></div>';
    if (selectedHost) selectedHost.innerHTML = selectedReagents.length ? selectedReagents.map(key => `<span class="alch-selected-chip">${REAGENT_DEFS[key].icon} ${REAGENT_DEFS[key].label}</span>`).join('') : '<span class="alch-empty-hint">Select exactly 3 reagents.</span>';
    const outcomes = enumerateRecipes(selectedReagents); // Same exact brew results.
    if (preview) preview.innerHTML = selectedReagents.length < MAX_REAGENTS ? '<div class="alch-empty-hint">Choose 3 ingredients to reveal possible reactions.</div>' : !outcomes.length ? '<div class="alch-empty-hint">No valid mixed-source reaction.</div>' : `<div class="alch-reaction-count">${outcomes.length} possible reaction${outcomes.length===1?'':'s'}</div>` + outcomes.map(outcome => discoveredRecipes.has(outcome.recipeId) ? `<button type="button" class="alch-target${targetedRecipeId===outcome.recipeId?' selected':''}" data-recipe="${outcome.recipeId}">${outcome.recipe.icon} ${outcome.recipe.label}<small>${outcome.recipe.traits.humour} · ${outcome.recipe.traits.drive} · ${outcome.recipe.traits.magnetism}</small></button>` : '<div class="alch-unknown-reaction">❓ Unknown reaction</div>').join('') + (targetedRecipeId ? `<div class="alch-target-chance">Target chance: ${Math.round(targetingProbability(alchemyLevel(), outcomes, targetedRecipeId)*100)}%</div>` : '');
    preview?.querySelectorAll('[data-recipe]').forEach(button => button.addEventListener('click', () => setTargetRecipe(button.dataset.recipe === targetedRecipeId ? null : button.dataset.recipe)));
    const brewButton = document.getElementById('alchemyBrewBtn'); // Existing Brew control.
    if (brewButton) brewButton.disabled = !outcomes.length;
    const favoritesHost = document.getElementById('alchemyFavorites'); // Uses the existing Alchemy Table panel instead of opening another station modal.
    if (favoritesHost) {
      const selectedId = favoriteId(selectedReagents, targetedRecipeId);
      const alreadySaved = favoriteRecipes.some(entry => entry.id === selectedId);
      const labels = key => REAGENT_DEFS[key]?.label || key;
      const rows = favoriteRecipes.map(entry => {
        const missing = entry.keys.some(key => (deps?.inventory?.[key] || 0) < 1);
        const name = entry.keys.map(labels).join(' · ');
        const target = entry.targetRecipeId ? ' → ' + (RECIPE_DEFS[entry.targetRecipeId]?.label || entry.targetRecipeId) : '';
        return `<div class="alch-favorite-row"><button type="button" data-alch-load="${entry.id}" ${missing ? 'disabled' : ''}>${activeFavoriteId === entry.id ? '★' : '☆'} ${name}${target}<small>${missing ? 'Missing reagents' : 'Use highest-quality stock'}</small></button><button type="button" data-alch-remove="${entry.id}" aria-label="Remove saved alchemy recipe">×</button></div>`;
      }).join('');
      favoritesHost.innerHTML = `<div class="alch-favorite-title">★ Saved combinations</div>${rows || '<p class="alch-empty-hint">No saved combinations yet.</p>'}<button type="button" class="shop-buy-btn" data-alch-favorite ${outcomes.length && selectedReagents.length === MAX_REAGENTS ? '' : 'disabled'}>${alreadySaved ? '★ Unfavorite current combination' : '☆ Favorite current combination'}</button>`;
      favoritesHost.querySelector('[data-alch-favorite]')?.addEventListener('click', toggleFavorite);
      favoritesHost.querySelectorAll('[data-alch-load]').forEach(button => button.addEventListener('click', () => loadFavorite(button.dataset.alchLoad)));
      favoritesHost.querySelectorAll('[data-alch-remove]').forEach(button => button.addEventListener('click', () => {
        favoriteRecipes = favoriteRecipes.filter(entry => entry.id !== button.dataset.alchRemove);
        if (activeFavoriteId === button.dataset.alchRemove) activeFavoriteId = null;
        deps?.saveMemberWorldData?.();
        renderPanel();
      }));
    }
    const diagnostics = document.getElementById('alchemyDiagnostics'); // Mobile-visible dev area.
    if (diagnostics) diagnostics.textContent = diagnosticsText();
  }
  function diagnosticsSnapshot() {
    const outcomes = enumerateRecipes(selectedReagents); // Live exact assignments.
    const entity = playerEntity(); // Live player state.
    const skillSnapshot = window.SkillSystem?.snapshot?.(false); // Read-only Alchemy XP source for mobile-visible diagnostics.
    const selectedKey = deps?.getSelectedItemKey?.() || null; // Current held/selected item.
    const flaskPayload = parseBrewedItemKey(selectedKey); // Current alchemy payload.
    const flaskDefinition = flaskPayload && RECIPE_DEFS[flaskPayload.recipeId]; // Current flask recipe.
    const potionStacks = Object.keys(deps?.inventory || {}).filter(key => parseBrewedItemKey(key)).map(key => potionStackDiagnostics(key)); // Mobile Alchemy diagnostics show every ingredient group and its visible majority.
    return { potionStacks, alchemy:{level:alchemyLevel(),xp:skillSnapshot?.experience?.alchemy||0}, favoriteCount:favoriteRecipes.length, activeFavoriteId, selectedReagents:selectedReagents.map(key=>({key,traits:REAGENT_DEFS[key]?.traits})), repeatBrewReady:selectedReagents.length===MAX_REAGENTS&&selectedReagents.every(key=>(deps?.inventory?.[key]||0)>0)&&outcomes.length>0, outcomes:outcomes.map(outcome=>({recipeId:outcome.recipeId,assignments:outcome.assignments})), everyIngredientContributes:outcomes.every(outcome=>outcome.assignments.every(a=>Object.values(a.contributes).every(list=>list.length))), targetedRecipeId, targetingProbability:targetedRecipeId?targetingProbability(alchemyLevel(),outcomes,targetedRecipeId):null, outcomeWeights:Object.fromEntries(outcomes.map(outcome=>[outcome.recipeId,outcomeWeight(outcome)])), discoveredRecipeCount:discoveredRecipes.size, activeEffects:serializeActiveEffects(), afflictions:afflictionTotals(entity), contextualRecommendation:contextualRestoratives(entity)[0]?.recipeId||null, selectedFlask:flaskDefinition?.useMode==='throw'?{recipeId:flaskDefinition.id,basePotency:flaskDefinition.amount,splashRadius:flaskDefinition.splashRadius}:null, projectile:window.AlchemyFlasks?.diagnostics?.()||null, lastBrew:lastBrewDiagnostics };
  }
  function diagnosticsText() { return JSON.stringify(diagnosticsSnapshot(), null, 2); }
  window._doBrewPotion = () => { const result = brew(); deps?.showToast?.(result.message, result.ok !== false); renderPanel(); if (result.ok) deps?.saveMemberWorldData?.(); };

  window.AlchemySystem = {
    TRAIT_CATEGORIES,HUMOURS,DRIVES,MAGNETISMS,ELEMENT_DURATION_S,RAW_POTENCY_FACTOR,POTENCY_TIER_MULTIPLIERS,DEFAULT_SPLASH_RADIUS_TILES,FAMILY_ORDER,
    RECIPE_DEFS,RECIPE_BY_TRAITS,REAGENT_DEFS,STANDARD_RECIPE_INGREDIENTS,standardRecipeFor,recipeSpriteColor,POTION_ITEMS,
    init,reagentsForZone,validateTraits,nativeRecipeForReagent,enumerateRecipes,canCompleteSelection,canAddReagent,outcomeWeight,weightedOutcome,targetingProbability,potencyTierForLevel,potencyMultiplier,empowerFactor,setTargetRecipe,chooseOutcome,
    brewFrom,brew,setCampfireBrewing,herbalistPrecisionFraction,batchCountFor,discoverRecipe,isRecipeKnown,discoveryCount,serializeKnownRecipes,restoreKnownRecipes,serializeKnownEffects,restoreKnownEffects,
    serializeFavorites,restoreFavorites,loadFavorite,toggleFavorite,
    openAmmoPouch,pickAmmoPouch,AMMO_POUCHES,itemKeyForRecipe,parseBrewedItemKey,getPerfumeEffect,perfumeFromItemKey,isResourceKissStat,throwingFlaskColors,ensureRecipeItemDef,recordPotionAcquisition,syncPotionStack,movePotionProvenance,reconcilePotionContainer,serializePotionBatches,restorePotionBatches,potionStackDiagnostics,recipeScrollKey,ensureRecipeScrollItemDef,readRecipeItem,ensurePotionItemDef,getPotionEffectsFromKey,migrateLegacyPotionInventory,consumeRawReagent,drinkPotion,consumeBrewedItem:drinkPotion,applyRecipeToEntity,
    serializeActiveEffects,restoreActiveEffects,update,getActiveStatMagnitude:statMagnitude,getMovementSpeedMultiplier,getSpeedMul,getAttackSpeedMultiplier,getOutgoingDamageMultiplier,getStaminaSpendMultiplier,getHealthRegenMultiplier,getStaminaRegenMultiplier,getMaxFootingMultiplier,getMaxStaminaMultiplier,getIncomingDamageAfflictionMultiplier,getPositiveFavorMultiplier,getPerceptionMultiplier,getFootingDamageMultiplier,getWorkSpeedMultiplier,
    afflictionTotals,restorativeScore,contextualRestoratives,cureCoverage,potionCategoryState,toggleReagent,renderPanel,diagnosticsSnapshot,diagnosticsText,
    get selectedReagents(){return [...selectedReagents];}, get targetedRecipeId(){return targetedRecipeId;}, get activeEffects(){return activeEffects.map(effect=>({...effect}));},
  };
})();
