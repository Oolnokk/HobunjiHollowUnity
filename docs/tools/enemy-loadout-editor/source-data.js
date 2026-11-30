// Editor adapter reads the current game's own immutable catalog declarations.
// No copied weapon/material table can quietly drift from live spawning.
(() => {
  'use strict';
  const types = [
    ['bandit:grunt', 'Bandit', 'Bandits'],
    ['bandit:flasker', 'Bandit Flasker', 'Bandits'],
    ['bandit:lieutenant', 'Bandit Lieutenant', 'Bandits'],
    ['bandit:captain', 'Bandit Captain', 'Bandits'],
    ['porakaneki:hunter', 'Porakaneki Hunter', 'Tribes'],
    ['omgurku:hunter', 'Omgurku Hunter', 'Tribes'],
    ['porakaneki:avenger', 'Porakaneki Avenger', 'Tribes'],
    ['mao-ao-skeleton', 'Mao’ao Skeleton', 'Undead'],
    ['harlyao-skeleton', 'Harlyao Skeleton', 'Undead'],
    ...['hronal','tothal','kanthic'].flatMap(theme=>{
      const name=theme[0].toUpperCase()+theme.slice(1);
      return [['harlyao-skeleton:'+theme,name+' Skeleton','Ruin Skeletons'],['harlyao-skeleton:'+theme+':coffin',name+' Coffin Guard','Ruin Skeletons']];
    }),
    ['rootledoot:grunt','Rootledoot (Small)','Rootledoots'],
    ['rootledoot:lieutenant','Rootledoot (Medium)','Rootledoots'],
    ['rootledoot:captain','Big Rootledoot','Rootledoots'],
    ['harlyao-demolitionist', 'Harlyao Demolitionist', 'Undead'], // Ruin-only bomb carrier; future challenge encounters opt in through MinionCombat.makeDemolitionist.
    ['ghoul', 'Ghoul', 'Undead'],
    ['ghoul:shadowknight', 'Ghoul Shadowknight', 'Special Ghouls'], // Mine variants share the ghoul wardrobe/species; each can carry its own rule on top of the base Ghoul's.
    ['ghoul:wyrm-witch:shadow-wind', 'Shadow-wind Wyrm-witch', 'Special Ghouls'],
    ['ghoul:wyrm-witch:rend-water', 'Rend-water Wyrm-witch', 'Special Ghouls'],
    ['lich:tothal', 'Tothal Lich', 'Liches'],
    ['lich:hronal', 'Hronal Lich', 'Liches'],
    ['lich:kanthic', 'Kanthic Lich', 'Liches'],
    ['lich:hronal:azgarlu', 'Azgarlu of the Flame', 'Special Liches'], // Named key-stone guardian, independent of ordinary Hronal lich rules.
    ['lich:tothal:nanahi', 'Nanahi the Unsleeping', 'Special Liches'],
    ['lich:kanthic:imlao', 'Imlao the Sightless', 'Special Liches'],
    ['maskbound:sentinel', 'Maskbound Sentinel', 'Maskbound'],
    ['maskbound:bulwark', 'Maskbound Bulwark', 'Maskbound'],
    ['maskbound:reacher', 'Maskbound Reacher', 'Maskbound'],
    ['maskbound:headtaker', 'Maskbound Headtaker', 'Maskbound'],
  ].map(([id, label, group]) => ({ id, label, group }));
  const read = async (url) => {
    const r = await fetch(url);
    if (!r.ok) throw Error(`${url}: HTTP ${r.status}`);
    return r.json();
  };
  function declaration(source, name) {
    const expression = new RegExp(
      'const ' + name + ' = (\\{[\\s\\S]*?\\n      \\});',
    ).exec(source)?.[1];
    if (!expression)
      throw Error('Game catalog declaration missing: ' + name);
    return Function('"use strict";return (' + expression + ');')();
  }
  // The shell outline material comes from the shipped
  // js/world-render-pipeline.js, evaluated in an isolated scope (it only
  // publishes globals onto the object it is given), via its own factory.
  function shellFactoryFromPipeline(pipelineSource) {
    const isolated = {};
    Function('window', 'globalThis', pipelineSource)(isolated, isolated);
    const factory = isolated.WorldRenderPipeline?.createShellOutlineMaterial;
    return typeof factory === 'function' ? factory : null;
  }
  function renderingFromGame(game, pipelineSource) {
    const makeShellMaterial = pipelineSource ? shellFactoryFromPipeline(pipelineSource) : null;
    const lightingSource =
      /const ambientLight = new THREE\.AmbientLight[\s\S]*?scene\.add\(hemiLight\);/.exec(
        game,
      )?.[0];
    const lightingUpdate =
      /ambientLight\.intensity = 0\.3[\s\S]*?scene\.fog\.color\.copy\(scene\.background\);/.exec(
        game,
      )?.[0];
    if (!makeShellMaterial || !lightingSource || !lightingUpdate)
      throw Error(
        'Game rendering source unavailable; preview cannot claim rendering parity',
      );
    const makeLighting = Function(
      'THREE',
      'scene',
      lightingSource + '\nreturn {ambientLight,sunLight,hemiLight};',
    );
    const applyLighting = Function(
      'scene',
      'ambientLight',
      'sunLight',
      'state',
      'const {r,g,b,a}=state;const brightnessMul=1-a*0.7;\n' +
        lightingUpdate,
    );
    return { makeShellMaterial, makeLighting, applyLighting };
  }
  let inputsPromise = null; // Shared per page; preload and load consume the same requests.
  function prefetch() {
    if (inputsPromise) return inputsPromise;
    const speciesPromise = read('config/species/index.json').then(async index => {
      const species = {};
      await Promise.all(index.entries.map(async entry => {
        const data = await read(new URL(entry.path, new URL('config/species/index.json', document.baseURI)).href);
        species[data.speciesId] = data;
      }));
      return species;
    }); // Begin the species fan-out as soon as its own index arrives, not after the entire game source.
    inputsPromise = Promise.all([
        read('config/bandits/bandit-gang-config.json?v=20261129captainHideoutConfig1'),
        read('config/porakaneki-camp.json'),
        read('config/omgurku-camp.json'),
        fetch('game.js').then((r) => {
          if (!r.ok) throw Error('Game source HTTP ' + r.status);
          return r.text();
        }),
        read('config/combat/attack-values.json'),
        speciesPromise,
        read('config/npcs/hobunji-starter-npc-database.json'),
        fetch('js/world-render-pipeline.js').then((r) => {
          if (!r.ok) throw Error('Render pipeline source HTTP ' + r.status);
          return r.text();
        }),
        fetch('js/character-held-tools.js').then((r) => {
          if (!r.ok) throw Error('Held tool source HTTP ' + r.status);
          return r.text();
        }),
        read('config/outline-rendering.json'),
      ]).catch(error => { inputsPromise = null; throw error; });
    return inputsPromise;
  }
  async function load() {
    const [gang, porakaneki, omgurku, game, attackValues, species, npcDb, renderPipeline, heldToolsSource, outline] = await prefetch();
    const shapes = {
      ...declaration(game, 'TOOL_SHAPE_DEFS'),
      ...declaration(game, 'MELEE_WEAPON_SHAPE_DEFS'),
    };
    const metals = declaration(game, 'METAL_DEFS');
    const metalDamage = Function(
      'METAL_DEFS',
      'return (' +
        /function metalDmgMultiplier\(metalKey\) \{[\s\S]*?\n      \}/.exec(
          game,
        )[0] +
        ');',
    )(metals);
    // Evaluate the live game's shader and lighting setup, just as we read its
    // immutable equipment tables. The workshop never maintains a shader copy.
    const { makeShellMaterial, makeLighting, applyLighting } = renderingFromGame(game, renderPipeline);
    // Weapons come from the game's own held-tool module (js/character-held-tools.js),
    // evaluated in an isolated scope whose reads fall through to this page's
    // globals (ModularWeapons, HobunjiSpritePngSurface, weapon assemblies).
    const heldTools = (() => {
      const isolated = Object.create(window);
      Function('window', heldToolsSource)(isolated);
      return isolated.CharacterHeldTools;
    })();
    if (typeof heldTools?.createToolPlaneFactory !== 'function')
      throw Error('Game weapon mesh factory unavailable');
    // Same argument order the preview has always passed.
    const weaponMeshFactory = (THREE, defs, ensureTexture, textures, renderOrder, markPngPlane, metalOptions, masteryLevel, modularGeometries) =>
      heldTools.createToolPlaneFactory({ THREE, defs, ensureTexture, textures, renderOrder, markPngPlane, metalOptions, masteryLevel, modularGeometries });
    const rangedItems = {};
    for (const id of ['crossbow', 'scatterbow']) {
      const literal = new RegExp(
        '^        ' + id + ': +([\\s\\S]*?\\}),?$',
        'm',
      ).exec(game)?.[1];
      if (!literal) throw Error('Game ranged catalog missing: ' + id);
      rangedItems[id] = Function('return (' + literal + ');')();
    }
    return {
      makeShellMaterial,
      makeLighting,
      applyLighting,
      rangedItems,
      weaponMeshFactory,
      outline,
      heldObjectRenderOrder: Number(heldTools.HELD_OBJECT_RENDER_ORDER) || 1.5,
      npcs: npcDb.npcs || npcDb,
      metalDamage,
      gang,
      tribes: { porakaneki, omgurku },
      shapes,
      metals,
      species,
      attackValues,
    };
  }
  function defaults(kind, data) {
    const rootledoot=kind.startsWith('rootledoot:'),themed=kind.startsWith('harlyao-skeleton:'); // The same rank/species used by the shared factories.
    const rank = kind.startsWith('bandit:')||rootledoot ? kind.split(':')[1] : 'grunt';
    const fixed = rootledoot?'mao-ao':kind.startsWith('maskbound:')
      ? 'maskbound-guardian'
      : kind.startsWith('lich:')
        ? 'harlyao-skeleton'
        : kind.includes(':')
          ? kind.split(':')[0]
          : kind;
    const bandit = kind.startsWith('bandit:');
    const troop = kind.startsWith('maskbound:')
      ? window.MaskboundGuardianCombat.troopTypes[kind.split(':')[1]]
      : null;
    const minion = [
      'mao-ao-skeleton',
      'harlyao-skeleton',
      'ghost-marcher',
    ].includes(kind)||themed;
    const special = kind.split(':').length === 3 && kind.startsWith('lich:') ? window.SpecialHarlyaoLiches?.DATA?.[kind.split(':')[1]] : null; // Workshop defaults are original shipped presets, not already-applied draft overrides.
    const lich = kind.startsWith('lich:')
      ? window.HarlyaoLichCombat.TYPE_DEFS[kind.split(':')[1]]
      : null;
    const tribe = data.tribes[fixed];
    const weapons =
      troop?.weapons ||
      (lich
        ? ['pickshovel']
        : minion
          ? (kind.endsWith(':coffin')?window.MinionCombat.coffinWeaponShapes:window.MinionCombat.defaultWeaponShapes)
          : tribe
            ? kind.endsWith('avenger')
              ? tribe.avengers.weaponShapes
              : tribe.equipment.weaponShapes
            : Object.keys(data.shapes).filter((k) =>
                data.shapes[k].slots.includes('weapon'),
              ));
    const species = bandit ? data.gang.speciesWeights : { [fixed]: 1 };
    const pool = {};
    for (const id of weapons) pool[id] = 1;
    const clothing = {};
    if (bandit || tribe)
      for (const slot of data.gang.clothingPool.slots)
        clothing[slot] = {
          chance:
            data.gang.clothingPool.fillProbabilityByRank[rank] ?? 0.5,
          items: Object.fromEntries(
            data.gang.clothingPool.itemsBySlot[slot].map((id) => [id, 1]),
          ),
        };
    if (minion)
      Object.assign(clothing, {
        overwear: {
          chance: 1,
          items: { none: 1, tankan_bodywrap: 1, rugged_poncho: 1 },
        },
        torso: { chance: 0.5, items: { bandolier1: 1 } },
      });
    if (lich)
      Object.assign(clothing, {
        hood: { chance: 1, items: { ragged_hood: 1 } },
        overwear: { chance: 1, items: { tankan_bodywrap: 1 } },
      });
    if (troop) {
      clothing.mask = { chance: 1, items: { hachutu_binding_mask_ii: 1 } };
      clothing.hood = {
        chance: window.MaskboundGuardianCombat.hoodChance,
        items: { ragged_hood: 1 },
      };
    }
    if (kind === 'ghoul' || kind.startsWith('ghoul:'))
      Object.assign(clothing, {
        overwear: {
          chance: 1,
          items: {
            tankan_bodywrap: 1,
            fine_bodywrap: 1,
            rugged_poncho: 1,
            fine_poncho: 1,
          },
        },
        hood: { chance: 0.4, items: { facewrap: 1, fine_hood: 1 } },
        hat: {
          chance: 0.6,
          items: { 'appearance::hat::basic_headband': 1 },
        },
      });
    if (!tribe&&!rootledoot)
      clothing.pants = {
        chance: 1,
        items: { pants_basic: 1, draped_pants: 1 },
      };
    const dyes = lich
      ? Object.fromEntries(
          lich.hues
            .flatMap((h) =>
              ['pure', 'muted', 'dusty', 'dark_muted'].map((v) => [
                'dye:CLOTH:' + v + '_' + h,
                1,
              ]),
            )
            .concat((lich.neutralDyes || []).map((id) => [id, 1])),
        )
      : minion
        ? { ...window.MinionCombat.dyeWeights }
        : troop
          ? { '#7F00FF': 1 }
          : kind === 'ghoul' || kind.startsWith('ghoul:')
            ? { 'dye:CLOTH:pale_blue': 1 }
            : Object.fromEntries(
                data.gang.clothingPool.dyeVariantPool.flatMap((v) =>
                  data.gang.clothingPool.dyeHueFamilyPool.map((h) => [
                    'dye:CLOTH:' + v + '_' + h,
                    1,
                  ]),
                ),
              );
    return {
      species,
      genders: Object.fromEntries(
        (data.species[fixed]?.genders || ['male', 'female']).map(
          (gender) => [gender, 1],
        ),
      ),
      weapons: pool,
      clothing,
      dyes,
      rank,
      lich: !!lich,
      special, // Used by weapons, appearance, tuning, and special-stage preview UI.
      tribe: !!tribe,
      mount:
        kind === 'porakaneki:avenger'
          ? data.tribes.porakaneki.avengers.mountSpecies
          : fixed === 'omgurku'
            ? 'omgurku lower body'
            : null,
      attacks: {
        tap1: { swingCombo: 1, pokeCombo: 1 },
        tap2: { exhaustCutter: 1, backstabFlick: 1, mercySpike: 1 },
        hold1:
          rank === 'captain' || rank === 'lieutenant'
            ? { chargedBreaker: 1 }
            : { none: 1 },
        hold2: rank === 'captain' ? { counterShield: 1 } : { none: 1 },
      },
    };
  }
  async function spawn(kind, tier, data, options = {}) {
    const shared = {
      x: 0,
      y: 0,
      tier,
      zoneId: 'map_dev_arena',
      extra: { enemyLoadoutKind: kind },
      ...options,
    };
    const saved=options.previewCaptainArmament; // Register before the normal actor factory constructs its weapon holder.
    if(saved&&kind.startsWith('rootledoot:')&&!window.BanditCaptainArmaments.isRootledootWeapon(saved.key))throw Error('Saved Rootledoot uses an obsolete weapon; roll a new preview.');
    if(saved&&!window.BanditCaptainArmaments.registerDefinition(saved.key,saved))throw Error('Saved modular weapon could not be restored');
    if(kind.startsWith('harlyao-skeleton:')){
      const [,theme,variant]=kind.split(':');
      return window.MinionCombat.makeEntity({...shared,speciesId:'harlyao-skeleton',name:types.find(t=>t.id===kind).label,baseConfig:data.gang,
        previewRuinTheme:theme,previewRuinWallCoffin:variant==='coffin'});
    }
    if(kind.startsWith('rootledoot:')){
      const rank=kind.split(':')[1],entity=await window.Rootledoots.makeCombatant(data.gang,rank,tier,0,0,shared);
      if(entity&&rank==='captain'&&!entity._banditCaptainArmament){window.BanditCombat.discardEntity?.(entity);throw Error('Big Rootledoot did not receive its required Fey weapon');}
      return entity;
    }
    if (kind.startsWith('maskbound:'))
      return window.MaskboundGuardianCombat.makeEntity({
        ...shared,
        troopType: kind.split(':')[1],
        baseConfig: data.gang,
      });
    if (kind.startsWith('lich:'))
      return window.HarlyaoLichCombat.makeEntity({
        ...shared,
        type:kind.split(':')[1],
        special:kind.split(':').length===3, // Named boss presets use the shipped fixed identity/keystone setup.
      });
    if (
      ['mao-ao-skeleton', 'harlyao-skeleton', 'ghost-marcher'].includes(
        kind,
      )
    )
      return window.MinionCombat.makeEntity({
        ...shared,
        speciesId: kind,
        name: types.find((t) => t.id === kind).label,
        baseConfig: data.gang,
      });
    const shadowknight = kind === 'ghoul:shadowknight';
    const witchType = kind.startsWith('ghoul:wyrm-witch:') ? kind.split(':')[2] : null;
    const rank = kind.startsWith('bandit:') ? kind.split(':')[1] : shadowknight ? 'lieutenant' : 'grunt'; // Same rank mapping the mine uses.
    let config = data.gang;
    if (kind === 'ghoul' || kind.startsWith('ghoul:')) {
      config = { ...config, speciesWeights: { ghoul: 1 } };
      if (shadowknight || witchType) {
        const label = types.find((t) => t.id === kind).label;
        // Mirrors the mine's spawn of these variants (game.js mineEnemySpawns): stats, flags and no ranged weapon for witches.
        Object.assign(shared, {
          nameOverride: label,
          defOverride: {
            label,
            maxHealth: shadowknight ? 78 : 60,
            maxStamina: shadowknight ? 75 : 55,
            attackDamage: shadowknight ? 13 : 10,
            ...(witchType ? { rangedWeaponKey: null } : {}),
            ...(options.defOverride || {}),
          },
          extra: {
            ...shared.extra,
            isMineGhoul: true,
            isGhoulShadowknight: shadowknight,
            mineWyrmWitchType: witchType,
          },
        });
      }
    }
    const tribe = kind.split(':')[0];
    if (data.tribes[tribe]) {
      const source = data.tribes[tribe];
      const shape = window.EnemyLoadoutRules.pick(
        Object.fromEntries(
          (kind.endsWith('avenger')
            ? source.avengers.weaponShapes
            : source.equipment.weaponShapes
          ).map((s) => [s, 1]),
        ),
        window.GameRandom.random,
      );
      const metal = source.equipment.weaponMetalKey || 'nativeCopper';
      config = {
        ...config,
        speciesWeights: { [tribe]: 1 },
        rangedWeaponChanceByRank: { grunt: 0, lieutenant: 0, captain: 0 },
      };
      Object.assign(shared, {
        mountSpecies: kind.endsWith('avenger')
          ? source.avengers.mountSpecies
          : null,
        nameOverride: types.find((t) => t.id === kind).label,
        bodyColorsOverride:
          options.roster?.appearance?.bodyColors ||
          (tribe === 'porakaneki'
            ? window.HobunjiPorakanekiSpecies?.bodyColorsForSeed?.(
                'loadout-editor-' + options.seed,
                'male',
              )
            : window.HobunjiOmgurkuSpecies?.bodyColorsForSeed?.('loadout-editor-' + options.seed) || null),
        defOverride: {
          weaponKey: shape + '_' + metal,
          weaponShapeKey: shape,
          weaponMetalKey: metal,
          attackTag: data.shapes[shape]?.dmgType || 'sharp',
          rangedWeaponKey: shape === 'dagger' ? shape + '_' + metal : null,
          ...(options.defOverride || {}),
        },
        extra: {
          ...shared.extra,
          isPorakanekiHunter: tribe === 'porakaneki',
          porakanekiWeaponShape: shape,
          isTribeHunter: true,
          tribeId: tribe,
          isTribeAvenger: kind.endsWith('avenger'),
        },
      });
    }
    const entity = await window.BanditCombat.makeEntity(
      config,
      rank,
      tier,
      0,
      0,
      shared,
    );
    if (entity && kind.endsWith('avenger')) {
      const multiplier = Math.max(
        1,
        Number(data.tribes[tribe].avengers.combatSpeedMultiplier) || 1.4,
      );
      entity.def.moveSpeed *= multiplier;
      entity.def.chaseSpeed *= multiplier;
    }
    return entity;
  }
  window.EnemyLoadoutSourceData = Object.freeze({
    types,
    prefetch,
    load,
    declaration,
    renderingFromGame,
    defaults,
    spawn,
  });
})();
