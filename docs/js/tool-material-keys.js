// Tool sprite material keys (window.ToolMaterials). Every wooden pixel on a
// tool sprite is painted as a shade of one wood key, and every grip / wrap
// pixel as a shade of one leather key (the same idea as ToolMetalRecolor's
// #5A8480 metal). A shade is the key times a brightness factor, so it is found
// by channel ratio and can be recoloured to a varnish or dye without guessing.
// New tool art must use these keys, and be listed below.
(() => {
  'use strict';
  if (window.ToolMaterials) return;

  const KEYS = Object.freeze({ wood: '#5C4330', grip: '#583032', fiber: '#585418' }); // Red is each key's strongest channel. Fiber is bamboo.
  const TOLERANCE = 2.5; // Rounding and resampling drift allowed per channel.
  const MIN_LEVEL = 24; // Darker pixels are ink; their ratios are only noise.

  // Every sprite painted with a key, and its default shade for each: the varnish,
  // leather or cloth dye closest to the original art. The weapon counts that shade
  // as unlocked for itself. New tool art must use the keys and be listed here.
  // Hexes repeat the dye catalog (checked by scripts/test-tool-material-art.js)
  // because tool pages load this module without the game config.
  const shade = (id, hex) => Object.freeze({ id: 'dye:' + id, hex });
  const LEATHER_BLACK = shade('LEATHER:black', '#302B27');
  const VARNISH_DARK_BARK = shade('VARNISH:dark_bark', '#4A3B33');
  const CLOTH_SMOKY_YELLOW_ORANGE = shade('CLOTH:smoky_yellow_orange', '#59533E');
  const VARNISH_MASKBOUND_WOOD = shade('VARNISH:maskbound_wood', '#59533E');
  const VARNISH_NEAR_BLACK = shade('VARNISH:near_black', '#302724');
  const CLOTH_SMOKY_ORANGE = shade('CLOTH:smoky_orange', '#594C3E');
  const VARNISH_WORKSHOP_WOOD = shade('VARNISH:workshop_wood', '#8B6540');
  const LEATHER_GRAY = shade('LEATHER:gray', '#8C8375');
  const VARNISH_CARVED_WOOD = shade('VARNISH:carved_wood', '#635544');
  const FIBER_DARK_TAN = shade('FIBER:dark_tan', '#665744');
  const FIBER_KHAKI = shade('FIBER:khaki', '#AF9A64');
  const LEATHER_DARK_BROWN = shade('LEATHER:dark_brown', '#533829');
  const SPRITES = Object.freeze({
    'axe_hatchet': { grip: LEATHER_BLACK },
    "b'gungku": { wood: VARNISH_DARK_BARK, grip: CLOTH_SMOKY_YELLOW_ORANGE },
    "b'shuakauitl": { fiber: FIBER_DARK_TAN },
    'dagger-sword_sweep': { grip: LEATHER_BLACK },
    'dagger-sword_thrust': { grip: LEATHER_BLACK },
    'dagger': { grip: LEATHER_BLACK },
    'flute': { fiber: FIBER_DARK_TAN },
    'grapple-flail_handle': { wood: VARNISH_NEAR_BLACK },
    'hachutu_torch-flail_handle': { wood: VARNISH_NEAR_BLACK },
    'hachutu_torch-staff': { wood: VARNISH_DARK_BARK },
    'hachutu_torch-staff_compact': { wood: VARNISH_DARK_BARK },
    'harlyao_broadsword': { grip: LEATHER_BLACK },
    'harlyao_longsword': { grip: LEATHER_BLACK },
    'harpoon_fishingmace': { wood: VARNISH_NEAR_BLACK, grip: CLOTH_SMOKY_ORANGE },
    'harpoon_fishingspear': { wood: VARNISH_DARK_BARK, grip: LEATHER_BLACK },
    'heavy_mallet': { wood: VARNISH_DARK_BARK },
    'hoe_bronzehoe': { wood: VARNISH_DARK_BARK, grip: LEATHER_BLACK },
    'kurraya_front': { wood: VARNISH_WORKSHOP_WOOD },
    'kylie': { wood: VARNISH_DARK_BARK, grip: LEATHER_BLACK },
    'plains-sword': { grip: LEATHER_BLACK },
    'porakaneki_greatclub': { wood: VARNISH_DARK_BARK, grip: LEATHER_GRAY },
    'ranged_crossbow': { wood: VARNISH_CARVED_WOOD },
    'ranged_crossbow_loaded': { wood: VARNISH_CARVED_WOOD },
    'ranged_scatterbow': { wood: VARNISH_CARVED_WOOD },
    'ranged_scatterbow_loaded': { wood: VARNISH_CARVED_WOOD },
    'roundshield': { wood: VARNISH_NEAR_BLACK },
    'shovel_pickshovel': { wood: VARNISH_DARK_BARK },
    'torch': { wood: VARNISH_NEAR_BLACK },
    'torch_wall': { wood: VARNISH_NEAR_BLACK },
    'war-cleaver': { grip: CLOTH_SMOKY_ORANGE },
    'warhammer': { wood: VARNISH_DARK_BARK },
    'work_hammer': { wood: VARNISH_DARK_BARK },
    'weaponhead_kylie': { wood: VARNISH_DARK_BARK },
    'weaponhead_porakaneki_greatclub': { wood: VARNISH_DARK_BARK },
    "weaponshaft_b'shuakauitl": { fiber: FIBER_DARK_TAN },
    'weaponshaft_bgungku': { wood: VARNISH_DARK_BARK, grip: CLOTH_SMOKY_YELLOW_ORANGE },
    'weaponshaft_dagger-sword': { grip: LEATHER_BLACK },
    'weaponshaft_dagger': { grip: LEATHER_BLACK },
    'weaponshaft_fishing_mace': { wood: VARNISH_NEAR_BLACK, grip: CLOTH_SMOKY_YELLOW_ORANGE },
    'weaponshaft_fishing_spear': { wood: VARNISH_DARK_BARK, grip: LEATHER_BLACK },
    'weaponshaft_harlyao_broadsword': { grip: LEATHER_BLACK },
    'weaponshaft_harlyao_longsword': { grip: LEATHER_BLACK },
    'weaponshaft_hatchet': { grip: LEATHER_BLACK },
    'weaponshaft_hoe': { wood: VARNISH_DARK_BARK, grip: LEATHER_BLACK },
    'weaponshaft_kylie': { wood: VARNISH_DARK_BARK, grip: LEATHER_BLACK },
    'weaponshaft_pick-shovel': { wood: VARNISH_DARK_BARK },
    'weaponshaft_plains_sword': { grip: LEATHER_BLACK },
    'weaponshaft_war-cleaver': { grip: CLOTH_SMOKY_ORANGE },
    'weaponshaft_warhammer': { wood: VARNISH_DARK_BARK },
  });

  // Authored 3D pieces that take the same materials, by part name instead of
  // painted keys. The T'nakatong: bamboo tubes, two leather binding hoops.
  const MODELS = Object.freeze({ tnakatong: { fiber: FIBER_KHAKI, grip: LEATHER_DARK_BROWN, parts: { fiber: /^Pitch tube /, grip: /binding band$/ } } });
  const spriteOf = def => def?.sprite || def?.authoredModel || ''; // The id the functions below take for a tool.

  const rgbOf = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));
  const nameOf = path => decodeURIComponent(String(path || '').split(/[?#]/)[0].split('/').pop() || '').replace(/\.png$/i, '');

  // A sprite's own entry, or for a Foundry key its two parts' (haft first, so the
  // haft's shade is the composed weapon's default when both have the material).
  function entries(sprite) {
    const parts = window.ModularWeapons?.decode?.(sprite);
    const config = window.MODULAR_WEAPON_CONFIG;
    const paths = parts ? [config?.shafts?.[parts.shaft]?.sprite, config?.heads?.[parts.head]?.sprite] : [sprite];
    return paths.map(path => SPRITES[nameOf(path)] || MODELS[path]).filter(Boolean);
  }

  function defaultOf(sprite, material) { return entries(sprite).find(entry => entry[material])?.[material] || null; }
  function has(sprite, material) { return !!defaultOf(sprite, material); }

  // The keyed master of a tool PNG. The PNG at the ordinary path is that master
  // baked in the default shades (scripts/bake-tool-sprites.py), so plain art
  // loads need no recolouring; dyes and engraving start from the master.
  function keyedPath(path) {
    const value = String(path || '');
    return SPRITES[nameOf(value)] ? value.replace(/assets\/toolsprites\/(?!keyed\/)/, 'assets/toolsprites/keyed/') : value;
  }

  // Calls found(pixelIndex, brightness) for every shade of the material's key;
  // brightness is 1 for the key itself.
  function forEachShade(data, material, found) {
    const key = rgbOf(KEYS[material]), top = Math.max(...key);
    for (let p = 0, i = 0; i < data.length; p++, i += 4) {
      if (!data[i + 3]) continue;
      const level = data[i] / top; // Red is the strongest channel of both keys.
      if (data[i] < MIN_LEVEL || Math.abs(data[i + 1] - key[1] * level) > TOLERANCE || Math.abs(data[i + 2] - key[2] * level) > TOLERANCE) continue;
      found(p, level);
    }
  }

  // Recolours a keyed master in place to the chosen or default shades, keeping its shading.
  function recolor(data, sprite, chosen = {}) {
    for (const material of Object.keys(KEYS)) {
      const hex = chosen[material + 'Hex'] || defaultOf(sprite, material)?.hex;
      if (!hex) continue;
      const target = rgbOf(hex);
      forEachShade(data, material, (p, level) => { for (let c = 0; c < 3; c++) data[p * 4 + c] = Math.round(target[c] * level); });
    }
  }

  window.ToolMaterials = Object.freeze({ KEYS, SPRITES, MODELS, spriteOf, has, defaultOf, keyedPath, forEachShade, recolor });
})();
