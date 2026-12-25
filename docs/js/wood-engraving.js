// Wood engraving (window.WoodEngraving): the Engraving Station carves weaving
// patterns into wooden clothing and into the wooden parts of tools.
//
// Which pixels are wood is read from the untouched source PNG, never from the
// recoloured result, so dyes and metal finishes can't move the carving:
//   * tools    — per-sprite sampled wood hexes (TOOL_WOOD_HEXES). Teal metal,
//     cord grips, bindings and black ink are deliberately not listed.
//   * clothing — every non-outline pixel of a cosmetic authored `material: wood`,
//     except its purple pixel-dye cords.
// The cut itself only multiplies the pixel underneath, so grain and shading stay.
//
// Saves: tools keep gearInventory.toolCarvings[itemKey]; clothing keeps
// item.carving. Both are { pattern } or { patternLibraryId }.
(() => {
  'use strict';

  if (window.WoodEngraving) return;

  const HEX_TOLERANCE = 14; // RGB distance; wide enough for anti-aliasing inside a wood fill, short of the dark teal metal.
  const TOOL_MOTIF_SCALE = 3;
  const OUTLINE_MAX = 32; // Authored ink is darker than this; it is never carved.
  const HAFT = ['#3f3c36', '#46433b', '#504c43', '#59554b', '#3f3c35'];
  const DARK_HAFT = ['#413929', '#2c271c', '#2d281d'];
  const WEATHERED = ['#403b36', '#5e564f', '#2d2b26', '#3f3a35'];
  const PLAIN = ['#2c2926', '#3c372d'];
  const BOW_STOCK = ['#443b2f', '#857e6d', '#605342', '#5c574b'];
  const OLIVE = ['#504a2a', '#6c6438', '#655d34'];
  // Sampled from docs/assets/toolsprites/<name>.png. A sprite missing here has no wood.
  const TOOL_WOOD_HEXES = Object.freeze({
    'axe_hatchet': ['#2a241e', '#4a4036', '#3f3a36', '#5c544e'],
    "b'gungku": HAFT,
    "b'shuakauitl": OLIVE,
    'flute': OLIVE,
    'grapple-flail_handle': PLAIN,
    'hachutu_torch-flail_handle': DARK_HAFT,
    'hachutu_torch-staff': DARK_HAFT,
    'hachutu_torch-staff_compact': DARK_HAFT,
    'harpoon_fishingmace': ['#2f2b22', '#474133'],
    'harpoon_fishingspear': WEATHERED,
    'heavy_mallet': HAFT,
    'hoe_bronzehoe': WEATHERED,
    'kurraya_front': ['#75511c', '#a77328', '#734f1c'],
    'kylie': ['#4a4945', '#5e5c57', '#342e27', '#423a31'],
    'plains-sword': ['#444039', '#302d28'],
    'porakaneki_greatclub': ['#403b36', '#5e564f', '#2d2b26', '#3c3833'],
    'ranged_crossbow': BOW_STOCK,
    'ranged_crossbow_loaded': BOW_STOCK,
    'ranged_scatterbow': BOW_STOCK,
    'ranged_scatterbow_loaded': BOW_STOCK,
    'roundshield': ['#302e29', '#45423b'],
    'shovel_pickshovel': ['#47423b', '#2f2c27'],
    'torch': PLAIN,
    'war-cleaver': ['#474439', '#2d2820', '#3f382d', '#636050'],
    'warhammer': HAFT,
    'work_hammer': HAFT,
  });
  const ALL_TOOL_WOOD = Object.freeze([...new Set(Object.values(TOOL_WOOD_HEXES).flat())]); // Modular weapons compose any haft with any head.

  const rgbOf = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));

  function woodHexesFor(spritePath) {
    const path = String(spritePath || '');
    if (window.ModularWeapons?.decode?.(path)) return ALL_TOOL_WOOD;
    const name = decodeURIComponent(path.split(/[?#]/)[0].split('/').pop() || '').replace(/\.png$/i, '');
    return TOOL_WOOD_HEXES[name] || null;
  }

  function toolHasWood(def) { return !!(def?.sprite && (def.modular || woodHexesFor(def.sprite))); }

  function toolWoodMask(data, hexes) {
    const colors = hexes.map(rgbOf);
    const mask = new Uint8Array(data.length >> 2);
    const limit = HEX_TOLERANCE * HEX_TOLERANCE;
    for (let p = 0, i = 0; p < mask.length; p++, i += 4) {
      if (data[i + 3] < 128) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (Math.max(r, g, b) <= OUTLINE_MAX || g - r > 12) continue; // Ink, then teal/green metal markers.
      for (const c of colors) {
        if ((r - c[0]) ** 2 + (g - c[1]) ** 2 + (b - c[2]) ** 2 <= limit) { mask[p] = 1; break; }
      }
    }
    return mask;
  }

  function clothingWoodMask(data) {
    const mask = new Uint8Array(data.length >> 2);
    for (let p = 0, i = 0; p < mask.length; p++, i += 4) {
      if (data[i + 3] < 128) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (Math.max(r, g, b) <= OUTLINE_MAX) continue;
      if (b - g > 40 && b - r > 30) continue; // Purple pixel-dye cords are not wood.
      mask[p] = 1;
    }
    return mask;
  }

  // Pure: cuts `carved` pixels into `data` in place. Every output is a multiple of
  // the pixel already there, which is what keeps the grain and shading.
  function cutPixels(data, wood, carved, width, height) {
    let sum = 0, count = 0;
    for (let p = 0, i = 0; p < wood.length; p++, i += 4) if (wood[p]) { sum += (.2126 * data[i] + .7152 * data[i + 1] + .0722 * data[i + 2]) / 255; count++; }
    if (!count) return 0;
    const darkWood = sum / count < .38; // Dark wood shows a pale fresh cut; pale or brightly varnished wood shows a shadowed one.
    const bevel = Math.max(1, Math.round(width / 234));
    let cut = 0;
    for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p++) {
      if (!wood[p]) continue;
      const upLeft = x >= bevel && y >= bevel ? p - bevel * width - bevel : -1;
      const above = upLeft >= 0 && wood[upLeft] && carved[upLeft];
      let factor = 1;
      if (carved[p]) { factor = above ? (darkWood ? 1.75 : .62) : (darkWood ? .6 : .4); cut++; } // Upper-left wall of the groove is in shadow.
      else if (above) factor = 1.25; // Lower-right lip catches light.
      if (factor === 1) continue;
      const i = p * 4;
      data[i] *= factor; data[i + 1] *= factor; data[i + 2] *= factor; // Uint8ClampedArray clamps.
    }
    return cut;
  }

  function resolvePattern(carving) {
    return carving?.pattern || (carving?.patternLibraryId ? window.PatternLibrary?.getById?.(carving.patternLibraryId) : null) || null;
  }

  function cacheKey(carving) { return carving ? JSON.stringify([carving.patternLibraryId || null, resolvePattern(carving)]) : ''; }

  const sizeOf = image => [image.naturalWidth || image.width || 1, image.naturalHeight || image.height || 1];

  function canvasOf(image, width, height) {
    const canvas = Object.assign(document.createElement('canvas'), { width, height });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(image, 0, 0, width, height);
    return canvas;
  }

  // Returns `base` itself when there is nothing to carve, otherwise a new canvas
  // (the inputs are shared caches and are never painted on).
  async function carve(base, source, carving, { kind = 'tool', spritePath = '' } = {}) {
    const pattern = resolvePattern(carving);
    const hexes = kind === 'tool' ? woodHexesFor(spritePath) : null;
    if (!base || !source || !pattern || (kind === 'tool' && !hexes)) return base;
    const compositor = window.ClothingWeavingSystem?.applyPatternStackToTintedImage;
    if (!compositor) return base;
    const [width, height] = sizeOf(base);
    const sourcePixels = canvasOf(source, width, height).getContext('2d').getImageData(0, 0, width, height).data;
    const wood = kind === 'tool' ? toolWoodMask(sourcePixels, hexes) : clothingWoodMask(sourcePixels);
    if (!wood.includes(1)) return base;
    const stencil = Object.assign(document.createElement('canvas'), { width, height }); // Mid gray is always eligible ink ground, however dark the wood.
    const stencilCtx = stencil.getContext('2d');
    const flat = stencilCtx.createImageData(width, height);
    for (let p = 0, i = 0; p < wood.length; p++, i += 4) if (wood[p]) { flat.data[i] = flat.data[i + 1] = flat.data[i + 2] = 192; flat.data[i + 3] = 255; }
    stencilCtx.putImageData(flat, 0, 0);
    // Tool art is several times the resolution of garment art, so the same authored scale needs a larger motif to read as carving.
    const placed = kind === 'tool' ? { ...pattern, usageScaleMultiplier: (Number(pattern.usageScaleMultiplier) || 1) * TOOL_MOTIF_SCALE } : pattern;
    const ink = await compositor(stencil, [placed], '#000000', 'wood-carving', stencil, 'wood-carving', { inkOnly: true, continuousSurface: true, cache: false });
    if (!ink || ink === stencil) return base; // Unresolvable motif: leave the wood alone rather than cut all of it.
    const inkPixels = ink.getContext('2d').getImageData(0, 0, width, height).data;
    const carved = new Uint8Array(wood.length);
    for (let p = 0; p < carved.length; p++) carved[p] = wood[p] && inkPixels[p * 4 + 3] > 16 ? 1 : 0;
    const out = canvasOf(base, width, height);
    const outCtx = out.getContext('2d');
    const image = outCtx.getImageData(0, 0, width, height);
    cutPixels(image.data, wood, carved, width, height);
    outCtx.putImageData(image, 0, 0);
    if (base.modularFrame) out.modularFrame = { ...base.modularFrame }; // Held-plane geometry reads this off the canvas.
    return out;
  }

  // ── Station menu ───────────────────────────────────────────────────────
  let deps = null;
  let overlay = null;

  function init(injected) { deps = injected; return api; }

  function ownedClothing() {
    const gear = deps.getGearInventory() || {};
    const all = [...Object.values(gear.clothing || {}), ...(gear.clothingItems || []), ...(deps.getPackClothing?.() || [])].filter(Boolean);
    const groups = new Map(); // Equipped and listed copies of one article share a uid.
    for (const item of all) {
      const key = item.uid || item;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    return [...groups.values()];
  }

  async function woodenClothing() {
    const system = window.ClothingWeavingSystem;
    const rows = [];
    for (const copies of ownedClothing()) {
      const item = copies[0];
      const config = await system?.cosmeticConfig?.(system.baseCosmeticId(item)).catch(() => null);
      if (config?.material === 'wood') rows.push({ item, copies });
    }
    return rows;
  }

  function woodenTools() {
    return Object.keys(deps.getGearInventory()?.tools || {})
      .filter(key => deps.getGearInventory().tools[key] && toolHasWood(deps.TOOL_ITEM_DEFS[key]));
  }

  function toolCarving(itemKey) { return deps?.getGearInventory?.()?.toolCarvings?.[itemKey] || null; }

  function record(patternData, libraryId) {
    return libraryId ? { patternLibraryId: libraryId } : { pattern: patternData }; // A saved library entry costs one copy per save, not one per carving.
  }

  function setToolCarving(itemKey, carving) {
    const gear = deps.getGearInventory();
    if (!gear?.tools?.[itemKey]) return false;
    gear.toolCarvings ||= {};
    if (carving) gear.toolCarvings[itemKey] = carving;
    else delete gear.toolCarvings[itemKey];
    deps.saveGearInventory();
    deps.onToolCarved(itemKey);
    deps.saveMemberWorldData();
    return true;
  }

  function setClothingCarving(copies, carving) {
    for (const item of copies) {
      if (carving) item.carving = carving;
      else delete item.carving;
    }
    deps.saveGearInventory();
    deps.onClothingCarved();
    deps.saveMemberWorldData();
    return true;
  }

  async function openEditor({ title, current, renderPreview, apply }) {
    let initial = resolvePattern(current);
    if (initial && !initial.motifDataUrl && initial.customMotifId) {
      const motifDataUrl = await window.MotifStore?.loadMotif?.(initial.customMotifId);
      if (motifDataUrl) initial = { ...initial, motifDataUrl };
    }
    const library = window.PatternLibrary;
    window.PatternAuthoring?.openEditor({
      title,
      motifHint: 'Draw the lines to carve. Only the wood is cut; metal, cord and ink are left alone.',
      initialPattern: initial,
      initialPatternLibraryId: current?.patternLibraryId || null,
      library: library ? {
        list: () => library.listAvailable(),
        get: id => library.getById(id),
        save: (label, data) => library.saveToLibrary(label, data),
        remove: id => library.removeSaved(id),
      } : null,
      renderPreview: data => renderPreview({ pattern: data }),
      onSave: (data, libraryId) => {
        if (!data || !apply(record(data, libraryId))) return false;
        deps.showToast('Carved into the wood.', true);
        renderList();
        return true;
      },
    });
  }

  function row(label, carving, onCarve, onClear) {
    const element = document.createElement('div');
    element.style.cssText = 'display:flex;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid #3a4a48';
    const name = document.createElement('span');
    name.style.cssText = 'flex:1';
    name.textContent = label + (carving ? ' — carved' : '');
    element.appendChild(name);
    const button = (text, action) => {
      const node = document.createElement('button');
      node.type = 'button'; node.textContent = text;
      node.style.cssText = 'min-height:34px;padding:4px 10px;border:1px solid #78908b;border-radius:6px;background:#22302f;color:#fff';
      node.addEventListener('click', action);
      element.appendChild(node);
    };
    button(carving ? 'Recarve' : 'Carve', onCarve);
    if (carving) button('Plane smooth', onClear);
    return element;
  }

  let listGeneration = 0;
  async function renderList() {
    const body = overlay?.querySelector('[data-engraving-list]');
    if (!body) return;
    const generation = ++listGeneration;
    const clothing = await woodenClothing();
    if (generation !== listGeneration || !overlay) return;
    body.replaceChildren();
    for (const itemKey of woodenTools()) {
      const def = deps.TOOL_ITEM_DEFS[itemKey];
      const carving = toolCarving(itemKey);
      body.appendChild(row(def.label, carving, () => openEditor({
        title: `Carve ${def.label}`,
        current: carving,
        renderPreview: draft => window.ToolMetalRecolor.getRecoloredCanvas(def.sprite, { ...deps.toolRecolorOptions(itemKey), carving: draft }),
        apply: next => setToolCarving(itemKey, next),
      }), () => { setToolCarving(itemKey, null); renderList(); }));
    }
    for (const { item, copies } of clothing) {
      const system = window.ClothingWeavingSystem;
      const label = item.label || item.name || system.baseCosmeticId(item);
      body.appendChild(row(label, item.carving, () => openEditor({
        title: `Carve ${label}`,
        current: item.carving,
        renderPreview: draft => system.renderItemPreview(item, draft),
        apply: next => setClothingCarving(copies, next),
      }), () => { setClothingCarving(copies, null); renderList(); }));
    }
    if (!body.childElementCount) body.textContent = 'You own nothing with wood to carve.';
  }

  function close() { overlay?.remove(); overlay = null; }

  function openStation() {
    if (!deps) return false;
    close();
    overlay = document.createElement('div');
    overlay.id = 'woodEngravingStation';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-label', 'Engraving Station');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:9000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.55)';
    overlay.innerHTML = '<div style="width:min(440px,92vw);max-height:80vh;display:flex;flex-direction:column;background:#161f1e;color:#eee;border:1px solid #78908b;border-radius:10px;padding:14px;font:14px sans-serif">'
      + '<div style="display:flex;align-items:center;gap:8px"><strong style="flex:1">Engraving Station</strong><button type="button" data-engraving-close style="min-height:34px;padding:4px 10px;border:1px solid #78908b;border-radius:6px;background:#22302f;color:#fff">Close</button></div>'
      + '<div data-engraving-list style="overflow:auto;margin-top:8px">Looking over your gear…</div></div>';
    overlay.querySelector('[data-engraving-close]').addEventListener('click', close);
    document.body.appendChild(overlay);
    renderList().catch(error => window.__farmLog?.('[engraving] ' + error.message, 'error'));
    return true;
  }

  const api = {
    TOOL_WOOD_HEXES, woodHexesFor, toolHasWood, toolWoodMask, clothingWoodMask, cutPixels,
    resolvePattern, cacheKey, carve, init, openStation, close, toolCarving, setToolCarving, setClothingCarving,
  };
  window.WoodEngraving = api;
})();
