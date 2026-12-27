// Wood engraving (window.WoodEngraving): the Engraving Station carves weaving
// patterns into wooden clothing and into the wooden parts of tools.
//
// Which pixels are wood is read from the untouched source PNG, never from the
// recoloured result, so dyes and metal finishes can't move the carving:
//   * tools    — per-sprite sampled wood hexes (TOOL_WOOD_HEXES). Teal metal,
//     cord grips, bindings and black ink are deliberately not listed.
//   * clothing — every non-outline pixel of a cosmetic authored `material: wood`,
//     except its purple pixel-dye cords.
// Carved masses step darker toward their middles and get the same thick black pattern
// outline as weaving/verdigris. Shading only multiplies the pixel underneath,
// but inside a cut the source art's own shading is somewhat flattened. Each
// black-outline-enclosed cell gets the pattern at its own x offset.
//
// Saves: tools keep gearInventory.toolCarvings[itemKey]; clothing keeps
// item.carving. Both are { pattern } or { patternLibraryId }.
(() => {
  'use strict';

  if (window.WoodEngraving) return;

  const HEX_TOLERANCE = 14; // RGB distance; wide enough for anti-aliasing inside a wood fill, short of the dark teal metal.
  const TOOL_MOTIF_SCALE = 3;
  const TOOL_OUTLINE_WIDTH = 2; // ToolMetalRecolor's verdigris border width, authored on 450px-wide tool sprites.
  const CARVED_SHADING_KEPT = .6; // Share of the source art's own light and shade that survives inside a cut (other patterning keeps all of it).
  const ZONE_LIP = 1, ZONE_BAND = 2, ZONE_CORE = 3; // Inside a cut, outside in.
  const CARVED_LIP = .95, CARVED_CORE = .5; // Brightness of the lip and the deep cut; neither exceeds the wood.
  const CARVED_CORE_SHARE = .38; // Most of a mass inside its lip that may take the darkest tone.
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

  // Chamfer distance from each wood pixel to the nearest `edge` pixel, travelling
  // only through wood. The sprite's own ink, metal and empty space are walls, not
  // edges, so nothing is measured from them; unreachable pixels stay at `far`.
  function woodDistance(wood, edge, width, height) {
    const far = width + height;
    const distance = new Float32Array(wood.length).fill(far);
    for (let p = 0; p < wood.length; p++) if (wood[p] && edge[p]) distance[p] = 0;
    const at = (x, y) => x < 0 || y < 0 || x >= width || y >= height ? far : distance[y * width + x];
    for (const step of [1, -1]) { // Forward pass, then backward.
      for (let n = 0; n < wood.length; n++) {
        const p = step > 0 ? n : wood.length - 1 - n;
        if (!wood[p] || !distance[p]) continue;
        const x = p % width, y = (p / width) | 0;
        distance[p] = Math.min(distance[p], at(x - step, y) + 1, at(x, y - step) + 1, at(x - step, y - step) + 1.414, at(x + step, y - step) + 1.414);
      }
    }
    return distance;
  }

  // Pure: grows carved masses by `radius` within the wood. Half of the pattern
  // outline reaches inward, so without this it would swallow thin motif strokes
  // and leave no floor to darken.
  function widenCarving(carved, wood, width, height, radius) {
    if (!radius) return carved;
    const distance = woodDistance(wood, carved, width, height); // Never widens across the sprite's own ink.
    return carved.map((value, p) => value || (wood[p] && distance[p] <= radius) ? 1 : 0);
  }

  // Pixel lists of each 4-connected region of `mask`.
  function regions(mask, width) {
    const seen = new Uint8Array(mask.length);
    const found = [];
    for (let start = 0; start < mask.length; start++) {
      if (!mask[start] || seen[start]) continue;
      const cell = [start];
      seen[start] = 1;
      for (let n = 0; n < cell.length; n++) {
        const p = cell[n], x = p % width;
        for (const q of [x > 0 ? p - 1 : -1, x < width - 1 ? p + 1 : -1, p - width, p + width]) {
          if (q >= 0 && mask[q] && !seen[q]) { seen[q] = 1; cell.push(q); }
        }
      }
      found.push(cell);
    }
    return found;
  }

  // Per pixel, its connected run of wood's average colour and darkest painted
  // shade. Per run, so a dark grip and a pale shaft never share tones. "Darkest"
  // skips the bottom few percent, which are anti-aliased ink fringe.
  function cellTones(data, wood, width) {
    const tones = new Array(wood.length);
    const luma = p => .2126 * data[p * 4] + .7152 * data[p * 4 + 1] + .0722 * data[p * 4 + 2];
    for (const cell of regions(wood, width)) {
      const average = [0, 0, 0];
      for (const p of cell) for (let c = 0; c < 3; c++) average[c] += data[p * 4 + c] / cell.length;
      const shade = [...cell].sort((m, n) => luma(m) - luma(n))[Math.floor((cell.length - 1) * .05)];
      const tone = { average, darkest: [data[shade * 4], data[shade * 4 + 1], data[shade * 4 + 2]] };
      for (const p of cell) tones[p] = tone;
    }
    return tones;
  }

  // Zone of every visible carved pixel: a light lip beside the outline, a broad
  // mid-dark band, then a darkest core. The core is sized per mass, so the band
  // always covers more of it than the core does, however wide the motif is.
  function carvedZones(carved, outline, depth, width, lipDepth, unreached) {
    const zones = new Uint8Array(carved.length);
    for (const mass of regions(carved, width)) {
      const inner = [];
      for (const p of mass) {
        if (outline?.[p]) continue;
        zones[p] = ZONE_LIP;
        if (depth[p] > lipDepth) inner.push(p);
      }
      if (!inner.length) continue;
      const sorted = inner.map(p => depth[p]).sort((m, n) => m - n);
      const coreAbove = sorted[Math.floor((sorted.length - 1) * (1 - CARVED_CORE_SHARE))];
      for (const p of inner) zones[p] = depth[p] > coreAbove || depth[p] >= unreached ? ZONE_CORE : ZONE_BAND;
    }
    return zones;
  }

  // Pure: cuts `carved` pixels into `data` in place. Each carved mass is darker
  // than the wood around it, stepping down toward its middle, with extra shadow on
  // the upper-left wall; `outline` pixels are then inked solid black. `rim` is how
  // far the outline reaches into a mass, so the tones start inside it.
  function cutPixels(data, wood, carved, width, height, { outline = null, rim = 0, band = 4 } = {}) {
    const uncut = wood.map((value, p) => value && !carved[p] ? 1 : 0); // Only these border the new outlines.
    const depth = woodDistance(wood, uncut, width, height);
    const tones = cellTones(data, wood, width); // Read before any pixel is changed.
    const zones = carvedZones(carved, outline, depth, width, rim + Math.max(1, Math.round(band / 4)), width + height);
    const wall = Math.max(1, Math.round(rim + band / 2));
    // Whether (x, y) is carved (or uncut) wood of the same cell as `p`: the wall
    // shadow and lit lip belong to new edges, never to the sprite's own lines.
    const sameCell = (x, y, p, mask) => x >= 0 && y >= 0 && x < width && y < height && !!mask[y * width + x] && tones[y * width + x] === tones[p];
    let cut = 0;
    for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p++) {
      if (!wood[p]) continue;
      const i = p * 4;
      let factor = 1;
      if (carved[p]) {
        cut++;
        const { average, darkest } = tones[p];
        const shadow = sameCell(x - wall, y - wall, p, uncut) ? .85 : 1;
        for (let c = 0; c < 3; c++) {
          const flattened = average[c] + (data[i + c] - average[c]) * CARVED_SHADING_KEPT;
          const deep = flattened * CARVED_CORE * shadow;
          data[i + c] = zones[p] === ZONE_CORE ? deep
            : zones[p] === ZONE_BAND ? (darkest[c] + deep) / 2 // Halfway between the art's darkest shade and the deep cut.
              : flattened * CARVED_LIP * shadow;
        }
        if (outline?.[p]) data[i] = data[i + 1] = data[i + 2] = 0;
        continue;
      } else if (sameCell(x - wall, y - wall, p, carved)) factor = 1.25; // Lower-right lip catches light.
      if (outline?.[p]) factor = 0;
      if (factor === 1) continue;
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

  // What the compositor cuts its pattern cells from: every visible pixel except
  // black ink, so each outline-enclosed region is its own cell whatever its colour.
  function cellStencil(data) {
    const stencil = new Uint8ClampedArray(data.length);
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128 || Math.max(data[i], data[i + 1], data[i + 2]) <= OUTLINE_MAX) continue;
      stencil[i] = stencil[i + 1] = stencil[i + 2] = 192; // Mid gray is always eligible ink ground, however dark the wood.
      stencil[i + 3] = 255;
    }
    return stencil;
  }

  // Returns `base` itself when there is nothing to carve, otherwise a new canvas
  // (the inputs are shared caches and are never painted on).
  async function carve(base, source, carving, { kind = 'tool', spritePath = '' } = {}) {
    const pattern = resolvePattern(carving);
    const hexes = kind === 'tool' ? woodHexesFor(spritePath) : null;
    if (!base || !source || !pattern || (kind === 'tool' && !hexes)) return base;
    const weaving = window.ClothingWeavingSystem;
    const compositor = weaving?.applyPatternStackToTintedImage;
    if (!compositor) return base;
    const [width, height] = sizeOf(base);
    const sourcePixels = canvasOf(source, width, height).getContext('2d').getImageData(0, 0, width, height).data;
    const wood = kind === 'tool' ? toolWoodMask(sourcePixels, hexes) : clothingWoodMask(sourcePixels);
    if (!wood.includes(1)) return base;
    const stencil = Object.assign(document.createElement('canvas'), { width, height });
    const stencilCtx = stencil.getContext('2d');
    const flat = stencilCtx.createImageData(width, height);
    flat.data.set(cellStencil(sourcePixels));
    stencilCtx.putImageData(flat, 0, 0);
    // Tool art is several times the resolution of garment art, so the same authored scale needs a larger motif to read as carving.
    const placed = kind === 'tool' ? { ...pattern, usageScaleMultiplier: (Number(pattern.usageScaleMultiplier) || 1) * TOOL_MOTIF_SCALE } : pattern;
    const ink = await compositor(stencil, [placed], '#000000', 'wood-carving', stencil, 'wood-carving', { inkOnly: true, cellShiftX: Math.max(1, Math.round(width / 30)), cache: false });
    if (!ink || ink === stencil) return base; // Unresolvable motif: leave the wood alone rather than cut all of it.
    const inkPixels = ink.getContext('2d').getImageData(0, 0, width, height).data;
    const carved = new Uint8Array(wood.length);
    for (let p = 0; p < carved.length; p++) carved[p] = wood[p] && inkPixels[p * 4 + 3] > 16 ? 1 : 0;
    const out = canvasOf(base, width, height);
    const outCtx = out.getContext('2d');
    const image = outCtx.getImageData(0, 0, width, height);
    // Same line weight as the other patterning systems: verdigris on tools, weaving on garments.
    const lineWidth = kind === 'tool'
      ? TOOL_OUTLINE_WIDTH * Math.min(1, Math.min(width, height) / 450)
      : weaving.scaledOutlineWidth(1, placed, 'woven-motif', width, height);
    const radius = Math.max(1, Math.round(lineWidth * 5)), rim = Math.floor(radius / 2);
    const masses = widenCarving(carved, wood, width, height, rim);
    const outline = weaving.buildPatternOutlineMask(masses, wood, width, height, lineWidth);
    cutPixels(image.data, wood, masses, width, height, { outline, rim, band: Math.max(2, Math.round(radius * .6)) });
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

  // The station reuses the loom's panel classes (and so its theme), and registers
  // as the same kind of dialog so ControllerUI drives it the same way.
  async function stationPieces() {
    const tools = woodenTools().map(itemKey => {
      const def = deps.TOOL_ITEM_DEFS[itemKey];
      return {
        id: 'tool:' + itemKey,
        label: def.label,
        carving: () => toolCarving(itemKey),
        render: draft => window.ToolMetalRecolor.getRecoloredCanvas(def.sprite, { ...deps.toolRecolorOptions(itemKey), carving: draft }),
        apply: next => setToolCarving(itemKey, next),
      };
    });
    const clothing = (await woodenClothing()).map(({ item, copies }, index) => {
      const system = window.ClothingWeavingSystem;
      return {
        id: 'clothing:' + (item.uid || index),
        label: item.label || item.name || system.baseCosmeticId(item),
        carving: () => item.carving || null,
        render: draft => system.renderItemPreview(item, draft),
        apply: next => setClothingCarving(copies, next),
      };
    });
    return [...tools, ...clothing];
  }

  // Tool sprites are mostly empty canvas; trim to the art so the carving reads.
  function trimmed(canvas) {
    const { width, height } = canvas;
    const data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
    let left = width, top = height, right = -1, bottom = -1;
    for (let y = 0, i = 3; y < height; y++) for (let x = 0; x < width; x++, i += 4) {
      if (data[i] < 16) continue;
      left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
    }
    if (right < 0) return canvas;
    const out = Object.assign(document.createElement('canvas'), { width: right - left + 1, height: bottom - top + 1 });
    out.getContext('2d').drawImage(canvas, left, top, out.width, out.height, 0, 0, out.width, out.height);
    return out;
  }

  async function editable(pattern) {
    if (!pattern || pattern.motifDataUrl || !pattern.customMotifId) return pattern;
    const motifDataUrl = await window.MotifStore?.loadMotif?.(pattern.customMotifId);
    return motifDataUrl ? { ...pattern, motifDataUrl } : pattern;
  }

  function close() { overlay?.remove(); overlay = null; }

  function openStation() {
    if (!deps) return false;
    close();
    window.ClothingWeavingSystem?.injectStationStyles?.();
    const root = document.createElement('div');
    overlay = root;
    root.id = 'woodEngravingStation';
    root.className = 'loomcraft-overlay';
    root.setAttribute('data-ctrl-panel', '');
    root.innerHTML = `
      <style>@media(min-width:681px){#woodEngravingStation .loomcraft-preview img{max-width:260px;max-height:340px}}</style>
      <div class="loomcraft-panel" role="dialog" aria-modal="true" aria-label="Engraving Station">
        <div class="loomcraft-head"><h2>🪚 Engraving Station</h2><button class="loomcraft-close" type="button" aria-label="Close">✕</button></div>
        <div class="loomcraft-body">
          <div>
            <div class="loomcraft-card loomcraft-operation"><h3>Piece to carve</h3><div class="loomcraft-field"><label>Wooden tool or clothing</label><select data-field="piece"></select></div><div class="loomcraft-note" data-piece-note>Looking over your gear…</div></div>
            <div class="loomcraft-card"><h3>Carving pattern</h3><div class="loomcraft-field"><label>Saved or unlocked pattern</label><select data-field="pattern"></select></div><div class="loomcraft-field"><button type="button" data-act="author">Create / edit pattern</button></div><div class="loomcraft-note">Only the wood is cut; metal, cord and ink are left alone.</div></div>
          </div>
          <div class="loomcraft-preview-column"><div class="loomcraft-card"><h3>Preview</h3><div class="loomcraft-preview" data-preview><span class="loomcraft-note">Loading preview…</span></div></div><button class="loomcraft-craft" type="button" data-act="carve" disabled>Carve</button><div class="loomcraft-pattern-actions" style="margin-top:8px"><button class="loomcraft-craft" type="button" data-act="plane" disabled>Plane smooth</button></div></div>
        </div>
      </div>`;
    document.body.appendChild(root);
    const find = selector => root.querySelector(selector);
    const pieceSelect = find('[data-field="piece"]'), patternSelect = find('[data-field="pattern"]');
    const preview = find('[data-preview]'), note = find('[data-piece-note]');
    const carveButton = find('[data-act="carve"]'), planeButton = find('[data-act="plane"]'), authorButton = find('[data-act="author"]');
    let pieces = [], piece = null, draft = null, revision = 0; // `draft` is the chosen, not yet carved, record.
    authorButton.disabled = true;

    const relabel = () => { for (const option of pieceSelect.options) if (option.value === piece.id) option.textContent = piece.label + (piece.carving() ? ' (Carved)' : ''); };
    const showMessage = text => { preview.innerHTML = `<span class="loomcraft-note">${text}</span>`; };

    async function refreshPreview() {
      const request = ++revision;
      const carving = piece.carving();
      carveButton.disabled = !draft;
      planeButton.disabled = !carving;
      note.textContent = carving ? 'Carved. Carve again to replace the pattern, or plane it smooth.' : 'Uncarved.';
      showMessage('Rendering…');
      try {
        const canvas = await piece.render(draft);
        if (overlay !== root || request !== revision) return;
        if (!canvas) return showMessage('No sprite preview is mapped for this piece.');
        const img = document.createElement('img');
        img.src = trimmed(canvas).toDataURL('image/png');
        img.alt = `${piece.label} carving preview`;
        img.style.imageRendering = 'auto';
        preview.replaceChildren(img);
      } catch (error) {
        if (overlay !== root || request !== revision) return;
        window.__farmLog?.('[engraving] ' + error.message, 'error');
        showMessage('Preview unavailable.');
      }
    }

    function fillPatterns() {
      patternSelect.replaceChildren();
      const add = (value, label) => patternSelect.appendChild(Object.assign(document.createElement('option'), { value, textContent: label }));
      add('', 'None');
      if (draft?.pattern) add('__custom', 'Custom');
      const entries = window.PatternLibrary?.listAvailable?.() || [];
      for (const entry of entries) add(entry.id, entry.label);
      const id = draft?.patternLibraryId;
      if (id && !entries.some(entry => entry.id === id)) add(id, `Saved pattern (${id})`);
      patternSelect.value = draft ? (id || '__custom') : '';
    }

    function choosePiece(id) {
      piece = pieces.find(entry => entry.id === id) || pieces[0];
      pieceSelect.value = piece.id;
      draft = piece.carving();
      authorButton.disabled = false;
      fillPatterns();
      return refreshPreview();
    }

    pieceSelect.onchange = () => choosePiece(pieceSelect.value);
    patternSelect.onchange = () => {
      const value = patternSelect.value;
      if (value !== '__custom') draft = value ? { patternLibraryId: value } : null;
      else draft = piece.customDraft;
      refreshPreview();
    };
    authorButton.onclick = async () => {
      const target = piece;
      const initial = await editable(resolvePattern(draft));
      if (overlay !== root || piece !== target) return;
      const library = window.PatternLibrary;
      window.PatternAuthoring?.openEditor({
        title: `Carve pattern — ${target.label}`,
        motifHint: 'Draw the shapes to carve. Only the wood is cut; metal, cord and ink are left alone.',
        initialPattern: initial,
        initialPatternLibraryId: draft?.patternLibraryId || null,
        library: library ? {
          list: () => library.listAvailable(),
          get: id => library.getById(id),
          save: (label, data) => library.saveToLibrary(label, data),
          remove: id => library.removeSaved(id),
        } : null,
        renderPreview: data => target.render({ pattern: data }),
        onSave: (data, libraryId) => {
          if (!data || overlay !== root || piece !== target) return false;
          draft = record(data, libraryId);
          target.customDraft = draft.pattern ? draft : target.customDraft;
          fillPatterns();
          refreshPreview();
          return true;
        },
      });
    };
    carveButton.onclick = () => {
      if (!draft || !piece.apply(draft)) return;
      deps.showToast('Carved into the wood.', true);
      relabel();
      refreshPreview();
    };
    planeButton.onclick = () => {
      if (!piece.carving() || !piece.apply(null)) return;
      draft = null;
      relabel();
      fillPatterns();
      refreshPreview();
    };
    find('.loomcraft-close').onclick = close;
    root.addEventListener('pointerdown', event => { if (event.target === root) close(); });

    stationPieces().then(list => {
      if (overlay !== root) return;
      pieces = list;
      if (!pieces.length) {
        note.textContent = 'You own nothing with wood to carve.';
        return showMessage('Nothing to preview.');
      }
      for (const entry of pieces) {
        entry.customDraft = entry.carving()?.pattern ? entry.carving() : null;
        pieceSelect.appendChild(Object.assign(document.createElement('option'), { value: entry.id, textContent: entry.label + (entry.carving() ? ' (Carved)' : '') }));
      }
      return choosePiece(pieces[0].id);
    }).catch(error => window.__farmLog?.('[engraving] ' + error.message, 'error'));
    return true;
  }

  const api = {
    TOOL_WOOD_HEXES, woodHexesFor, toolHasWood, toolWoodMask, clothingWoodMask, cellStencil, widenCarving, cutPixels,
    resolvePattern, cacheKey, carve, init, openStation, close, toolCarving, setToolCarving, setClothingCarving,
  };
  window.WoodEngraving = api;
})();
