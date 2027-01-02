// Wood engraving (window.WoodEngraving): the Engraving Station carves weaving
// patterns into wooden clothing and into the wooden parts of tools.
//
// Which pixels are wood is read from the untouched source PNG, never from the
// recoloured result, so dyes and metal finishes can't move the carving:
//   * tools    — per-sprite sampled wood hexes (TOOL_WOOD_HEXES). Teal metal,
//     cord grips, bindings and black ink are deliberately not listed.
//   * clothing — eligible wooden layers (whole wood garments, explicit wood layers,
//     or varnish-channel layers of mixed garments); ink and purple cords stay protected.
// Carved masses step darker toward their middles and get the same thick black pattern
// outline as weaving/verdigris. A cut subtracts darkness from the art
// underneath, keeping its painted shadows but not its highlights. Each
// black-outline-enclosed cell gets the pattern at its own x offset.
//
// Saves: tools keep gearInventory.toolCarvings[itemKey]; clothing keeps
// item.carving. Both are { pattern } or { patternLibraryId }, plus optional depth, meshScale and a per-piece frame override.
(() => {
  'use strict';

  if (window.WoodEngraving) return;

  const HEX_TOLERANCE = 14; // RGB distance; wide enough for anti-aliasing inside a wood fill, short of the dark teal metal.
  const TOOL_MOTIF_SCALE = 3;
  const TOOL_OUTLINE_WIDTH = 2; // ToolMetalRecolor's verdigris border width, authored on 450px-wide tool sprites.
  const ZONE_LIP = 1, ZONE_BAND = 2, ZONE_CORE = 3; // Inside a cut, outside in.
  const CARVED_LIP_SHADE = 5, CARVED_CORE_SHADE = 46; // Levels (of 255) subtracted beside an outline and in the deep cut.
  const CARVED_SHADOW_STRENGTH = 1.5; // How strongly the sprite's own painted shadows show inside a cut.
  // Carve depth, the player's per-carving choice (percent). It only adds the same
  // amount of light to every zone, so the steps between them never change.
  const DEPTH = Object.freeze({ min: 70, max: 100, step: 10, standard: 70 });
  const PRE_THIN_PX = 8, PRE_PATTERN_SCALE = .6; // Engraving-only offsets applied at raster time, never written to reusable motifs.
  const PATTERN_SCALE = Object.freeze({ min: .4, max: 3.2, step: .01, standard: 1 }); // Same normalized scale as PatternAuthoring.
  const FRAME_SHAPES = ['square', 'brick', 'diamond', 'triangle', 'trapezoid']; // Same set as PatternAuthoring's crop shapes.
  const FRAME_FIELDS = [
    { key: 'frameX', label: 'Frame X', min: -230, max: 230, step: 1, unit: 'px' },
    { key: 'frameY', label: 'Frame Y', min: -230, max: 230, step: 1, unit: 'px' },
    { key: 'frameRotationDeg', label: 'Frame rotation', min: -180, max: 180, step: 1, unit: '°' },
    { key: 'frameScale', label: 'Frame scale', min: .05, max: 6, step: .01, unit: '×' },
  ]; // Source-space crop controls, matching the editor's 230px sketch; .05 supports the shared reroll minimum.
  function depthOf(carving) {
    const depth = Number(carving?.depth ?? DEPTH.standard);
    return Number.isFinite(depth) ? Math.max(DEPTH.min, Math.min(DEPTH.max, depth)) : DEPTH.standard;
  }
  function depthOptions() {
    let html = '';
    for (let depth = DEPTH.min; depth <= DEPTH.max; depth += DEPTH.step) html += `<option value="${depth}">${depth}%${depth === DEPTH.standard ? ' (standard)' : ''}</option>`;
    return html;
  }
  const liftFor = carving => Math.round(48 * (1 - depthOf(carving) / 100));
  const CARVED_CORE_SHARE = .38; // Most of a mass inside its lip that may take the darkest tone.
  const LIP_PIXELS = 1.5; // Width of the light lip between an outline and the mid band.
  const SOFT_INK_MAX = 64; // Brightest channel of the soft edge around authored ink.
  const SPECK = 24; // Wood patches under this many pixels are stray colour matches.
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

  // Material membership is authored, not guessed from current dye RGB or a layer's name.
  function clothingLayerHasWood(cosmeticId, config, layer) {
    if (!config || !layer || ['BODY', 'NONE'].includes(layer.paletteKey)) return false;
    if (layer.materialKind) return layer.materialKind === 'wood'; // Explicit layer material overrides article-wide material.
    if (config.material === 'wood') return true;
    return layer.paletteKey === 'A' && window.ClothingDyeGroups?.groupFor?.(cosmeticId, 'A') === 'varnish'; // Hachutukara wood may be named base OR trim.
  }

  function toolGroup(def) {
    return def?.isInstrument || def?.slots?.includes('instrument') ? 'Instruments' : 'Weapons / Tools'; // Canonical equipment-slot classification, not sprite naming.
  }

  // Listed colours find the wood; then every painted pixel of a mostly-wood cell
  // (black-ink or empty-space bounded) counts, so the soft pixels between two
  // shades don't leave dotted holes. Stray matches elsewhere are dropped.
  function toolWoodMask(data, hexes, width = data.length >> 2) {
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
    const painted = new Uint8Array(mask.length);
    for (let p = 0, i = 0; p < mask.length; p++, i += 4) {
      painted[p] = data[i + 3] >= 128 && Math.max(data[i], data[i + 1], data[i + 2]) > OUTLINE_MAX && data[i + 1] - data[i] <= 12 ? 1 : 0;
    }
    for (const cell of regions(painted, width)) {
      let matched = 0;
      for (const p of cell) matched += mask[p];
      if (matched * 2 > cell.length) { for (const p of cell) mask[p] = 1; }
    }
    const solid = p => mask[p - 1] && mask[p + 1] && mask[p - width] && mask[p + width]; // Not a hairline on the ink's soft edge.
    for (const patch of regions(mask, width)) if (patch.length < SPECK || !patch.some(solid)) { for (const p of patch) mask[p] = 0; }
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

  // Pure: drops carved slivers, and fills uncut pinholes, smaller than `area`.
  function tidyCarving(carved, wood, width, area) {
    const tidy = carved.slice();
    for (const mass of regions(tidy, width)) if (mass.length < area) { for (const p of mass) tidy[p] = 0; }
    const uncut = wood.map((value, p) => value && !tidy[p] ? 1 : 0);
    for (const hole of regions(uncut, width)) if (hole.length < area) { for (const p of hole) tidy[p] = 1; }
    return tidy;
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
  function carvedZones(carved, outline, depth, fromOutline, width, unreached) {
    const zones = new Uint8Array(carved.length);
    for (const mass of regions(carved, width)) {
      const inner = [];
      for (const p of mass) {
        if (outline?.[p]) continue;
        zones[p] = ZONE_LIP;
        if (fromOutline[p] > LIP_PIXELS) inner.push(p); // Measured from the drawn line, so the lip is unbroken.
      }
      if (!inner.length) continue;
      const sorted = inner.map(p => depth[p]).sort((m, n) => m - n);
      const coreAbove = sorted[Math.floor((sorted.length - 1) * (1 - CARVED_CORE_SHARE))];
      for (const p of inner) zones[p] = depth[p] > coreAbove || depth[p] >= unreached ? ZONE_CORE : ZONE_BAND;
    }
    return zones;
  }

  // Feathers a per-pixel weight like a soft brush edge: repeated 3x3 averaging that
  // only reads the carved, un-inked pixels, so nothing bleeds into lines or wood.
  function feather(weight, inside, width, passes) {
    let current = weight;
    for (let pass = 0; pass < passes; pass++) {
      const next = current.slice();
      for (let p = 0; p < current.length; p++) {
        if (!inside[p]) continue;
        let sum = 0, count = 0;
        for (const row of [p - width, p, p + width]) for (let q = row - 1; q <= row + 1; q++) {
          if (inside[q]) { sum += current[q]; count++; }
        }
        next[p] = sum / count;
      }
      current = next;
    }
    return current;
  }

  // Pure: inks one-pixel notches in a drawn outline, and tiny pockets of wood
  // trapped inside it, both of which would show as bright dots against the black.
  function closeNotches(outline, wood, width) {
    const closed = outline.slice();
    for (let p = 0; p < outline.length; p++) {
      if (wood[p] && !outline[p] && (outline[p - 1] || 0) + (outline[p + 1] || 0) + (outline[p - width] || 0) + (outline[p + width] || 0) >= 3) closed[p] = 1;
    }
    for (const pocket of regions(wood.map((value, p) => value && !closed[p] ? 1 : 0), width)) {
      if (pocket.length < SPECK && pocket.some(p => closed[p - 1] || closed[p + 1] || closed[p - width] || closed[p + width])) { for (const p of pocket) closed[p] = 1; }
    }
    return closed;
  }

  // Pure: runs outlines on through the soft, near-black edge of the sprite's own
  // ink, so a generated line meets the authored one without a seam.
  function bridgeInk(outline, source, wood, width, reach) {
    let lines = outline;
    for (let step = 0; step < reach; step++) {
      const next = lines.slice();
      for (let p = 0, i = 0; p < lines.length; p++, i += 4) {
        if (lines[p] || wood[p] || source[i + 3] < 8) continue;
        if (Math.max(source[i], source[i + 1], source[i + 2]) > SOFT_INK_MAX || source[i + 1] - source[i] > 12) continue;
        for (const q of [p - width - 1, p - width, p - width + 1, p - 1, p + 1, p + width - 1, p + width, p + width + 1]) {
          if (lines[q]) { next[p] = 1; break; }
        }
      }
      lines = next;
    }
    return lines;
  }

  // Pure: cuts `carved` pixels into `data` in place. Each carved mass is darker
  // than the wood around it, stepping down toward its middle; `outline` pixels
  // are then inked solid black.
  function cutPixels(data, wood, carved, width, height, { outline = null, soften = 2, lift = liftFor(), shadingData = null } = {}) {
    const uncut = wood.map((value, p) => value && !carved[p] ? 1 : 0); // Only these border the new outlines.
    const depth = woodDistance(wood, uncut, width, height);
    const fromOutline = woodDistance(wood, outline || uncut, width, height);
    const zones = carvedZones(carved, outline, depth, fromOutline, width, width + height);
    const inside = carved.map((value, p) => value && !outline?.[p] ? 1 : 0);
    const coreWeight = feather(Float32Array.from(zones, zone => zone === ZONE_CORE ? 1 : 0), inside, width, soften);
    const lipWeight = feather(Float32Array.from(zones, zone => zone === ZONE_LIP ? 1 : 0), inside, width, soften);
    const cut = shadeCutPixels(data, wood, carved, width, outline, coreWeight, lipWeight, lift); // Shared geometry for dyed art and the optional undyed weaving shade source.
    if (shadingData && shadingData !== data) shadeCutPixels(shadingData, wood, carved, width, outline, coreWeight, lipWeight, lift);
    return cut;
  }

  function shadeCutPixels(data, wood, carved, width, outline, coreWeight, lipWeight, lift) {
    const tones = cellTones(data, wood, width); // Read before painting, independently for dyed and original art.
    let cut = 0;
    for (let p = 0; p < wood.length; p++) {
      const i = p * 4;
      if (outline?.[p]) data[i] = data[i + 1] = data[i + 2] = 0; // Lines may run past the wood, into the sprite's ink.
      if (!wood[p]) continue;
      if (carved[p]) {
        cut++;
        const { average, darkest } = tones[p];
        for (let c = 0; c < 3; c++) {
          // Darkness is subtracted from the art, so its painted shadows deepen with the cut; its highlights are planed away.
          const shadowed = average[c] + Math.min(0, data[i + c] - average[c]) * CARVED_SHADOW_STRENGTH;
          const deep = Math.min(CARVED_CORE_SHADE, average[c] * .75); // Capped so very dark wood isn't crushed flat.
          const band = (average[c] - darkest[c] + deep) / 2; // Lands halfway between the darkest painted shade and the deep cut.
          const shade = band + (deep - band) * coreWeight[p] + (Math.min(CARVED_LIP_SHADE, deep) - band) * lipWeight[p];
          data[i + c] = shadowed - shade + lift;
        }
        if (outline?.[p]) data[i] = data[i + 1] = data[i + 2] = 0;
      }
    }
    return cut;
  }

  function resolvePattern(carving) {
    return carving?.pattern || (carving?.patternLibraryId ? window.PatternLibrary?.getById?.(carving.patternLibraryId) : null) || null;
  }

  function scaleOf(carving, pattern = resolvePattern(carving)) {
    const scale = Number(carving?.meshScale ?? pattern?.meshScale ?? PATTERN_SCALE.standard);
    return Number.isFinite(scale) ? Math.max(PATTERN_SCALE.min, Math.min(PATTERN_SCALE.max, scale)) : PATTERN_SCALE.standard;
  }

  // Snapshot only the frame fields, migrating old reusable definitions exactly like the compositor.
  function frameOf(carving, pattern = resolvePattern(carving)) {
    if (!pattern) return null;
    const modern = !!pattern.frameShape; // Legacy patterns used patternScale/translateX/Y to describe the crop.
    const fields = {
      frameShape: modern ? pattern.frameShape : pattern.repeatMode === 'grid' ? 'square' : 'triangle',
      frameX: modern ? pattern.frameX : pattern.translateX,
      frameY: modern ? pattern.frameY : pattern.translateY,
      frameRotationDeg: modern ? pattern.frameRotationDeg : pattern.patternRotationDeg,
      frameScale: modern ? pattern.frameScale : pattern.patternScale,
      frameRandomBaseScale: pattern.frameRandomBaseScale,
      ...carving?.frame,
    };
    const number = (value, fallback) => Number.isFinite(Number(value)) && value != null ? Number(value) : fallback;
    const baseline = number(fields.frameRandomBaseScale, 0); // Stored with a reroll to avoid cumulative shrinkage after reopening.
    return {
      frameShape: FRAME_SHAPES.includes(fields.frameShape) ? fields.frameShape : 'square',
      frameX: number(fields.frameX, 0),
      frameY: number(fields.frameY, 0),
      frameRotationDeg: number(fields.frameRotationDeg, 0),
      frameScale: Math.max(.05, number(fields.frameScale, 1) || 1),
      frameRandomBaseScale: baseline > 0 ? baseline : null,
    };
  }

  function effectivePattern(carving, pattern = resolvePattern(carving)) {
    if (!pattern) return null;
    return { ...pattern, ...(carving?.frame ? frameOf(carving, pattern) : {}), meshScale: scaleOf(carving, pattern) };
  }

  function updateFrame(carving, patch) {
    const frame = frameOf(carving); // A separate record avoids changing a reusable library entry or custom motif.
    if (!frame) return carving;
    return { ...carving, frame: { ...frame, ...patch, ...(Object.hasOwn(patch, 'frameScale') && !Object.hasOwn(patch, 'frameRandomBaseScale') ? { frameRandomBaseScale: null } : {}) } };
  }

  function randomizeCarvingFrame(carving, rnd = Math.random) {
    const pattern = effectivePattern(carving);
    const randomized = pattern && window.PatternQuickControls?.randomizeFrame?.(pattern, rnd); // Shared shrink-only scale and full-circle rotation algorithm.
    return randomized ? { ...carving, frame: frameOf(null, randomized) } : carving;
  }

  // Keep authored settings and the per-piece override separate from the invisible engraving adjustments.
  function carvingPattern(carving, kind, pattern = resolvePattern(carving)) {
    if (!pattern) return null;
    const thin = Number(pattern.motifThinPx); // Existing source-space signed thinning setting.
    const multiplier = Number(pattern.usageScaleMultiplier); // Preserve caller-specific motif density, including the tool-resolution compensation.
    return {
      ...effectivePattern(carving, pattern),
      motifThinPx: (Number.isFinite(thin) ? thin : 0) + PRE_THIN_PX,
      meshScale: scaleOf(carving, pattern),
      usageScaleMultiplier: (Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 1) * PRE_PATTERN_SCALE * (kind === 'tool' ? TOOL_MOTIF_SCALE : 1),
    };
  }

  function cacheKey(carving) { return carving ? JSON.stringify([carving.patternLibraryId || null, resolvePattern(carving), depthOf(carving), scaleOf(carving), carving.frame ? frameOf(carving) : null]) : ''; }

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
  async function carve(base, source, carving, options = {}) {
    return (await carveLayers(base, source, carving, options)).canvas;
  }

  // For combined engraving/weaving, return one rasterized carving plus the undyed shade reference and mass geometry.
  // No second motif raster, distance transform or outline computation; ordinary engravings don't allocate the extra mask.
  async function carveLayers(base, source, carving, { kind = 'tool', spritePath = '', includeShading = false } = {}) {
    const unchanged = { canvas: base, shadingSource: source, engraving: null }; // Every no-op keeps the unmodified source available to weaving.
    const pattern = resolvePattern(carving);
    const hexes = kind === 'tool' ? woodHexesFor(spritePath) : null;
    if (!base || !source || !pattern || (kind === 'tool' && !hexes)) return unchanged;
    const weaving = window.ClothingWeavingSystem;
    const compositor = weaving?.applyPatternStackToTintedImage;
    if (!compositor) return unchanged;
    const [width, height] = sizeOf(base);
    const sourceCanvas = canvasOf(source, width, height), sourceCtx = sourceCanvas.getContext('2d'); // Private original raster, reused as a shade canvas only for combined patterns.
    const sourceImage = sourceCtx.getImageData(0, 0, width, height), sourcePixels = sourceImage.data;
    const wood = kind === 'tool' ? toolWoodMask(sourcePixels, hexes, width) : clothingWoodMask(sourcePixels);
    if (!wood.includes(1)) return unchanged;
    const stencil = Object.assign(document.createElement('canvas'), { width, height });
    const stencilCtx = stencil.getContext('2d');
    const flat = stencilCtx.createImageData(width, height);
    flat.data.set(cellStencil(sourcePixels));
    stencilCtx.putImageData(flat, 0, 0);
    // Tool art is several times the resolution of garment art, so the same authored scale needs a larger motif to read as carving.
    const placed = carvingPattern(carving, kind, pattern);
    const ink = await compositor(stencil, [placed], '#000000', 'wood-carving', stencil, 'wood-carving', { inkOnly: true, cellShiftX: Math.max(1, Math.round(width / 30)), cache: false });
    if (!ink || ink === stencil) return unchanged; // Unresolvable motif: leave the wood alone rather than cut all of it.
    const inkPixels = ink.getContext('2d').getImageData(0, 0, width, height).data;
    const carved = new Uint8Array(wood.length);
    for (let p = 0; p < carved.length; p++) carved[p] = wood[p] && inkPixels[p * 4 + 3] > 16 ? 1 : 0;
    if (!carved.includes(1)) return unchanged; // Pre-thinning can erase narrow motifs; do not turn empty wood cells into cuts.
    const out = canvasOf(base, width, height);
    const outCtx = out.getContext('2d');
    const image = outCtx.getImageData(0, 0, width, height);
    // Same line weight as the other patterning systems: verdigris on tools, weaving on garments.
    const lineWidth = kind === 'tool'
      ? TOOL_OUTLINE_WIDTH * Math.min(1, Math.min(width, height) / 450)
      : weaving.scaledOutlineWidth(1, placed, 'woven-motif', width, height);
    const radius = Math.max(1, Math.round(lineWidth * 5)), rim = Math.floor(radius / 2);
    const masses = tidyCarving(widenCarving(carved, wood, width, height, rim), wood, width, radius * radius);
    const outline = bridgeInk(closeNotches(weaving.buildPatternOutlineMask(masses, wood, width, height, lineWidth), wood, width), sourcePixels, wood, width, rim);
    let cellMask = null, shadeReferences = null; // Original cells and dye normalization survive the cut.
    if (includeShading) {
      cellMask = new Uint8Array(wood.length);
      for (let p = 0, i = 0; p < cellMask.length; p++, i += 4) {
        cellMask[p] = weaving.patternGarmentPixelEligible(sourcePixels[i + 3], Math.max(sourcePixels[i], sourcePixels[i + 1], sourcePixels[i + 2]), false) ? 1 : 0;
      }
      const colorFill = window.ColorFill; // Normalize against the original art, even when engraving covers its brightest highlight.
      if (colorFill?.createShadeReference) shadeReferences = {
        woven: colorFill.createShadeReference(sourcePixels, null, { sampleMask: cellMask }),
        direct: colorFill.createShadeReference(sourcePixels, i => sourcePixels[i + 3] > 8),
      };
    }
    cutPixels(image.data, wood, masses, width, height, { outline, soften: Math.max(1, Math.round(radius * .3)), lift: liftFor(carving), shadingData: includeShading ? sourcePixels : null });
    outCtx.putImageData(image, 0, 0);
    if (base.modularFrame) out.modularFrame = { ...base.modularFrame }; // Held-plane geometry reads this off the canvas.
    if (includeShading) {
      sourceCtx.putImageData(sourceImage, 0, 0);
      return { canvas: out, shadingSource: sourceCanvas, engraving: { cellMask, massMask: masses, outline, shadeReferences } };
    }
    return { canvas: out, shadingSource: source, engraving: null };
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
      if (!system) break;
      const id = system.baseCosmeticId(item); // Resolve the actual cosmetic, not a crafted-instance ID.
      const config = await system.cosmeticConfig(id).catch(() => null);
      if (!config) continue;
      const layers = await system.resolveLayersForCosmetic(id); // Species-aware layer list shared with the actual preview.
      if (layers.some(layer => clothingLayerHasWood(id, config, layer))) rows.push({ item, copies });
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
        itemKey, // Physical assignment key for the equipped-first picker.
        group: toolGroup(def),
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
        clothingKey: item.uid || item, // Distinguishes individually worn garments.
        group: 'Clothing',
        label: item.label || item.name || system.baseCosmeticId(item),
        carving: () => item.carving || null,
        render: draft => system.renderItemPreview(item, draft),
        apply: next => setClothingCarving(copies, next),
      };
    });
    const equipped = window.EquipmentPanel?.equippedGearSnapshot?.(); // Read after async clothing resolution so the latest assignments win.
    return [...tools.filter(piece => piece.group === 'Weapons / Tools'), ...tools.filter(piece => piece.group === 'Instruments'), ...clothing]
      .map(piece => ({ ...piece, equipped: !!(equipped?.toolKeys.has(piece.itemKey) || equipped?.clothingKeys.has(piece.clothingKey)) }))
      .sort((a, b) => Number(b.equipped) - Number(a.equipped));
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

  function frameControlsHTML() {
    const options = FRAME_SHAPES.map(shape => `<option value="${shape}">${shape[0].toUpperCase() + shape.slice(1)}</option>`).join(''); // Same shape names as the full editor.
    return `<div class="loomcraft-field"><button type="button" data-act="randomFrame">Randomize framing</button></div>
      <details data-frame-controls class="pattern-quick-controls" style="margin:7px 0;padding:7px;border:1px solid #627d78;border-radius:8px">
        <summary style="cursor:pointer;font-weight:650;margin-bottom:6px">Frame settings</summary>
        <div class="loomcraft-field"><label for="engravingFrameShape">Frame shape</label><select id="engravingFrameShape" data-frame-shape aria-label="Frame shape">${options}</select></div>
        ${FRAME_FIELDS.map(field => `<div class="loomcraft-field"><label for="engraving-${field.key}">${field.label} <span data-frame-value="${field.key}"></span></label><input id="engraving-${field.key}" type="range" data-frame-field="${field.key}" aria-label="${field.label}" min="${field.min}" max="${field.max}" step="${field.step}"></div>`).join('')}
      </details>`;
  }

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
            <div class="loomcraft-card loomcraft-operation"><h3>Piece to carve</h3><div class="loomcraft-field"><label>Item to engrave</label><select data-field="piece"></select></div><div class="loomcraft-note" data-piece-note>Looking over your gear…</div></div>
            <div class="loomcraft-card"><h3>Carving pattern</h3><div class="loomcraft-field"><label>Saved or unlocked pattern</label><select data-field="pattern"></select></div><div class="loomcraft-field"><label>Carve depth</label><select data-field="depth" aria-label="Carve depth">${depthOptions()}</select></div><div class="loomcraft-field"><label for="engravingPatternScale">Pattern scale <span data-scale-value></span></label><input id="engravingPatternScale" type="range" data-field="scale" aria-label="Pattern scale" min="${PATTERN_SCALE.min}" max="${PATTERN_SCALE.max}" step="${PATTERN_SCALE.step}" value="${PATTERN_SCALE.standard}"></div>${frameControlsHTML()}<div class="loomcraft-field"><button type="button" data-act="author">Create / edit pattern</button></div><div class="loomcraft-note">Only the wood is cut; metal, cord and ink are left alone.</div></div>
          </div>
          <div class="loomcraft-preview-column"><div class="loomcraft-card"><h3>Preview</h3><div class="loomcraft-preview" data-preview><span class="loomcraft-note">Loading preview…</span></div></div><button class="loomcraft-craft" type="button" data-act="carve" disabled>Carve</button><div class="loomcraft-pattern-actions" style="margin-top:8px"><button class="loomcraft-craft" type="button" data-act="plane" disabled>Plane smooth</button></div></div>
        </div>
      </div>`;
    document.body.appendChild(root);
    const find = selector => root.querySelector(selector);
    const pieceSelect = find('[data-field="piece"]'), patternSelect = find('[data-field="pattern"]');
    const preview = find('[data-preview]'), note = find('[data-piece-note]');
    const depthInput = find('[data-field="depth"]');
    const showDepth = depth => { depthInput.value = String(Math.round(depth / DEPTH.step) * DEPTH.step); };
    const scaleInput = find('[data-field="scale"]'), scaleValue = find('[data-scale-value]'); // Outer scale control and its normalized readout.
    const updateScaleLabel = () => { scaleValue.textContent = Number(scaleInput.value).toFixed(2) + '×'; };
    const showScale = carving => {
      scaleInput.value = String(scaleOf(carving));
      scaleInput.disabled = !carving;
      updateScaleLabel();
    };
    const frameControls = find('[data-frame-controls]'), frameShape = find('[data-frame-shape]'), randomFrame = find('[data-act="randomFrame"]'); // Outer frame UI.
    const frameInputs = FRAME_FIELDS.map(field => ({ ...field, input: find(`[data-frame-field="${field.key}"]`), readout: find(`[data-frame-value="${field.key}"]`) })); // Resolve controls once, not during rendering.
    const updateFrameLabel = field => { field.readout.textContent = Number(field.input.value).toFixed(field.key === 'frameScale' ? 2 : 0) + field.unit; };
    const showFrame = carving => {
      const frame = frameOf(carving); // Display the effective crop without baking any of its settings into the source motif.
      frameControls.hidden = randomFrame.hidden = !frame;
      frameShape.disabled = randomFrame.disabled = !frame;
      if (frame) frameShape.value = frame.frameShape;
      for (const field of frameInputs) {
        field.input.disabled = !frame;
        if (!frame) continue;
        const value = frame[field.key]; // Rerolls use full-circle angles; the slider displays the equivalent signed angle.
        field.input.value = String(field.key === 'frameRotationDeg' ? ((value + 180) % 360 + 360) % 360 - 180 : value);
        updateFrameLabel(field);
      }
    };
    window.PatternQuickControls?.addArrowButtons?.(root);
    const chosen = (carving, meshScale = Number(scaleInput.value)) => carving && { ...carving, depth: depthOf({ depth: depthInput.value }), meshScale }; // Both per-piece controls are saved only when carving.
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
        const canvas = await piece.render(chosen(draft));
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
      if (draft?.pattern || piece?.customDraft?.pattern) add('__custom', 'Custom');
      const entries = window.PatternLibrary?.listAvailable?.() || [];
      for (const entry of entries) add(entry.id, entry.label);
      const id = draft?.patternLibraryId;
      if (id && !entries.some(entry => entry.id === id)) add(id, `Saved pattern (${id})`);
      patternSelect.value = draft ? (id || '__custom') : '';
      window.GameChoicePalette?.refresh(patternSelect);
    }

    function choosePiece(id) {
      piece = pieces.find(entry => entry.id === id) || pieces[0];
      pieceSelect.value = piece.id;
      draft = piece.carving();
      if (draft?.pattern) piece.customDraft = draft; // Restore the saved custom pattern when returning to a piece.
      showDepth(depthOf(draft));
      showScale(draft);
      showFrame(draft);
      authorButton.disabled = false;
      fillPatterns();
      return refreshPreview();
    }

    window.GameChoicePalette?.bindPattern(patternSelect,{title:'Carving pattern',getPattern:id=>id==='__custom'?piece?.customDraft?.pattern || draft?.pattern : id===draft?.patternLibraryId ? draft?.pattern || window.PatternLibrary?.getById?.(id) : window.PatternLibrary?.getById?.(id)});
    pieceSelect.onchange = () => choosePiece(pieceSelect.value);
    patternSelect.onchange = () => {
      const value = patternSelect.value;
      if (!piece) return;
      if (value !== '__custom') draft = value ? { patternLibraryId: value } : null;
      else draft = piece.customDraft || null;
      showScale(draft);
      showFrame(draft);
      refreshPreview();
    };
    authorButton.onclick = async () => {
      const target = piece;
      const initialDraft = draft; // Prevent an offloaded motif resolving after the user changes selection.
      const initial = await editable(resolvePattern(initialDraft));
      if (overlay !== root || piece !== target || draft !== initialDraft) return;
      const library = window.PatternLibrary;
      window.PatternAuthoring?.openEditor({
        title: `Carve pattern — ${target.label}`,
        motifHint: 'Draw the shapes to carve. Only the wood is cut; metal, cord and ink are left alone.',
        initialPattern: effectivePattern(initialDraft, initial),
        initialPatternLibraryId: draft?.patternLibraryId || null,
        library: library ? {
          list: () => library.listAvailable(),
          get: id => library.getById(id),
          save: (label, data) => library.saveToLibrary(label, data),
          remove: id => library.removeSaved(id),
        } : null,
        renderPreview: data => target.render(chosen({ pattern: data }, scaleOf({ pattern: data }))),
        onSave: (data, libraryId) => {
          if (!data || overlay !== root || piece !== target) return false;
          draft = { ...record(data, libraryId), meshScale: scaleOf({ pattern: data }), ...(libraryId ? { frame: frameOf(null, data) } : {}) };
          showScale(draft);
          showFrame(draft);
          target.customDraft = draft.pattern ? draft : target.customDraft;
          fillPatterns();
          refreshPreview();
          return true;
        },
      });
    };
    depthInput.onchange = () => { if (piece) refreshPreview(); };
    scaleInput.oninput = updateScaleLabel; // Avoid starting expensive raster jobs on every slider drag event.
    scaleInput.onchange = () => {
      if (!piece || !draft) return;
      draft = { ...draft, meshScale: scaleOf({ meshScale: scaleInput.value }) };
      if (draft.pattern) piece.customDraft = draft;
      refreshPreview();
    };
    const changeFrame = next => {
      if (!piece || !draft || !next || next === draft) return;
      draft = next;
      if (draft.pattern) piece.customDraft = draft;
      showFrame(draft);
      refreshPreview();
    };
    randomFrame.onclick = () => changeFrame(randomizeCarvingFrame(draft));
    frameShape.onchange = () => changeFrame(updateFrame(draft, { frameShape: frameShape.value }));
    for (const field of frameInputs) {
      field.input.oninput = () => updateFrameLabel(field); // Dragging is cheap; preview baking starts only on commit.
      field.input.onchange = () => changeFrame(updateFrame(draft, { [field.key]: Number(field.input.value) }));
    }
    showDepth(DEPTH.standard);
    showScale(null);
    showFrame(null);
    carveButton.onclick = () => {
      if (!draft || !piece.apply(chosen(draft))) return;
      deps.showToast('Carved into the wood.', true);
      relabel();
      refreshPreview();
    };
    planeButton.onclick = () => {
      if (!piece.carving() || !piece.apply(null)) return;
      draft = null;
      showScale(draft);
      showFrame(draft);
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
      for (const label of ['Equipped / Worn', 'Weapons / Tools', 'Instruments', 'Clothing']) {
        const entries = pieces.filter(entry => label === 'Equipped / Worn' ? entry.equipped : !entry.equipped && entry.group === label); // Native select options remain controller-accessible; omit empty sections.
        if (!entries.length) continue;
        const group = Object.assign(document.createElement('optgroup'), { label });
        for (const entry of entries) {
          entry.customDraft = entry.carving()?.pattern ? entry.carving() : null;
          group.appendChild(Object.assign(document.createElement('option'), { value: entry.id, textContent: entry.label + (entry.carving() ? ' (Carved)' : '') }));
        }
        pieceSelect.appendChild(group);
      }
      return choosePiece(pieces[0].id);
    }).catch(error => window.__farmLog?.('[engraving] ' + error.message, 'error'));
    return true;
  }

  const api = {
    TOOL_WOOD_HEXES, woodHexesFor, toolHasWood, toolGroup, clothingLayerHasWood, toolWoodMask, clothingWoodMask, cellStencil, widenCarving, tidyCarving, bridgeInk, cutPixels, depthOf, liftFor,
    resolvePattern, scaleOf, frameOf, effectivePattern, updateFrame, randomizeCarvingFrame, carvingPattern, cacheKey, carve, carveLayers, init, openStation, close, toolCarving, setToolCarving, setClothingCarving, __test: { stationPieces },
  };
  window.WoodEngraving = api;
})();
