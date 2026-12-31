// Creature and exterior-zone data tables, extracted from game.js (first
// decoupling slice). Pure data: create() builds the tables once and returns the same
// instance thereafter, so registrations/mutations land on the one shared
// table exactly as on the inline game.js consts.
// NOTE: window.CREATURE_DB is deliberately NOT assigned here. Several
// modules read it and silently take label fallbacks today; wiring it up is
// a behavior change and should land as its own flagged fix.
(function () {
  'use strict';
  let built = null;
  function create(deps) {
    if (built) return built;
    const TILE = Number(deps?.TILE);
    if (!(TILE > 0)) throw new Error('CreatureZoneData.create needs deps.TILE');
      // Global creature database — companions (whistle-bound) and hostiles
      // (ambient-spawned) are both built from this table. Species sizes that
      // need live tuning are sourced from scratchbones-config.js rather than
      // being duplicated as literals in this database.
      const WILDLIFE_CREATURE_MODEL_WIDTHS = window.SCRATCHBONES_CONFIG?.game?.wildlife?.creatureModelWidths || {};
      // canClimb: default false — a creature without the tag can still enter
      // an incline (cliff wall) tile (no longer a hard block), just at
      // CLIMB_SPEED_MUL speed, same as a non-swimmer crossing water. canSwim:
      // default false — a creature without the tag can still enter a
      // river/stream tile (it's no longer a hard block), just at
      // SWIM_SPEED_MUL speed and unable to attack while in it. See
      // moveCreatureToward/isCreatureClimbing/isCreatureSwimming.
      const CREATURE_DB = {
        'dabinggi-hound': {
          knockbackResistance: 0.15, // Natural species resistance; independent of tier.
          label: 'Dabinggi-hound', hostile: false,
          maxHealth: 50, maxStamina: 40,
          moveSpeed: 165, chaseSpeed: 220,
          attackDamage: 10, attackRangePx: TILE * 0.9, attackHalfConeRad: 45 * Math.PI / 180,
          attackStaminaCost: 14, attackCooldownS: 1.1,
          attacks: ['pounce'],
          // Every named/generic attack this species has access to (Pounce,
          // the plain bite telegraph, guardCharge) is tagged through this one
          // field — see resource-system.js's applyDamage — so a tamed
          // dabinggi-hound's bite/pounce afflicts Poisoned Health instead of
          // the wolves' Bleeding/Wounded.
          attackTag: 'poison',
          // Companion AI-type this species uses when summoned as an active
          // companion (see COMPANION_AI_TYPES) — 'vigilantProtector' is
          // updateCompanions()'s existing follow/fight behavior.
          aiType: 'vigilantProtector',
          // Base sense range (tiles) for a nearby bandit camp or animal den
          // through cover/foliage — scaled by PERCEPTION_TILES_MULTIPLIER
          // for the real in-game range (see updateCompanionPerception /
          // _companionPerceptionRangePx). A hunting dog's nose beats a farm
          // bird's (see uumkaoii's own value below); species with no
          // perceptionTiles set fall back to DEFAULT_PERCEPTION_TILES.
          perceptionTiles: 10,
          canClimb: false, canSwim: false,
          modelWidth: 1.9, tint: 0xffffff,
          // Default Size for the personal stable's mount/companion/shoulder-
          // pet gating (see CREATURE_SIZE_CLASSES/stableEntryRole) — a rare
          // hereditary mutation can still shift an individual specimen's
          // genotype.sizeClass away from this species default on breeding.
          defaultSizeClass: 'medium',
          // How fast riding this species as a mount lets the player move
          // (px/s, same units as MOVE_SPEED — see activeMountSpeedMul).
          // Independent per species; every stable-able species currently
          // shares this same value, deliberately well above MOVE_SPEED (238).
          mountSpeed: 340,
          sprites: {
            idle: 'assets/creaturesprites/dabinggi-hound_idle.png',
            run: ['assets/creaturesprites/dabinggi-hound_run1.png', 'assets/creaturesprites/dabinggi-hound_run2.png'],
          },
          lootPool: 'creature_dabinggi-hound',
        },
        // Uumkao'ii as an active companion — a separate, continuous-movement
        // CREATURE_DB entry (not the tile-hopping farm-livestock system in
        // LIVESTOCK_FACTORIES/makeUumkaoiiAnimal) so a stabled Uumkao'ii can
        // be summoned via the same generic companion AI as the dabinggi-hound.
        // Routed to 'vigilantProtector' as a stand-in per design direction —
        // a gentler, dedicated AI type can replace this once one exists.
        // Uumkao'ii now uses a 641x451 idle/run canvas, not the legacy 1375x600 sheet.
        // The actual height/width ratio must survive all size-class scales.
        uumkaoii: {
          knockbackResistance: 0.65, // Natural species resistance; independent of tier.
          label: "Uumkao'ii", hostile: false,
          maxHealth: 40, maxStamina: 30,
          moveSpeed: 130, chaseSpeed: 165,
          attackDamage: 6, attackRangePx: TILE * 0.8, attackHalfConeRad: 45 * Math.PI / 180,
          attackStaminaCost: 12, attackCooldownS: 1.3,
          attacks: ['pounce'],
          attackTag: 'blunt', // a peaceable farm bird's bump/peck, not a real bite
          aiType: 'vigilantProtector',
          // See dabinggi-hound's matching comment — a farm bird's senses are
          // no match for a hound's nose.
          perceptionTiles: 5,
          canClimb: false, canSwim: false,
          modelWidth: 1.6, spriteAspect: 451 / 641, tint: 0xffffff, lungeHeightUnits: 0.08, // Real 641x451 Uumkao'ii art; prevents legacy horizontal stretch. // Nearly grounded; high aim should shed almost all travel.
          // See dabinggi-hound's matching comment — Uumkao'ii default large
          // (mount-eligible in the stable).
          defaultSizeClass: 'large',
          mountSpeed: 340,
          sprites: {
            idle: "assets/creaturesprites/uumkao'ii_idle.png",
            run: ["assets/creaturesprites/uumkao'ii_run1.png", "assets/creaturesprites/uumkao'ii_run2.png"],
          },
          lootPool: 'creature_uumkaoii',
        },
        // New creature art registered alongside Gar-wolf; biome ecology and rewards remain to be authored.
        nelk: {
          knockbackResistance: 0.35, // Natural species resistance; independent of tier.
          label: 'Nelk', hostile: false, diet: 'carnivore', liveBirth: false, // Prey selected by the food-web graph, not the old blanket role.
          aggroRangePx: TILE * 5, leashRangePx: TILE * 14,
          maxHealth: 42, maxStamina: 36, moveSpeed: 135, chaseSpeed: 195,
          attackDamage: 8, attackRangePx: TILE * 0.85, attackHalfConeRad: 42 * Math.PI / 180,
          attackStaminaCost: 12, attackCooldownS: 1.05,
          attacks: ['pounce'], attackTag: 'blunt', aiType: 'vigilantProtector',
          canClimb: true, canSwim: false, modelWidth: 0.89, spriteAspect: 525 / 800, tint: 0xffffff, // Width/aspect from the real 800x525 sprite: Large Nelk's opaque width is ~90% of a Large Voorg-Ass.
          defaultSizeClass: 'large', mountSpeed: 340, // Wild specimens roll the species default Size, so Nelk spawn Large.
          sprites: { idle: 'assets/creaturesprites/nelk_idle.png', run: ['assets/creaturesprites/nelk_run1.png', 'assets/creaturesprites/nelk_run2.png'] },
        },
        nazgraku: {
          knockbackResistance: 0.5, // Natural species resistance; independent of tier.
          label: 'Nazgraku', hostile: false, diet: 'herbivore', liveBirth: false,
          aggroRangePx: TILE * 3, leashRangePx: TILE * 8, // Food-site combat leash; no proactive aggression elsewhere.
          maxHealth: 52, maxStamina: 40, moveSpeed: 130, chaseSpeed: 185,
          attackDamage: 10, attackRangePx: TILE * 0.85, attackHalfConeRad: 42 * Math.PI / 180,
          attackStaminaCost: 12, attackCooldownS: 1.05,
          attacks: ['pounce'], attackTag: 'blunt', aiType: 'vigilantProtector',
          canClimb: false, canSwim: true, modelWidth: 1.21, spriteAspect: 378 / 900, tint: 0xffffff, // From the real 900x378 sprite: Large Nazgraku's opaque height is ~110% of a Large Voorg-Ass.
          defaultSizeClass: 'large', mountSpeed: 340,
          // Mounted animals deliberately use the regular whiskered sprites until rein deformation is designed.
          sprites: { idle: 'assets/creaturesprites/nazgraku_idle.png', run: ['assets/creaturesprites/nazgraku_run1.png', 'assets/creaturesprites/nazgraku_run2.png'] },
        },
        // Honeyfuzzle SWARM: one gameplay entity drawn as an instanced flock of
        // hummingbird-like members (js/honeyfuzzle-swarm.js). Hive-stump
        // dwellers hatched from fertile eggs; always Medium (companion role),
        // never a barn animal (needs a Honeyfuzzle House). `sprites` only
        // names the wing frames for UI/icon consumers — the swarm renderer owns
        // its own atlas and ignores idle/run switching.
        honeyfuzzle: {
          knockbackResistance: 0, // Natural species resistance; independent of tier.
          label: 'Honeyfuzzle Swarm', hostile: false, diet: 'herbivore', liveBirth: false, swarm: { members: 24, memberWidth: 0.26, hoverY: 0.12 },
          aggroRangePx: TILE * 3, leashRangePx: TILE * 8,
          maxHealth: 30, maxStamina: 30, moveSpeed: 150, chaseSpeed: 210,
          attackDamage: 5, attackRangePx: TILE * 0.8, attackHalfConeRad: 45 * Math.PI / 180,
          attackStaminaCost: 10, attackCooldownS: 1.2,
          attacks: ['swarm'], attackTag: 'poison', realAttackEvery: 1, aiType: 'vigilantProtector', perceptionTiles: 6,
          canClimb: true, canSwim: true, modelWidth: 1.5, spriteAspect: 0.5, tint: 0xffffff,
          defaultSizeClass: 'medium', fixedSizeClass: 'medium', mountSpeed: 340,
          sprites: { idle: 'assets/creaturesprites/honeyfuzzle_wings-mid.png', run: ['assets/creaturesprites/honeyfuzzle_wings-up.png', 'assets/creaturesprites/honeyfuzzle_wings-down.png'] },
        },
        'gar-wolf': {
          knockbackResistance: 0.15, // Natural species resistance; independent of tier.
          label: 'Gar-wolf', hostile: true, liveBirth: true,
          maxHealth: 38, maxStamina: 30,
          moveSpeed: 130, chaseSpeed: 195,
          attackDamage: 12, attackRangePx: TILE * 0.85, attackHalfConeRad: 42 * Math.PI / 180,
          attackStaminaCost: 12, attackCooldownS: 1.0,
          attacks: ['pounce'],
          // See dabinggi-hound's attackTag comment — gar-wolves bite/pounce
          // sharp, afflicting Bleeding Health + Wounded Stamina.
          attackTag: 'sharp',
          // Not tameable/stable-able yet, but expected to use this same
          // companion AI type long-term once that exists — see COMPANION_AI_TYPES.
          aiType: 'vigilantProtector',
          // Slottable AI behavior-stage cycle (see updateCreatureBehaviorStage):
          // try a Pounce for up to 7s (ends the moment one's attempted), then
          // (after the global ~2s backing-up stage) spend up to 11s circling
          // the target at range before cycling back to another Pounce attempt.
          behaviorStages: ['pounceAttempt', 'evasiveOrbit'],
          aggroRangePx: TILE * 6.2, leashRangePx: TILE * 9,
          canClimb: false, canSwim: false,
          modelWidth: 2.1, tint: 0xffffff,
          // See dabinggi-hound's matching comment.
          defaultSizeClass: 'medium',
          mountSpeed: 340,
          sprites: {
            idle: 'assets/creaturesprites/gar-wolf_idle.png',
            run: ['assets/creaturesprites/gar-wolf_run1.png', 'assets/creaturesprites/gar-wolf_run2.png'],
          },
          lootPool: 'creature_gar-wolf',
        },
        grehlr: {
          knockbackResistance: 0.45, // Natural species resistance; independent of tier.
          label: 'Grehlr', hostile: true, liveBirth: true,
          maxHealth: 52, maxStamina: 38, moveSpeed: 135, chaseSpeed: 205,
          attackDamage: 14, attackRangePx: TILE * 0.9, attackHalfConeRad: 44 * Math.PI / 180,
          attackStaminaCost: 13, attackCooldownS: 1.05,
          attacks: ['pounce'], attackTag: 'sharp', behaviorStages: ['pounceAttempt', 'evasiveOrbit'],
          aggroRangePx: TILE * 6.5, leashRangePx: TILE * 9,
          canClimb: true, canSwim: false, modelWidth: 2.2, spriteAspect: 2250 / 3000, tint: 0xffffff,
          // See dabinggi-hound's matching comment — Grehlr default large
          // (mount-eligible in the stable).
          defaultSizeClass: 'large',
          mountSpeed: 340,
          sprites: { idle: 'assets/creaturesprites/grehlr_idle.png', run: ['assets/creaturesprites/grehlr_run1.png', 'assets/creaturesprites/grehlr_run2.png'] },
          lootPool: 'creature_grehlr',
        },
        drenkirra: {
          knockbackResistance: 0, // Natural species resistance; independent of tier.
          label: 'Drenkirra', hostile: false, diet: 'herbivore', liveBirth: false,
          maxHealth: 44, maxStamina: 36, moveSpeed: 145, chaseSpeed: 210,
          attackDamage: 13, attackRangePx: TILE * 0.85, attackHalfConeRad: 43 * Math.PI / 180,
          attackStaminaCost: 12, attackCooldownS: 0.95,
          attacks: ['pounce'], attackTag: 'sharp', behaviorStages: ['pounceAttempt', 'evasiveOrbit'],
          aggroRangePx: TILE * 6, leashRangePx: TILE * 8.5,
          canClimb: false, canSwim: false, modelWidth: WILDLIFE_CREATURE_MODEL_WIDTHS.drenkirra, lungeHeightUnits: 2.4, spriteAspect: 523 / 831, tint: 0xffffff,
          // See dabinggi-hound's matching comment.
          defaultSizeClass: 'small',
          mountSpeed: 340,
          sprites: { idle: 'assets/creaturesprites/drenkirra_idle.png', run: ['assets/creaturesprites/drenkirra_run1.png', 'assets/creaturesprites/drenkirra_run2.png'] },
          lootPool: 'creature_drenkirra',
        },
        'gar-wolf-alpha': {
          knockbackResistance: 0.15, // Natural species resistance; independent of tier.
          label: 'Gar-wolf Alpha', hostile: true, liveBirth: true,
          maxHealth: 78, maxStamina: 46,
          moveSpeed: 140, chaseSpeed: 205,
          attackDamage: 18, attackRangePx: TILE * 0.95, attackHalfConeRad: 46 * Math.PI / 180,
          attackStaminaCost: 16, attackCooldownS: 1.0,
          attacks: ['pounce'],
          attackTag: 'sharp',
          behaviorStages: ['pounceAttempt', 'evasiveOrbit'],
          aggroRangePx: TILE * 7, leashRangePx: TILE * 10,
          canClimb: false, canSwim: false,
          modelWidth: 3.1, tint: 0xffb0a0,
          sprites: {
            idle: 'assets/creaturesprites/gar-wolf_idle.png',
            run: ['assets/creaturesprites/gar-wolf_run1.png', 'assets/creaturesprites/gar-wolf_run2.png'],
          },
          lootPool: 'creature_gar-wolf-alpha',
        },
        // A wild, huntable/fleeable herbivore for the den+foliage-patch
        // wildlife schedule AI (see EXTERIOR_ZONES.herbivoreSpecies/
        // spawnPackAtDen and updateHostiles' grazing/patrol states) — a
        // separate key from the companion `uumkaoii` above so its
        // aiType/follow fields don't leak onto a creature that never fights
        // or follows a master. `diet: 'herbivore'` is read by the patrol-
        // sighting check to find prey; no aggroRangePx/leashRangePx means it
        // never chases the player (see updateHostiles' aggro check). Not
        // connected to the farm-livestock breeding/genotype system.
        'uumkaoii-wild': {
          knockbackResistance: 0.65, // Natural species resistance; independent of tier.
          label: "Wild Uumkao'ii", hostile: false, diet: 'herbivore', liveBirth: false,
          maxHealth: 30, maxStamina: 20,
          moveSpeed: 110, chaseSpeed: 110,
          canClimb: false, canSwim: false,
          modelWidth: 1.6, spriteAspect: 451 / 641, tint: 0xffffff, // Wild Uumkao'ii share the same 641x451 idle and run art.
          sprites: {
            idle: "assets/creaturesprites/uumkao'ii_idle.png",
            run: ["assets/creaturesprites/uumkao'ii_run1.png", "assets/creaturesprites/uumkao'ii_run2.png"],
          },
          lootPool: 'creature_uumkaoii-wild',
        },
        // Den-Mother mini-bosses: one spawns per den cavern (see
        // pickDenMotherKind/loadBuildingScene's 'map_i_den_' handling),
        // guarding a 2x2 nest at the far end of the cavern and never leaving
        // it (very tight leashRangePx around the nest — otherwise plain
        // wander/chase/return like any other hostile, no schedule AI). Boosted
        // stats over the regular pack member, reused sprite with a darker
        // tint read as "bigger/tougher". `liveBirth` drives the nest's
        // "Taking Egg"/"Taking Baby" wording (see updateNestInteraction).
        'gar-wolf-den-mother': {
          knockbackResistance: 0.15, // Natural species resistance; independent of tier.
          label: 'Den-Mother', hostile: true, liveBirth: true,
          maxHealth: 240, maxStamina: 90,
          moveSpeed: 120, chaseSpeed: 175,
          attackDamage: 24, attackRangePx: TILE * 1.0, attackHalfConeRad: 46 * Math.PI / 180,
          attackStaminaCost: 16, attackCooldownS: 1.0,
          attacks: ['pounce'],
          attackTag: 'sharp',
          behaviorStages: ['pounceAttempt', 'evasiveOrbit'],
          aggroRangePx: TILE * 6, leashRangePx: TILE * 4.5,
          canClimb: false, canSwim: false,
          modelWidth: 3.6, tint: 0x6b4040,
          sprites: {
            idle: 'assets/creaturesprites/gar-wolf_idle.png',
            run: ['assets/creaturesprites/gar-wolf_run1.png', 'assets/creaturesprites/gar-wolf_run2.png'],
          },
          lootPool: 'creature_gar-wolf-den-mother',
        },
        'uumkaoii-wild-den-mother': {
          knockbackResistance: 0.65, // Natural species resistance; independent of tier.
          label: 'Den-Mother', hostile: true, liveBirth: false,
          maxHealth: 170, maxStamina: 70,
          moveSpeed: 95, chaseSpeed: 140,
          attackDamage: 17, attackRangePx: TILE * 0.9, attackHalfConeRad: 45 * Math.PI / 180,
          attackStaminaCost: 14, attackCooldownS: 1.1,
          attacks: ['pounce'],
          attackTag: 'blunt',
          aggroRangePx: TILE * 5.5, leashRangePx: TILE * 4.5,
          canClimb: false, canSwim: false,
          modelWidth: 2.8, spriteAspect: 451 / 641, tint: 0x8a6a3a, // The enlarged den mother uses the same source sprite ratio.
          sprites: {
            idle: "assets/creaturesprites/uumkao'ii_idle.png",
            run: ["assets/creaturesprites/uumkao'ii_run1.png", "assets/creaturesprites/uumkao'ii_run2.png"],
          },
          lootPool: 'creature_uumkaoii-wild-den-mother',
        },
        'grehlr-den-mother': {
          knockbackResistance: 0.45, // Natural species resistance; independent of tier.
          label: 'Grehlr Den-Mother', hostile: true, liveBirth: true,
          maxHealth: 260, maxStamina: 95, moveSpeed: 120, chaseSpeed: 180,
          attackDamage: 26, attackRangePx: TILE, attackHalfConeRad: 46 * Math.PI / 180,
          attackStaminaCost: 17, attackCooldownS: 1.05,
          attacks: ['pounce'], attackTag: 'sharp', behaviorStages: ['pounceAttempt', 'evasiveOrbit'],
          aggroRangePx: TILE * 6, leashRangePx: TILE * 4.5,
          canClimb: true, canSwim: false, modelWidth: 3.1, spriteAspect: 2250 / 3000, tint: 0x806b74,
          sprites: { idle: 'assets/creaturesprites/grehlr_idle.png', run: ['assets/creaturesprites/grehlr_run1.png', 'assets/creaturesprites/grehlr_run2.png'] },
          lootPool: 'creature_grehlr-den-mother',
        },
        'drenkirra-den-mother': {
          knockbackResistance: 0, // Natural species resistance; independent of tier.
          label: 'Drenkirra Den-Mother', hostile: true, diet: 'herbivore', liveBirth: false,
          maxHealth: 220, maxStamina: 85, moveSpeed: 125, chaseSpeed: 185,
          attackDamage: 22, attackRangePx: TILE * 0.95, attackHalfConeRad: 45 * Math.PI / 180,
          attackStaminaCost: 15, attackCooldownS: 1.1,
          attacks: ['pounce'], attackTag: 'blunt', behaviorStages: ['pounceAttempt', 'evasiveOrbit'],
          aggroRangePx: TILE * 5.5, leashRangePx: TILE * 4.5,
          canClimb: false, canSwim: false, modelWidth: WILDLIFE_CREATURE_MODEL_WIDTHS['drenkirra-den-mother'], lungeHeightUnits: 2.8, spriteAspect: 523 / 831, tint: 0x789078,
          sprites: { idle: 'assets/creaturesprites/drenkirra_idle.png', run: ['assets/creaturesprites/drenkirra_run1.png', 'assets/creaturesprites/drenkirra_run2.png'] },
          lootPool: 'creature_drenkirra-den-mother',
        },
      };

      // Overrides CREATURE_DB's per-species attack* fields from
      // docs/config/combat/attack-values.json once
      // docs/js/combat/combat-config-loader.js's fetch resolves — same
      // synchronous-default-then-override pattern as every combat-*.js
      // module's applyXConfig, just without a dedicated module of its own
      // since CREATURE_DB lives directly in game.js. The bandit baseline
      // melee constants get the same treatment via
      // window.BanditCombat.applyBanditConfig (js/combat/combat-bandit.js
      // owns those now).
      window.__attackValuesConfigPromise?.then(cfg => {
        if (!cfg) return;
        if (cfg.creatures) {
          for (const [speciesId, def] of Object.entries(CREATURE_DB)) {
            const o = cfg.creatures[speciesId];
            if (!o) continue;
            if (o.attackDamage != null) def.attackDamage = o.attackDamage;
            if (o.attackRangeTiles != null) def.attackRangePx = TILE * o.attackRangeTiles;
            if (o.attackHalfConeDeg != null) def.attackHalfConeRad = o.attackHalfConeDeg * Math.PI / 180;
            if (o.attackStaminaCost != null) def.attackStaminaCost = o.attackStaminaCost;
            if (o.attackCooldownS != null) def.attackCooldownS = o.attackCooldownS;
            if (o.attackTag != null) def.attackTag = o.attackTag;
            if (Array.isArray(o.attacks)) def.attacks = o.attacks;
          }
        }
        window.BanditCombat?.applyBanditConfig(cfg.bandit);
      });

      // Minimal standalone exterior zones reachable from the town's pre-authored
      // "To Northern Cliffs" / "To Southern Cloud Forest" transition spots. Each
      // is a small flat all-grass map built lazily the first time it's entered;
      // this is where the ambient hostile spawns actually live now.
      const EXTERIOR_ZONES = {
        map_northern_cliffs: {
          label: 'Northern Cliffs',
          cols: 22, rows: 16,
          groundColor: 0x6b7280, fogColor: 0x3a4148,
          // Species pool a den's next pack is randomly drawn from (see
          // spawnPackAtDen) — no longer a single fixed hostileKey, since a
          // wiped-out den's replacement pack isn't necessarily the same
          // species as the one it replaces.
          packSpecies: ['grehlr'],
          denSpecies: ['grehlr', 'nazgraku'], // Both native den families provide collectible offspring with inherited genes.
          roamingForagerSpecies: ['nazgraku'], // Separate forager slot preserves both existing Voorg-Ass herds.
          roamingForagerCount: 1,
          // Northern Cliffs caverns house Grehlr or Nazgraku. Voorg-Asses are not
          // den wildlife at all: WildlifeSpawn maintains two independent
          // large exterior herds that bed down together in the open at night.
          herbivoreSpecies: [],
          roamingHerdSpecies: ['voorg-ass'],
          roamingHerdCount: 2,
          entryCol: 11, entryRow: 14,
          exitCol: 11, exitRow: 15,
          townReturnCol: 30, townReturnRow: 2,
          audioIndex: 'northern_cliffs',
        },
        map_southern_cloud_forest: {
          label: 'Southern Cloud Forest',
          cols: 22, rows: 16,
          groundColor: 0x2d4a3a, fogColor: 0xffffff,
          // It's a *cloud* forest — thicker than the 0.018 every other zone
          // shares (see buildZoneScene's fogDensity fallback), and white
          // rather than every other zone's dark tint, so the mist itself
          // reads as part of the biome rather than an oversight. Layered on
          // top by CloudForestFog's player-centered mist cylinders (see
          // docs/js/cloud-forest-fog.js) for something with actual visual
          // presence, since a flat per-pixel exponential fog alone reads as
          // computed haze rather than something with real volume.
          fogDensity: 0.055,
          // ZoneVegetationCull.update (js/zone-vegetation-cull.js) uses this zone's presence here to
          // switch from the other zones' camera-forward/rear/width box to a
          // simple circle around the player — originally paired with
          // CloudForestFog's outer mist cylinder so the ring where
          // vegetation pops in/out sat inside the mist in every direction
          // rather than just character-forward. This is now just the
          // startup default: both the live cull radius and each fog layer's
          // own radius/opacity are independently Settings-tab sliders (see
          // s_cloudForestCullRadiusTiles and CloudForestFog's setLayerRadius/
          // setLayerOpacity) — lowered from 34 to 30 by default since the
          // full 34-tile radius was a real contributor to reported
          // choppiness in this zone. At 34, fogDensity above had already
          // made FogExp2 ~97% opaque out there, hiding the vegetation
          // pop-in; at the smaller default the pop-in ring is more likely
          // to be visible, tunable back up via the slider if that matters
          // more than the performance it costs.
          vegCullRadiusTiles: 30,
          // Previously the only zone with no packSpecies pool at all, so
          // gar-wolf (a real CREATURE_DB/DEN_MOTHER_DEFS entry — see
          // scratchbones-config.js's wildlife.denMothers) had no zone to
          // ever spawn from, anywhere.
          packSpecies: ['gar-wolf'],
          // Drenkirra no longer den here — nativeSpeciesFor/spawnPackAtDen
          // (via this pool) decide both a den's exterior pack and its
          // cavern Den-Mother, and drenkirra now nest on shadewood branches
          // instead (see wildlife-spawn.js's ensureCurrentZoneNestTrees),
          // so every den in this zone is a gar-wolf den.
          herbivoreSpecies: [],
          entryCol: 11, entryRow: 1,
          exitCol: 11, exitRow: 0,
          townReturnCol: 30, townReturnRow: 48,
          // No zone-specific cue pack recorded yet — 'general' keeps this
          // zone from being dead silent (no areaBgm track exists for it
          // either) until one gets authored, same as farm/town's default.
          audioIndex: 'general',
        },
        // Western Slope/Eastern Mire have always had real authored layouts in
        // town-workspace-v1.json (unlike the two placeholder zones above), but
        // never got an EXTERIOR_ZONES entry of their own — so their "back to
        // town" ring (which reads zdef.townReturnCol/Row, not zoneData) sent
        // the player to window.FormatUtils.clamp(undefined, ...) === NaN. townReturnCol/Row below
        // are one tile inside town from that zone's own town-side transition
        // spot (spot_2vsub at col 0, row 25 / spot_d33e9 at col 59, row 25 in
        // hobunji_hollow_town.map.json). entryCol/Row/exitCol/Row match the
        // authored zone's own "To Hobunji Hollow" spot (sp_wslope_e / sp_emi_west)
        // — one gate tile serving both directions, same as the two zones above.
        map_western_slope: {
          label: 'Western Slope',
          cols: 50, rows: 40,
          groundColor: 0x6b6a52, fogColor: 0x35342a,
          herbivoreSpecies: ['uumkaoii-wild'],
          packSpecies: ['nelk'], // Selective carnivore, not a generic hunter of any herbivore.
          entryCol: 48, entryRow: 20,
          exitCol: 48, exitRow: 20,
          townReturnCol: 1, townReturnRow: 25,
          // See map_southern_cloud_forest above — no zone-specific cue pack yet.
          audioIndex: 'general',
        },
        map_eastern_mire: {
          label: 'Eastern Mire',
          cols: 50, rows: 40,
          groundColor: 0x3a4a3a, fogColor: 0x22301f,
          herbivoreSpecies: ['uumkaoii-wild'],
          entryCol: 1, entryRow: 20,
          exitCol: 1, exitRow: 20,
          townReturnCol: 58, townReturnRow: 25,
          // See map_southern_cloud_forest above — no zone-specific cue pack yet.
          audioIndex: 'general',
        },
        // Dev-only sandbox — reachable solely through Settings' "Teleport to
        // Test Arena" button (see teleportToDevArena), never through a town
        // transition spot. No packSpecies/herbivoreSpecies pool means it never
        // spawns ambient wildlife on its own (see spawnPackAtDen's empty-pool
        // early-return) — every creature in it comes from the dev spawn menu
        // that replaces the farm-editor pencil button while standing here
        // (see _refreshEditorButtonVisibility). exitCol/Row sits in a back
        // corner, well away from the entry/spawn point, purely as a walk-out
        // safety valve back to town if the Settings button is ever unreachable.
        map_dev_arena: {
          label: 'Testing Arena',
          cols: 18, rows: 18,
          groundColor: 0x55565c, fogColor: 0x24262c,
          entryCol: 9, entryRow: 9,
          exitCol: 1, exitRow: 1,
          townReturnCol: 30, townReturnRow: 2,
          audioIndex: 'general',
        },
        // Dev-only sibling to map_dev_arena, reachable solely through
        // Settings' "Teleport to Wilderness Chunk Lab" button (see
        // regenerateWildernessLab/teleportToWildernessLab in dev-spawner.js).
        // Where the Testing Arena is a hand-authored empty room, this zone
        // runs the SAME WildernessMapGenerator -> TerrainPreview ->
        // _zoneLayouts -> buildZoneScene -> WildernessChunks pipeline every
        // real wilderness zone uses, just sized down to a handful of 16-tile
        // chunks instead of a full 200x200 zone -- small enough to isolate
        // whether a perf/resource-leak issue lives in per-chunk terrain and
        // foliage generation itself, and to give the existing "Show Chunk
        // Grid"/"Audit Loaded Chunks" debug tools plus the Performance
        // Profiler's live GPU geometry/texture counts something cheap and
        // reproducible to check across a regenerate for whatever shouldn't
        // survive a chunk unload/rebuild. cols/rows below are only the
        // placeholder shown before the first regenerateWildernessLab() call
        // replaces them via _zoneLayouts. No packSpecies/herbivoreSpecies
        // pool, same as map_dev_arena, so it never spawns ambient wildlife or
        // bandit camps on its own.
        map_wilderness_lab: {
          label: 'Wilderness Chunk Lab',
          cols: 16, rows: 16,
          groundColor: 0x556b4a, fogColor: 0x2a332a,
          entryCol: 8, entryRow: 8,
          exitCol: 1, exitRow: 1,
          townReturnCol: 30, townReturnRow: 2,
          audioIndex: 'general',
        },
      };
      EXTERIOR_ZONES.map_opening_cloud_forest = { ...EXTERIOR_ZONES.map_southern_cloud_forest, label: 'Cloud Forest Rescue', cloudForest: true, packSpecies: [], herbivoreSpecies: [], temporary: true }; // Isolated cinematic map shares Cloud Forest presentation without ambient encounters.
      EXTERIOR_ZONES.map_southern_cloud_forest.cloudForest = true; // One biome flag serves both the world zone and its introductory mini-wilderness.
    built = { CREATURE_DB, EXTERIOR_ZONES, WILDLIFE_CREATURE_MODEL_WIDTHS };
    return built;
  }
  window.CreatureZoneData = { create };
})();
