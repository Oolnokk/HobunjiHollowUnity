// Tool sprite material keys (window.ToolMaterials). Every wooden pixel on a
// tool sprite is painted as a shade of one wood key, and every grip / wrap
// pixel as a shade of one leather key (the same idea as ToolMetalRecolor's
// #5A8480 metal). A shade is the key times a brightness factor, so it is found
// by channel ratio and can be recoloured to a varnish or dye without guessing.
// New tool art must use these keys, and be listed below.
(() => {
  'use strict';
  if (window.ToolMaterials) return;

  const KEYS = Object.freeze({ wood: '#5C4330', grip: '#583032' });
  const TOLERANCE = 2.5; // Rounding and resampling drift allowed per channel.
  const MIN_LEVEL = 24; // Darker pixels are ink; their ratios are only noise.

  // Which materials each sprite (file name without .png) is painted with.
  const W = ['wood'], G = ['grip'], WG = ['wood', 'grip'];
  const SPRITES = Object.freeze({
    'axe_hatchet': W, "b'gungku": WG, "b'shuakauitl": W, 'dagger': G, 'dagger-sword_sweep': G, 'dagger-sword_thrust': G,
    'flute': W, 'grapple-flail_handle': W, 'hachutu_torch-flail_handle': W, 'hachutu_torch-staff': W,
    'hachutu_torch-staff_compact': W, 'harlyao_broadsword': G, 'harlyao_longsword': G, 'harpoon_fishingmace': WG,
    'harpoon_fishingspear': WG, 'heavy_mallet': W, 'hoe_bronzehoe': WG, 'kurraya_front': W, 'kylie': WG,
    'plains-sword': G, 'porakaneki_greatclub': WG, 'ranged_crossbow': W, 'ranged_crossbow_loaded': W,
    'ranged_scatterbow': W, 'ranged_scatterbow_loaded': W, 'roundshield': W, 'shovel_pickshovel': W, 'torch': W,
    'torch_wall': W, 'war-cleaver': G, 'warhammer': W, 'work_hammer': W,
    // Foundry parts (modular_pieces/). Heads not listed are all metal.
    "weaponshaft_b'shuakauitl": W, 'weaponshaft_bgungku': WG, 'weaponshaft_dagger-sword': G, 'weaponshaft_dagger': G,
    'weaponshaft_fishing_mace': WG, 'weaponshaft_fishing_spear': WG, 'weaponshaft_harlyao_broadsword': G,
    'weaponshaft_harlyao_longsword': G, 'weaponshaft_hatchet': W, 'weaponshaft_hoe': WG, 'weaponshaft_kylie': WG,
    'weaponshaft_pick-shovel': W, 'weaponshaft_plains_sword': G, 'weaponshaft_war-cleaver': G,
    'weaponshaft_warhammer': W, 'weaponhead_kylie': W, 'weaponhead_porakaneki_greatclub': W,
  });

  const rgbOf = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));
  const nameOf = path => decodeURIComponent(String(path || '').split(/[?#]/)[0].split('/').pop() || '').replace(/\.png$/i, '');

  // A sprite path, or a Foundry key: a composed weapon has what its two parts have.
  function has(sprite, material) {
    const parts = window.ModularWeapons?.decode?.(sprite);
    const config = window.MODULAR_WEAPON_CONFIG;
    const paths = parts ? [config?.shafts?.[parts.shaft]?.sprite, config?.heads?.[parts.head]?.sprite] : [sprite];
    return paths.some(path => SPRITES[nameOf(path)]?.includes(material));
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

  // Recolours keyed pixels in place, keeping the art's shading.
  function recolor(data, { woodHex, gripHex } = {}) {
    for (const [material, hex] of [['wood', woodHex], ['grip', gripHex]]) {
      if (!hex) continue;
      const target = rgbOf(hex);
      forEachShade(data, material, (p, level) => { for (let c = 0; c < 3; c++) data[p * 4 + c] = Math.round(target[c] * level); });
    }
  }

  window.ToolMaterials = Object.freeze({ KEYS, SPRITES, has, forEachShade, recolor });
})();
