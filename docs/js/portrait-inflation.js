// Portrait inflation (window.HobunjiPortraitInflation): the GPU-side twin of the
// Camera Geometry Lab's quilt inflation. See docs/architecture/portrait-inflation.md.
//
// Every opaque cell of the assembled portrait (regions between black outline ink)
// bulges in depth; the silhouette edge stays flat and outlines rise only `seam` of the
// way. Pixels never move in the picture plane, so painted ink and alpha stay exactly as
// authored (visual-authoring.md). Only z changes, in bind space before skinning, exactly
// where the torso wrap and GPU breathing already act.
//
// Cost split:
//   * Once per appearance (when the portrait texture's version changes): two chamfer
//     distance fields (silhouette, ink) from the composite canvas, uploaded as one small
//     half-float texture per face. This is the only CPU work and it is measured in
//     `stats.lastBuildMs`; a GPU jump-flood replacement keeps the same texture contract.
//   * Every frame: one vertex texture fetch + a few ALU ops per portrait vertex, on the GPU.
//     No CPU geometry work, no extra mesh, no extra draw call.
//
// What the texture holds: R = distance (px) to the nearest transparent pixel, G = distance
// to the nearest black-ink pixel, both on a (w+2)x(h+2) grid with a one-texel guard band so
// hardware bilinear equals the lab's sampleDistance (minus its "first pixel stays flat" 1).
// Falloff, seam level and amounts are uniforms, so tuning never rebuilds the texture.
//
// Backends: GLSL (onBeforeCompile) for WebGLRenderer; the same formula as a TSL
// `setupPosition` port (js/node-material-ports.js) for WebGPURenderer.
// Multiplayer: presentation only; nothing here reads or writes game state.
(function (global) {
  'use strict';
  if (global.HobunjiPortraitInflation) return;

  const SEAM_LUMA = 56; // Rec.709 luma below which an opaque pixel is black outline ink (same as the lab).
  const ALPHA_CUTOFF = 0.35;
  // The lab's per-sprite source as the user tuned it: every sprite inflates at x1 (front 10%, seam 20%, edge falloff 40 px);
  // clothing adds its own depth on top. amount = front*scale of portrait height.
  const DEFAULTS = Object.freeze({
    enabled: false,
    // 'full': every sprite inflates (body domes, clothing additives, pants, animal cards). 'simple': only overwear, pauldrons and face masks
    // inflate (their additive over a flat portrait); everything else, pants and animal cards included, stays flat. Layers drawn
    // over an inflated garment still ride on it, so a beard on a poncho does not sink into it.
    mode: 'full',
    front: 0.1, rear: 0.1, scale: 1, seam: 0.2, seamLevel: 1, falloff: 40, falloffScale: 1, quilt: true,
    rim: 0.4, // Black fill where the two halves meet: darkens the last few pixels of the silhouette (0 = off), so an edge-on card reads as a closed seam.
    shadeDark: 0.15, // The most the shading may darken (0.15 = never below 85% of the art's colour; the rim is separate). In game it multiplies on top of the scene's own lighting.
    shade: 0.35, // Fake shading from the baked depth: darkens creases and faces turned from the light, lightens faces turned to it (0 = off).
    cardScale: 12, // Animal cards: their outlined cells are small next to the image-height falloff, so the same settings rise less than on a humanoid portrait; 12 keeps the card depth measured in docs/architecture/portrait-inflation.md (was 3x height x 4).
    // Clothing cells rise by distance from the nearest seam, not by cell size: from the seam level at a black line, over
    // `shelf` px (per 200 of portrait height), to `plateau` of full height, then level. A broad poncho cell and a narrow wrap
    // strip end at the same height; the step at a garment's edge comes from its additive. shelf 40 = off (the lab's
    // original curve, where broad cells keep doming). Body sprites always use the original curve.
    shelf: 6, plateau: 0.25,
    // Side hair and beards inherit the surface they lie on (filled in from the surrounding non-hair depth, with the hair's own
    // outlines kept out of it), then their own shelf ramps in from their edges over `hairBlend` px per 200 (0 = a hard step).
    hairInherit: true, hairBlend: 10,
    // Final evening pass, after everything else (evenOut): smooths the baked surface over `smooth` px per 200 (0 = off), mixing
    // only neighbours within `smoothKeep` of portrait height of each other, so lumps and dents even out while sheer steps (a
    // pauldron or mask on the overwear) and the silhouette stay as they are.
    smooth: 6, smoothKeep: 0.015,
    // Their own offset (fraction of portrait height) on top of what they inherit; a piece's item data can override it.
    sideHairAdd: 0, beardAdd: 0.25, headAdd: 0.05,
    cardFalloff: 3, // Animal cards keep the 300% falloff they were tuned with (when cardShelf is off).
    // Animal cards by distance from seams: one big body cell whose outline is also its silhouette. Both the outline and inner
    // lines climb over `cardShelf` px (per 200 of card height) to `cardDepth` of card height, then level, so legs, tails and
    // ears puff as much as the torso instead of a torso dome with flat limbs. cardShelf 40 = off (cardScale/cardFalloff).
    cardShelf: 10, cardDepth: 0.07,
  });
  const params = { ...DEFAULTS };
  const stats = { portraits: 0, materials: 0, builds: 0, shared: 0, untraced: 0, garments: 0, cards: 0, samples: 0, lastBuildMs: 0, lastBuildPixels: 0, totalBuildMs: 0 };
  const stateByMaterial = new WeakMap(); // material -> {side, height, texture, version, width, height_px, owner}
  const patched = new WeakSet();
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const finite = (v, f) => (Number.isFinite(Number(v)) ? Number(v) : f);

  // --- Sprite owners (which sprite drew each pixel) -------------------------------------------------
  // Appearance bakes ask portrait-utils for a sprite trace (traceFor); the finished trace is filed against the
  // composite canvas (noteTrace). Blink/expression/breathing refreshes reuse the same profile and are not traced.
  const traces = new WeakMap(); // canvas -> {sig, trace, rev}
  let traceRev = 0, overrideRev = 0, paramsRev = 0;
  const SKIP_TRACE = ['onlyOverwear', 'onlyHeadSprite', 'omitHeadSpriteAndCosmetics', 'hatOnly', 'headCosmeticsOnly', 'overwearSplit'];
  function traceFor(canvas, profile, options) {
    if (!params.enabled || !canvas || !profile || canvas.width < 64 || canvas.width !== canvas.height && canvas.width < 96) return null;
    if (SKIP_TRACE.some(k => options?.[k])) return null;
    let sig = '';
    try { sig = JSON.stringify(profile) + '|' + (options?.portraitView || ''); } catch (e) { return null; }
    const prev = traces.get(canvas);
    if (prev && prev.sig === sig && prev.trace.width === canvas.width && prev.trace.height === canvas.height) return null; // Same outfit: keep its owners.
    const trace = { width: canvas.width, height: canvas.height, keys: [], kinds: [], roles: [], owner: new Int32Array(canvas.width * canvas.height), ready: false };
    traces.set(canvas, { sig, trace, rev: 0, pending: true });
    return trace;
  }
  function noteTrace(canvas, trace) {
    const entry = traces.get(canvas);
    if (entry && entry.trace === trace) { entry.pending = false; entry.rev = ++traceRev; return; }
    traces.set(canvas, { sig: null, trace, rev: ++traceRev, pending: false }); // Supplied by a caller (the lab).
  }
  // Per-sprite settings from item data / the lab: match is a layer URL, its file name, or a file-name fragment.
  // spec: {mode:'inflate'|'flat', scale, seam, falloff, add, shelf?, plateau?, blend?} (multipliers on the shared settings,
  // add = fraction of portrait height; shelf/blend px per 200 of portrait height, plateau a fraction). addSide 'front' | 'rear':
  // the add applies on that half of the portrait only (back hairstyles thicken the back of the head, front ones the face side).
  const overrides = new Map();
  function setSpriteInflation(match, spec) {
    if (!match) return;
    if (spec == null) { overrides.delete(String(match)); overrideRev++; return; }
    const o = { mode: spec.mode === 'flat' ? 'flat' : 'inflate', scale: finite(spec.scale, 1), seam: finite(spec.seam, 1), falloff: finite(spec.falloff, 1), add: clamp(finite(spec.add, 0), 0, 0.35) };
    // Optional, only when given: own shelf (px per 200; 40 = the original curve), plateau (0-1) and hair blend (px per 200).
    if (Number.isFinite(Number(spec.shelf))) o.shelf = clamp(Number(spec.shelf), 1, 40);
    if (Number.isFinite(Number(spec.plateau))) o.plateau = clamp(Number(spec.plateau), 0, 1);
    if (Number.isFinite(Number(spec.blend))) o.blend = clamp(Number(spec.blend), 0, 120);
    if (spec.addSide === 'front' || spec.addSide === 'rear') o.addSide = spec.addSide;
    overrides.set(String(match), o);
    overrideRev++;
  }
  // Cosmetic item JSON (config/cosmetics/**). `inflation` = {mode, scale, seam, falloff, add} (all optional) on an item applies to
  // every sprite of it; on a layer (parts.<part>.layers.<layer>.inflation) it overrides the item's. Both the base `parts` and each
  // `speciesVariants.<species>.parts` are read, for `image` and `behindImage`; registered under the image file name.
  // Called by portrait-utils.js for every cosmetic file it loads.
  // Standard additive by garment weight (docs/architecture/portrait-inflation.md, "Standard additive by garment weight"):
  // torso clothing 10%, thin overwear 15% (the slot default), thick overwear 20% (set on the item: bodywraps, rugged
  // shoulders), pauldrons 25%. Pants 25%.
  const STANDARD_ADD = { torso: 0.1, overwear: 0.15, pauldron: 0.25, pants: 0.2 };
  setSpriteInflation('pants', { add: STANDARD_ADD.pants }); // The pants garment mesh is untraced: it draws under this key.
  const spriteSources = new Map(); // sprite file name -> cosmetic JSON url it was registered from (the lab's item-data diff)
  const fileNameOf = u => String(u).split('?')[0].split('/').pop().replace(/\.png$/i, '');
  function noteSource(name, source) {
    if (!name || !source) return;
    const list = spriteSources.get(name) || [];
    if (!list.includes(source)) list.push(source);
    spriteSources.set(name, list);
  }
  function registerCosmeticJson(json, sourceUrl) {
    let count = 0;
    const source = sourceUrl ? String(sourceUrl) : null;
    // Standard additive inflation per clothing slot (percent of portrait height) unless the item says otherwise.
    const itemSpec = json && typeof json.inflation === 'object' ? json.inflation : STANDARD_ADD[json?.slot] != null ? { add: STANDARD_ADD[json.slot] } : null;
    const groups = [json?.parts, ...Object.values(json?.speciesVariants || {}).map(v => v?.parts)];
    for (const parts of groups) for (const part of Object.values(parts || {})) {
      // Clothing keeps its art in parts.<part>.layers.<layer>; appearance cosmetics (beards, side hair) on the part itself.
      for (const layer of [...Object.values(part?.layers || {}), ...(part?.image || part?.behindImage ? [part] : [])]) {
        const own = layer && typeof layer.inflation === 'object' ? layer.inflation : null, spec = own ? { ...itemSpec, ...own } : itemSpec;
        for (const image of [layer.image, layer.behindImage]) {
          const url = image?.url;
          if (!url) continue;
          const name = fileNameOf(url);
          noteSource(name, source); // Where the sprite came from, for the lab's item-data diff.
          if (!spec) continue;
          setSpriteInflation(name, spec);
          count++;
        }
      }
    }
    return count;
  }
  // Behind-view replacement sprites (config pngPlaneAvatar.behindView.layerReplacements) are drawn in place of an item's own art
  // on the rear plane; an entry's `inflation` is registered under its sprite file name(s), like item data.
  function registerBehindView(config = global.SCRATCHBONES_CONFIG) {
    const list = config?.game?.assets?.pngPlaneAvatar?.behindView?.layerReplacements;
    let count = 0;
    if (Array.isArray(list)) for (const entry of list) {
      if (!entry || typeof entry.inflation !== 'object') continue;
      for (const url of [entry.url, ...Object.values(entry.genderUrls || {})]) if (url) { setSpriteInflation(fileNameOf(url), entry.inflation); count++; }
    }
    return count;
  }
  registerBehindView();
  const baseName = key => decodeURIComponent(String(key).split('?')[0].split('/').pop()).replace(/\.png$/i, '');
  function overrideFor(key) {
    return overrides.get(key) || overrides.get(baseName(key)) || null;
  }
  // Eyes, blinks, mouths and expression marks add/move black pixels; they project onto the surface and never seed seams.
  const EXPRESSION = /(^|[^a-z])(eye|eyes|blink|mouth|yap|brow|brows|lash|lashes|pupil|expression|emote)([^a-z]|$)/i;
  const isExpression = key => EXPRESSION.test(baseName(key));

  // Effective (amp multiplier, seam level, falloff multiplier, add) for one sprite. Body sprites (kind 'flat' in the trace:
  // skin, face, hair, appearance cosmetics) inflate AS ONE with the shared settings (x1, like the lab's per-sprite source with
  // the head sprites set to Inflate); clothing-like sprites ('inflate') use their own mode and multipliers.
  // Standard additive inflation (percent of portrait height) for hair and beard sprites, by the role the compositor draws them in.
  // Side hair and beards: params.sideHairAdd / params.beardAdd (their offset on top of the surface they inherit). Front and back
  // hair ride with the head (0).
  // Layering: body pieces (trace roles head / torso / armL / armR) SET the surface level to their offset, per species
  // (species JSON `inflation.body`, default head = params.headAdd, others 0); every other sprite (clothing, hair, eyes,
  // expressions, accessories) ADDS its additive on top of whatever is under it (see the stack in bake()).
  const BODY_ROLES = new Set(['head', 'torso', 'armL', 'armR']);
  const speciesBody = new Map(); // normalized species id -> {head, torso, armL, armR}
  const speciesKey = id => String(id || '').trim().toLowerCase().replace(/_/g, '-');
  function setSpeciesBodyOffsets(species, offsets) {
    const k = speciesKey(species);
    if (!k) return;
    if (!offsets) speciesBody.delete(k);
    else { const o = {}; for (const role of BODY_ROLES) if (Number.isFinite(Number(offsets[role]))) o[role] = clamp(Number(offsets[role]), 0, 0.35); speciesBody.set(k, o); }
    overrideRev++;
  }
  function registerSpeciesJson(json) { const body = json?.inflation?.body; if (json?.speciesId && body && typeof body === 'object') setSpeciesBodyOffsets(json.speciesId, body); }
  function bodyOffset(species, role) {
    const o = speciesBody.get(speciesKey(species));
    return o && o[role] != null ? o[role] : role === 'head' ? params.headAdd : 0;
  }
  const SIMPLE_ROLES = new Set(['overwear', 'pauldron', 'mask', 'hood']); // Hoods: their own authored additive (20%), stacked like the overwear. // The only sprites that inflate in simple mode (trace roles from portrait-utils).
  const SOLO_ROLES = new Set(['pauldron', 'mask']); // Simple mode: a sheer rise to their own additive x plateau, not stacked on the overwear.
  const FLAT = Object.freeze({ scale: 0, seam: 1, falloff: 1, add: 0 });
  const simpleFlat = role => params.mode === 'simple' && !SIMPLE_ROLES.has(role);
  // Whether a kind of owner inflates at all under the current mode: 'portrait' | 'pants' | 'card' | a trace role.
  const inflates = what => params.enabled && (params.mode !== 'simple' || what === 'portrait' || SIMPLE_ROLES.has(what));
  const roleAdd = (role, species) => role === 'facialHair' ? params.beardAdd : role === 'sideHair' ? params.sideHairAdd : BODY_ROLES.has(role) ? bodyOffset(species, role) : 0;
  function effective(key, kind, role, side = 0, species = null) {
    const ov = key ? overrideFor(key) : null, add = ov ? (ov.addSide && ov.addSide !== (side ? 'rear' : 'front') ? 0 : ov.add) : roleAdd(role, species);
    if (kind !== 'inflate') return { scale: params.scale, seam: params.seamLevel, falloff: params.falloffScale, add };
    if (ov && ov.mode === 'flat') return { scale: 0, seam: 1, falloff: 1, add };
    return { scale: ov ? ov.scale : 1, seam: ov ? ov.seam : 1, falloff: ov ? ov.falloff : 1, add };
  }
  // Distance-from-seam shape for one sprite: shelf px per 200 (40 = the original falloff curve), plateau, hair blend, and
  // whether it inherits the surface under it. Clothing takes the shared shelf; body sprites and appearance cosmetics keep the
  // original curve unless their own data sets a shelf. Side hair and beards inherit (params.hairInherit).
  const INHERIT_ROLES = new Set(['sideHair', 'facialHair']);
  function shapeFor(key, kind, role) {
    const ov = key ? overrideFor(key) : null;
    return {
      shelf: ov && ov.shelf != null ? ov.shelf : kind === 'inflate' ? params.shelf : 40,
      plateau: ov && ov.plateau != null ? ov.plateau : params.plateau,
      blend: ov && ov.blend != null ? ov.blend : params.hairBlend,
      inherit: params.hairInherit && INHERIT_ROLES.has(role),
    };
  }

  // --- Distance fields (CPU, once per appearance) ------------------------------------------------
  // Two-pass chamfer, identical to the lab's distanceField. `ink` seeds only from dark opaque pixels.
  function chamfer(d, width, height, stride) {
    const diagonal = Math.SQRT2;
    for (let y = 1; y <= height; y++) for (let x = 1; x <= width; x++) {
      const i = y * stride + x;
      d[i] = Math.min(d[i], d[i - 1] + 1, d[i - stride] + 1, d[i - stride - 1] + diagonal, d[i - stride + 1] + diagonal);
    }
    for (let y = height; y >= 1; y--) for (let x = width; x >= 1; x--) {
      const i = y * stride + x;
      d[i] = Math.min(d[i], d[i + 1] + 1, d[i + stride] + 1, d[i + stride - 1] + diagonal, d[i + stride + 1] + diagonal);
    }
  }
  // rgba: Uint8ClampedArray (w*h*4). `noInk(pixelIndex)` (optional) vetoes ink seeds (expression sprites; silhouette-only faces).
  // Returns {sil, ink, stride, rows, count} (Float32Array, padded grid).
  function buildFields(rgba, width, height, noInk) {
    if (!(width >= 1 && height >= 1) || rgba?.length !== width * height * 4) throw new Error('Invalid portrait image');
    const stride = width + 2, rows = height + 2, far = width + height;
    const sil = new Float32Array(stride * rows), ink = new Float32Array(stride * rows).fill(far);
    const cutoff = ALPHA_CUTOFF * 255;
    let count = 0;
    for (let y = 1; y <= height; y++) for (let x = 1; x <= width; x++) {
      const p = ((y - 1) * width + x - 1) * 4, i = y * stride + x;
      if (rgba[p + 3] <= cutoff) continue; // Transparent: silhouette seed (0), never ink.
      count++;
      sil[i] = far;
      if (noInk === true || (noInk && noInk((y - 1) * width + x - 1))) continue;
      if (0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2] < SEAM_LUMA) ink[i] = 0;
    }
    chamfer(sil, width, height, stride);
    chamfer(ink, width, height, stride);
    return { sil, ink, stride, rows, width, height, count };
  }
  // Big pictures (500px portraits) are measured on a copy at most FIELD_MAX px across: the chamfer passes cost per pixel and the
  // bake only keeps 128 texels, so a 2x reduction quarters the dominant cost for slightly softer shapes. Each block is opaque when
  // at least half its pixels are (the outline stays where it was), and ink when any of its opaque, un-vetoed pixels is dark, so
  // one-pixel outlines survive the reduction. Distances come back in full-size pixels.
  const FIELD_MAX = 256;
  function reducedFields(rgba, width, height, noInk) {
    const s = Math.ceil(Math.max(width, height) / FIELD_MAX);
    if (s <= 1) { const f = buildFields(rgba, width, height, noInk); f.scale = 1; return f; }
    const fw = Math.ceil(width / s), fh = Math.ceil(height / s), cutoff = ALPHA_CUTOFF * 255, n = fw * fh;
    const opaque = new Uint16Array(n), dark = new Uint8Array(n), col = new Int32Array(width), small = new Uint8ClampedArray(n * 4);
    for (let x = 0; x < width; x++) col[x] = (x / s) | 0;
    for (let y = 0, p = 0; y < height; y++) { // One row-wise pass, counted into blocks.
      const row = ((y / s) | 0) * fw;
      for (let x = 0; x < width; x++, p += 4) {
        if (rgba[p + 3] <= cutoff) continue;
        const k = row + col[x]; opaque[k]++;
        if (dark[k] || noInk === true || 0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2] >= SEAM_LUMA) continue;
        if (!(noInk && noInk(p >> 2))) dark[k] = 1;
      }
    }
    for (let by = 0, k = 0; by < fh; by++) {
      const bh = Math.min(height, by * s + s) - by * s;
      for (let bx = 0; bx < fw; bx++, k++) {
        const q = k * 4, v = dark[k] ? 0 : 255, cells = bh * (Math.min(width, bx * s + s) - bx * s);
        small[q] = small[q + 1] = small[q + 2] = v; small[q + 3] = opaque[k] * 2 >= cells ? 255 : 0;
      }
    }
    const f = buildFields(small, fw, fh, noInk === true ? true : null);
    for (let i = 0; i < f.sil.length; i++) { f.sil[i] *= s; f.ink[i] *= s; }
    f.scale = s;
    return f;
  }
  // A picture may be measured from another one (`texture.userData.hobunjiInflationMeasure` or `image.hobunjiInflationMeasure`):
  // a shoulder pet's split frame is two cards (run1 right, idle left overlay) that must share ONE dome, so both are measured
  // from their combined silhouette, drawn at the shown picture's size. Depth still lands on each card's own pixels.
  const measureIds = new WeakMap(); let nextMeasureId = 1;
  const measureOf = (map, image) => (map && map.userData && map.userData.hobunjiInflationMeasure) || (image && image.hobunjiInflationMeasure) || null;
  const measureId = m => { if (!m) return 0; let id = measureIds.get(m); if (!id) measureIds.set(m, id = nextMeasureId++); return id; };
  function readPixelsAs(source, w, h) {
    const copy = global.document?.createElement?.('canvas');
    if (!copy) return null;
    copy.width = w; copy.height = h;
    const ctx = copy.getContext('2d', { willReadFrequently: true });
    try { ctx.drawImage(source, 0, 0, w, h); } catch (e) { return null; }
    return { data: ctx.getImageData(0, 0, w, h).data, width: w, height: h };
  }
  function readPixels(source) {
    const w = source.naturalWidth || source.videoWidth || source.width, h = source.naturalHeight || source.videoHeight || source.height;
    if (!(w > 0 && h > 0)) return null;
    let ctx = source.getContext?.('2d', { willReadFrequently: true });
    if (!ctx) { // Plain images (animal sprites): copy to a scratch canvas once.
      const copy = global.document?.createElement?.('canvas');
      if (!copy) return null;
      copy.width = w; copy.height = h;
      ctx = copy.getContext('2d', { willReadFrequently: true });
      try { ctx.drawImage(source, 0, 0); } catch (e) { return null; }
    }
    return { data: ctx.getImageData(0, 0, w, h).data, width: w, height: h };
  }
  // The trace that describes a material's map image (null if none / size mismatch), plus its x flip.
  function traceOfMap(image) {
    const src = image?.hobunjiTraceSource;
    const entry = src && traces.get(src);
    if (!entry || entry.pending || !entry.trace.ready) return null;
    return { entry, flip: !!image.hobunjiTraceFlip };
  }
  // 256 rows of (amount, seam level, falloff px, 0) for a face under the current settings; shared by the GPU table and the CPU twin.
  function rowsFor(state) {
    const rows = new Float32Array(256 * 4), base = state.side ? params.rear : params.front;
    rows.plateau = new Float32Array(256); rows.blend = new Float32Array(256); rows.inherit = new Uint8Array(256); // Per id, beside the 4-wide rows.
    rows.add = new Float32Array(256); rows.body = new Uint8Array(256); // Each sprite's own additive, and whether it is a body piece (sets the level).
    rows.own = new Float32Array(256); rows.lvl = new Float32Array(256); // Layered: own amount on top of what is under it, and the level it leaves for layers above.
    for (let id = 0; id < 256; id++) {
      const traced = id > 0 && id <= state.keys.length, k = traced ? state.keys[id - 1] : (state.defaultKey || null), kind = traced ? state.kinds[id - 1] : (state.defaultKind || 'flat');
      const role = traced && state.roles ? state.roles[id - 1] : null;
      const e = simpleFlat(role) ? FLAT : effective(k, kind, role, state.side, state.species); // Untraced pixels (pants, animal cards) use the owner's default.
      rows.add[id] = e.add; rows.body[id] = traced && kind !== 'inflate' && BODY_ROLES.has(state.roles?.[id - 1]) ? 1 : 0;
      rows[id * 4] = state.height * (base * e.scale * (state.card ? params.cardScale : 1) + e.add); // `add` is authored per sprite and is never multiplied.
      rows[id * 4 + 1] = params.quilt ? clamp(params.seam * e.seam, 0, 1) : 1;
      rows[id * 4 + 2] = Math.max(1, params.falloff * e.falloff * (state.card ? params.cardFalloff : 1) * state.imgH / 200);
      const sh = shapeFor(k, kind, role);
      rows[id * 4 + 3] = sh.shelf < 40 ? Math.max(1, sh.shelf * state.imgH / 200) : -1; // Shelf px (-1 = original curve).
      rows.plateau[id] = sh.plateau; rows.blend[id] = sh.blend * state.imgH / 200; rows.inherit[id] = sh.inherit && !state.card ? 1 : 0;
      // Layered (traced portraits): a body piece keeps its full dome at its level; anything else rises by its own additive over the
      // level under it, shaped by its own shelf/seams (so clothing still quilts), and leaves its interior level for what lies on it.
      rows.own[id] = state.height * e.add;
      rows.lvl[id] = rows.body[id] ? rows[id * 4] : rows.own[id] * (rows[id * 4 + 3] > 0 ? Math.max(rows[id * 4 + 1], rows.plateau[id]) : 1);
      if (state.card && params.cardShelf < 40 && !simpleFlat(role)) { // Animal card shelf: outline and seams on the same short climb, to cardDepth.
        const w = Math.max(1, params.cardShelf * state.imgH / 200);
        rows[id * 4] = state.height * (params.cardDepth * e.scale + e.add); rows[id * 4 + 2] = w; rows[id * 4 + 3] = w; rows.plateau[id] = 1;
      }
    }
    // Simple mode: pauldrons and face masks stand on their own, not on the overwear: a sheer step at their own outline to their
    // additive x plateau (the scale the overwear's own surface rises to: pauldron 25% x 0.25 = 6.25% of portrait height, a tad above a
    // thin overwear's 3.75%), level across (no seam dips, no ramp), with no level from what lies beneath. Like a flat beard cutting a raised
    // poncho, the step is in the baked depth itself, so nothing around the piece is pulled up with it.
    rows.solo = Uint8Array.from({ length: 256 }, (_, id) => (params.mode === 'simple' && id > 0 && id <= state.keys.length && SOLO_ROLES.has(state.roles?.[id - 1]) ? 1 : 0));
    for (let id = 0; id < 256; id++) if (rows.solo[id]) rows.lvl[id] = 0; // Nor do they lift what is drawn over them (the rear mask lies under the poncho).
    rows.live = Uint8Array.from({ length: 256 }, (_, id) => (rows[id * 4] > 0 || rows.own[id] > 0 ? 1 : 0)); // Sprites that rise at all.
    rows.anyLive = rows.live.some(Boolean);
    return rows;
  }
  // --- Baked depth (once per appearance, again when settings change) --------------------------------------
  // The vertex shader does ONE fetch: the signed bind-space depth at the vertex's map uv. Everything else (silhouette and ink
  // distance, per-sprite settings, sign, enable) is folded in on the CPU when the appearance or a setting changes, so no
  // per-draw uniform ever changes (WebGPURenderer's WebGL2 backend dropped per-draw uniform changes after the first frame)
  // and the same texture serves the GLSL path, the TSL path and the CPU samplers.
  const BAKE = 128;
  const halfToFloat = h => { const e = (h >> 10) & 31, m = h & 1023, sgn = h & 0x8000 ? -1 : 1; return e === 0 ? sgn * m * 5.960464477539063e-8 : e === 31 ? sgn * Infinity : sgn * Math.pow(2, e - 15) * (1 + m / 1024); };
  // Side hair and beards: fill each hair texel with the surface around it (Laplace fill from the non-hair texels, transparent
  // = 0), then add the hair's own shelf, ramped in over the hair's blend distance from its edge.
  function inheritHair(depth, hair, own, rows, imgH) {
    const N = BAKE, idx = [];
    for (let i = 0; i < N * N; i++) if (hair[i]) idx.push(i);
    // Start from straight-line interpolation between the non-hair texels on each side, along the row and the column (so a
    // wide beard does not sag while relaxing), then relax. Image borders count as transparent (0).
    const sum = new Float32Array(N * N), cnt = new Float32Array(N * N); // Weighted by 1/span^2: the shorter crossing wins.
    const span = (start, step, n) => {
      for (let j = 0; j < n;) {
        const i = start + j * step;
        if (!hair[i]) { j++; continue; }
        let e = j; while (e < n && hair[start + e * step]) e++;
        const a = j > 0 ? depth[start + (j - 1) * step] : 0, b = e < n ? depth[start + e * step] : 0, len = e - j + 1;
        const wt = 1 / (len * len);
        for (let q = j; q < e; q++) { const t = (q - j + 1) / len, k = start + q * step; sum[k] += (a + (b - a) * t) * wt; cnt[k] += wt; }
        j = e;
      }
    };
    for (let r = 0; r < N; r++) span(r * N, 1, N);
    for (let c = 0; c < N; c++) span(c, N, N);
    for (const i of idx) depth[i] = cnt[i] ? sum[i] / cnt[i] : 0;
    for (let it = 0; it < 60; it++) for (const i of idx) { // Relaxation (in place); non-hair texels stay fixed.
      const c = i % N, r = (i - c) / N;
      depth[i] = 0.25 * ((c > 0 ? depth[i - 1] : 0) + (c < N - 1 ? depth[i + 1] : 0) + (r > 0 ? depth[i - N] : 0) + (r < N - 1 ? depth[i + N] : 0));
    }
    const S = N + 2, d = new Float32Array(S * S); // Texel distance to the nearest non-hair texel.
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) d[(r + 1) * S + c + 1] = hair[r * N + c] ? 1e6 : 0;
    chamfer(d, N, N, S);
    const pxPerTexel = imgH / N;
    for (const i of idx) {
      const c = i % N, r = (i - c) / N, blend = rows.blend[hair[i]], e = d[(r + 1) * S + c + 1] * pxPerTexel;
      const k = blend > 0 ? clamp(e / blend, 0, 1) : 1, ramp = k * k * (3 - 2 * k);
      depth[i] += own[i] * ramp;
    }
  }
  // Simple mode: beards and side hair are flat themselves but sit on the overwear under them. Each hair texel takes the level beneath
  // it (the overwear's, where the overwear's hidden coverage lies under the hair; 0 elsewhere), and the whole is smoothed over the
  // hair's blend distance (params.hairBlend, px per 200; 0 = a hard step) together with the surface around the hair, so it eases
  // between the flat and the inflated parts and down to the outline of the plane it is on.
  function blendHair(depth, hair, own, level, silTex, rows, imgH) {
    const N = BAKE, field = new Float32Array(N * N), byRadius = new Map();
    for (let i = 0; i < N * N; i++) {
      field[i] = hair[i] ? level[i] : depth[i];
      if (!hair[i]) continue;
      const r = Math.round(rows.blend[hair[i]] * N / Math.max(1, imgH));
      (byRadius.get(r) || byRadius.set(r, []).get(r)).push(i);
    }
    const tmp = new Float32Array(N * N), out = new Float32Array(N * N);
    for (const [r, idx] of byRadius) {
      if (r > 0) { // Separable box blur of radius r texels (edges average what is in bounds).
        for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { let a = 0, n = 0; for (let k = -r; k <= r; k++) { const xx = x + k; if (xx >= 0 && xx < N) { a += field[y * N + xx]; n++; } } tmp[y * N + x] = a / n; }
        for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { let a = 0, n = 0; for (let k = -r; k <= r; k++) { const yy = y + k; if (yy >= 0 && yy < N) { a += tmp[yy * N + x]; n++; } } out[y * N + x] = a / n; }
      } else out.set(field);
      for (const i of idx) {
        const env = smoothstep01((silTex[i] - 1) / Math.max(1, rows.blend[hair[i]])); // Down to the outline of its plane.
        depth[i] = (out[i] + own[i]) * env;
      }
    }
  }
  // Simple mode: a hood blends into the overwear it meets. Within r texels (params.hairBlend, the hair blend distance) of the boundary
  // between the two, each side eases toward the surface averaged across both, so the hood's own height meets the overwear's without
  // a step; further in, each keeps its own.
  function blendSeam(depth, ids, roles, roleA, roleB, r) {
    if (!(r > 0)) return;
    const N = BAKE, S = N + 2, of = id => (id > 0 ? roles[id - 1] : null);
    const a = new Uint8Array(N * N), b = new Uint8Array(N * N);
    let anyA = false, anyB = false;
    for (let i = 0; i < N * N; i++) { const role = of(ids[i]); if (role === roleA) a[i] = anyA = 1; else if (role === roleB) b[i] = anyB = 1; }
    if (!anyA || !anyB) return;
    const dist = to => { const d = new Float32Array(S * S); for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) d[(y + 1) * S + x + 1] = to[y * N + x] ? 0 : 1e6; for (let k = 0; k < S; k++) { d[k] = d[(S - 1) * S + k] = d[k * S] = d[k * S + S - 1] = 1e6; } chamfer(d, N, N, S); return d; };
    const toA = dist(a), toB = dist(b), tmp = new Float32Array(N * N), tw = new Float32Array(N * N), avg = new Float32Array(N * N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { let s = 0, n = 0; for (let k = -r; k <= r; k++) { const xx = x + k; if (xx < 0 || xx >= N) continue; const j = y * N + xx; if (a[j] || b[j]) { s += depth[j]; n++; } } tmp[y * N + x] = s; tw[y * N + x] = n; }
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { let s = 0, n = 0; for (let k = -r; k <= r; k++) { const yy = y + k; if (yy < 0 || yy >= N) continue; s += tmp[yy * N + x]; n += tw[yy * N + x]; } avg[y * N + x] = n ? s / n : 0; }
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = y * N + x; if (!a[i] && !b[i]) continue;
      const d = (a[i] ? toB : toA)[(y + 1) * S + x + 1], w = smoothstep01(d / r);
      if (w < 1) depth[i] = avg[i] + (depth[i] - avg[i]) * w;
    }
  }
  // `pre` (optional): a twin shell's measured surface for the same picture and settings (see shareFrom in attachMaterial):
  // the distance fields and the texel loop are skipped, and only the hem, sign and shading below are this shell's own.
  function bake(THREE, material, state, image, found, preKey, pre, measure = null) {
    if (pre) {
      const depth = state.depth || new Float32Array(BAKE * BAKE); depth.set(pre.depth);
      state.keys = pre.keys.slice(); state.kinds = pre.kinds.slice(); state.roles = pre.roles.slice(); state.species = pre.species; state.imgH = pre.h;
      return finishBake(THREE, state, depth, pre.edge, pre.silTex, pre.w, pre.h, found);
    }
    const iw = image.naturalWidth || image.width, ih = image.naturalHeight || image.height;
    const px = measure ? readPixelsAs(measure, iw, ih) || readPixels(image) : readPixels(image);
    if (!px) return false;
    const w = px.width, h = px.height;
    const tr = found ? found.entry.trace : null, flip = found ? found.flip : false;
    state.keys = tr ? tr.keys.slice() : []; state.kinds = tr ? tr.kinds.slice() : []; state.roles = tr && tr.roles ? tr.roles.slice() : []; state.species = tr ? tr.species || null : null; state.imgH = h;
    const rows = rowsFor(state);
    if (!rows.anyLive) return finishBake(THREE, state, (state.depth || new Float32Array(BAKE * BAKE)).fill(0), null, new Float32Array(BAKE * BAKE), w, h, found, 'flat'); // Nothing rises (simple mode, no garment): no fields.
    const pixId = i => { // Trace owner of image pixel i (mirrored for the rear card).
      const x = i % w, y = (i - x) / w, ow = tr.width, oh = tr.height;
      let sx = Math.min(ow - 1, Math.floor((x + 0.5) * ow / w)); if (flip) sx = ow - 1 - sx;
      return tr.owner[Math.min(oh - 1, Math.floor((y + 0.5) * oh / h)) * ow + sx];
    };
    const expr = tr ? tr.keys.map(isExpression) : [], hairId = tr ? tr.keys.map((k, i) => i < 255 && rows.inherit[i + 1] === 1) : [];
    const anyHair = hairId.some(Boolean);
    let veto = image.hobunjiSilhouetteOnly ? true : null;
    if (veto !== true && expr.some(Boolean)) veto = i => { const id = pixId(i); return id > 0 && expr[id - 1]; };
    const fields = reducedFields(px.data, w, h, veto), { sil, ink, stride } = fields, fw = fields.width, fh = fields.height;
    // The surface under side hair and beards: their outlines kept out of the seams, so the face around a braid does not crease.
    const under = anyHair && veto !== true ? reducedFields(px.data, w, h, i => { const id = pixId(i); return id > 0 && (expr[id - 1] || hairId[id - 1]); }).ink : ink;
    const depth = state.depth || new Float32Array(BAKE * BAKE);
    const at = (arr, x, y) => { // Bilinear in padded-grid index space (x, y given at full size; the field grid may be reduced).
      const gx = clamp((x - 0.5) * fw / w + 0.5, 0, fw + 1), gy = clamp((y - 0.5) * fh / h + 0.5, 0, fh + 1), x0 = Math.floor(gx), y0 = Math.floor(gy), x1 = Math.min(fw + 1, x0 + 1), y1 = Math.min(fh + 1, y0 + 1), a = gx - x0, b = gy - y0;
      return (arr[y0 * stride + x0] * (1 - a) + arr[y0 * stride + x1] * a) * (1 - b) + (arr[y1 * stride + x0] * (1 - a) + arr[y1 * stride + x1] * a) * b;
    };
    // Pauldrons and masks (solo) close smoothly at the AVATAR's outline, where they meet their own sprite on the other face, and step
    // sheer everywhere else. On a two-plane avatar the inflating plane's picture is only part of the avatar, so its owner can hand the
    // whole avatar as image.hobunjiInflationOutline (same size and mirror); on a single plane the picture is its own outline.
    let osil = null;
    if (rows.solo.some(Boolean) && image.hobunjiInflationOutline) {
      const opx = readPixelsAs(image.hobunjiInflationOutline, w, h);
      if (opx) osil = reducedFields(opx.data, w, h, true).sil;
    }
    const ow = tr ? tr.width : 0, oh = tr ? tr.height : 0, silTex = new Float32Array(BAKE * BAKE), edge = state.flatDepth ? new Float32Array(BAKE * BAKE) : null;
    const hair = anyHair ? new Uint8Array(BAKE * BAKE) : null, own = anyHair ? new Float32Array(BAKE * BAKE) : null;
    const texelId = (x, y) => { // Nearest owner at the source pixel (padded index -> pixel), mirrored for the rear card.
      if (!tr) return 0;
      let sx = Math.min(w - 1, Math.max(0, Math.round(x - 1))), sy = Math.min(h - 1, Math.max(0, Math.round(y - 1)));
      sx = Math.min(ow - 1, Math.floor((sx + 0.5) * ow / w)); if (flip) sx = ow - 1 - sx;
      return Math.min(255, tr.owner[Math.min(oh - 1, Math.floor((sy + 0.5) * oh / h)) * ow + sx]);
    };
    const layering = !!(tr && Array.isArray(tr.cover) && tr.coverSize === BAKE);
    const ids = new Uint8Array(BAKE * BAKE), env = layering ? new Float32Array(BAKE * BAKE) : null;
    // Pieces on a plane of their own (two-plane avatars, e.g. pauldrons). On the plane UNDER them, their roles are listed in
    // image.hobunjiInflationHide: their texels (invisible there) carry on the surface beneath, so nothing around them is pulled up or
    // dips toward a hole; that plane's measure (hobunjiInflationMeasure) includes them for the same reason. On their OWN plane
    // (image.hobunjiInflationOwnPlane) they keep their height out to their edge, a sheer cliff, closing only at the avatar's outline.
    const hide = Array.isArray(image.hobunjiInflationHide) ? image.hobunjiInflationHide : null, ownPlane = image.hobunjiInflationOwnPlane === true;
    // Simple mode, hoods: a narrow band of the cell (the strip round the far side of the face opening) gets a falloff no longer than
    // its own half-width, so it reaches the hood's height instead of staying low; broad parts keep the regular falloff.
    let narrow = null;
    if (params.mode === 'simple' && state.roles?.includes('hood')) {
      const cell = new Float32Array(BAKE * BAKE);
      for (let r = 0; r < BAKE; r++) for (let c = 0; c < BAKE; c++) {
        const x = (c + 0.5) / BAKE * w + 0.5, y = (1 - (r + 0.5) / BAKE) * h + 0.5;
        cell[r * BAKE + c] = Math.min(at(sil, x, y), at(under, x, y)); // Distance to the cell's edge: outline, opening or seam.
      }
      narrow = cellHalfWidth(cell);
    }
    for (let r = 0; r < BAKE; r++) for (let c = 0; c < BAKE; c++) {
      const x = (c + 0.5) / BAKE * w + 0.5, y = (1 - (r + 0.5) / BAKE) * h + 0.5; // Padded index space, y from the top of the picture.
      const id = texelId(x, y), k = id * 4, sd = at(sil, x, y), i = r * BAKE + c;
      const hidden = !!(hide && id > 0 && hide.includes(state.roles?.[id - 1])), solo = rows.solo[id] === 1 && !hidden;
      const layered = layering && id > 0 && !rows.body[id] && !rows.inherit[id] && !solo; // Rises by its own additive over the level beneath (added below).
      const row = hidden ? [0, rows[k + 1], rows[k + 2], rows[k + 3]] : solo ? [rows.own[id] * rows.plateau[id] * smoothstep01((((osil ? at(osil, x, y) : sd)) - 1) / (rows[k + 3] > 0 ? rows[k + 3] : rows[k + 2])), 1, 1, 1] : [layered ? rows.own[id] : rows[k], rows[k + 1], rows[k + 2], rows[k + 3]], plat = solo ? 1 : rows.plateau[id];
      if (narrow && id > 0 && state.roles[id - 1] === 'hood') row[2] = Math.min(row[2], Math.max(1, narrow[i])); // Narrow hood band: falloff <= its half-width.
      ids[i] = id; silTex[i] = sd;
      // The level closes at the outline too, so the halves never part. Simple mode (all under the garment is flat): over the piece's
      // own short shelf, so a piece near the garment's outline keeps its level instead of fading over the long falloff.
      if (layered) env[i] = smoothstep01((sd - 1) / (params.mode === 'simple' && row[3] > 0 ? row[3] : row[2]));
      if (edge) edge[i] = depthFor(sd, 1e9, [1, 0, Math.max(1, row[2] / 4), 0], 1); // A short outline falloff alone, for the flat hem below.
      if (anyHair && rows.inherit[id]) { hair[i] = id; own[i] = depthFor(1e9, at(ink, x, y), row, plat); depth[i] = 0; } // Own shelf, on top of what it covers.
      else { if (hair) hair[i] = 0; depth[i] = depthFor(solo && ownPlane ? 1e9 : sd, at(under, x, y), row, plat); }
    }
    let level = null; // Layering: the level under each texel's topmost sprite (stackUnder).
    if (layering) { // A body piece's level is its real surface: the mean of its visible interior (its seams dip it well below its full amount).
      const sum = new Float64Array(256), n = new Uint32Array(256);
      for (let i = 0; i < BAKE * BAKE; i++) { const id = ids[i]; if (rows.body[id] && silTex[i] > rows[id * 4 + 2]) { sum[id] += depth[i]; n[id]++; } }
      for (let id = 1; id < 256; id++) if (rows.body[id]) rows.lvl[id] = n[id] >= 8 ? sum[id] / n[id] : rows[id * 4] * rows[id * 4 + 1]; // Hidden piece: its seam level.
      level = stackUnder(tr, rows, flip, ids, silTex);
      for (let i = 0; i < BAKE * BAKE; i++) if (env[i] > 0) depth[i] += level[i] * env[i];
    }
    if (anyHair && level && params.mode === 'simple') blendHair(depth, hair, own, level, silTex, rows, h);
    else if (anyHair) inheritHair(depth, hair, own, rows, h);
    if (params.mode === 'simple' && state.roles) blendSeam(depth, ids, state.roles, 'hood', 'overwear', Math.round(params.hairBlend * BAKE / 200));
    let live = null; // Simple mode: the dark rim only where something rises, so the flat rest of the portrait keeps its plain edge.
    if (params.mode === 'simple') { live = new Uint8Array(BAKE * BAKE); for (let i = 0; i < BAKE * BAKE; i++) live[i] = rows.live[ids[i]] || Math.abs(depth[i]) > 1e-6 ? 1 : 0; }
    evenOut(depth, silTex, h, state.height || 1, live, ids, rows.solo);
    if (state.sharedBy) state.pre = { key: preKey, image, depth: depth.slice(), edge, silTex, w, h, keys: state.keys, kinds: state.kinds, roles: state.roles, species: state.species };
    return finishBake(THREE, state, depth, edge, silTex, w, h, found, live);
  }
  // The last pass over a baked surface: an edge-preserving box (a bilateral filter with a hard range) of radius params.smooth (px per
  // 200, in texels here). Each texel averages the opaque texels around it whose depth is within params.smoothKeep x height of its own,
  // weighted down as they near that limit; a sheer step is wider than the limit, so neither side reaches across it. It eases in from
  // the silhouette over the same radius, so the halves still meet at the outline. live (simple mode): only rising texels move,
  // and only from each other, so the flat parts stay flat. Pauldrons and masks (rows.solo) are walls: their step onto the overwear
  // can be smaller than the limit, so each solo sprite mixes only with itself and nothing else mixes with it.
  function evenOut(depth, silTex, imgH, H, live = null, ids = null, solo = null) {
    const N = BAKE, r = Math.round(params.smooth * N / 200), tol = params.smoothKeep * H;
    if (!(r > 0) || !(tol > 0)) return;
    const src = depth.slice(), rPx = Math.max(1, params.smooth * imgH / 200), group = new Int32Array(N * N);
    if (ids && solo) for (let i = 0; i < N * N; i++) group[i] = solo[ids[i]] === 1 ? ids[i] : 0;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = y * N + x; if (!(silTex[i] > 0) || (live && !live[i])) continue;
      const d = src[i]; let s = 0, n = 0;
      for (let dy = -r; dy <= r; dy++) { const yy = y + dy; if (yy < 0 || yy >= N) continue;
        for (let dx = -r; dx <= r; dx++) { const xx = x + dx; if (xx < 0 || xx >= N) continue;
          const j = yy * N + xx; if (!(silTex[j] > 0) || (live && !live[j]) || group[j] !== group[i]) continue;
          const q = (src[j] - d) / tol; if (q <= -1 || q >= 1) continue;
          const w = 1 - q * q; s += src[j] * w; n += w; } }
      if (n > 0) depth[i] = d + (s / n - d) * smoothstep01((silTex[i] - 1) / rPx);
    }
  }
  // Half-width of the band each texel lies in: climb the distance-to-edge field to the ridge it leads to (a narrow strip's ridge is
  // low, a broad region's high). Steepest-ascent propagation, scanned both ways until settled.
  function cellHalfWidth(dist) {
    const N = BAKE, up = new Int32Array(N * N), out = Float32Array.from(dist);
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
      const i = r * N + c; let best = i;
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) { const rr = r + dr, cc = c + dc; if (rr < 0 || cc < 0 || rr >= N || cc >= N) continue; const j = rr * N + cc; if (dist[j] > dist[best]) best = j; }
      up[i] = best;
    }
    for (let pass = 0, changed = true; changed && pass < 2 * N; pass++) {
      changed = false;
      const fwd = pass % 2 === 0;
      for (let q = 0; q < N * N; q++) { const i = fwd ? N * N - 1 - q : q, v = out[up[i]]; if (v > out[i]) { out[i] = v; changed = true; } }
    }
    return out;
  }
  // Layering (traced portraits whose trace has per-layer coverage): the level under each texel's topmost sprite, from every layer
  // beneath it in draw order: a body piece SETS the level (its whole dome at its species offset), anything else ADDS its interior
  // level (rows.lvl). Blurred over STACK_BLUR texels of opaque picture, so a tunic's hidden hem under a poncho is a soft swell,
  // not a ridge; the topmost sprite's own rise stays crisp (its outline ink seams it). Only for traces with coverage (not pants, cards).
  const STACK_BLUR = 3;
  function stackUnder(tr, rows, flip, ids, silTex) {
    // Simple mode: the body is flat and must not reset the stack, so a pauldron adds on the overwear even where the head
    // (drawn between the two) lies under it.
    const N = BAKE, under = new Float32Array(N * N), opaque = new Float32Array(N * N), simple = params.mode === 'simple';
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
      const i = r * N + c, id = ids[i], t = (N - 1 - r) * N + (flip ? N - 1 - c : c), word = t >> 5, bit = 1 << (t & 31);
      opaque[i] = silTex[i] > 0 ? 1 : 0;
      let u = 0;
      for (let j = 1; j < id; j++) { const cv = tr.cover[j - 1]; if (cv && (cv[word] & bit)) u = rows.body[j] && !simple ? rows.lvl[j] : u + rows.lvl[j]; }
      under[i] = u;
    }
    const a = new Float32Array(N * N), aw = new Float32Array(N * N), out = new Float32Array(N * N); // Separable box, weighted by opacity.
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) { let s = 0, n = 0; for (let k = -STACK_BLUR; k <= STACK_BLUR; k++) { const cc = c + k; if (cc >= 0 && cc < N) { const q = r * N + cc; s += under[q] * opaque[q]; n += opaque[q]; } } a[r * N + c] = s; aw[r * N + c] = n; }
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) { let s = 0, n = 0; for (let k = -STACK_BLUR; k <= STACK_BLUR; k++) { const rr = r + k; if (rr >= 0 && rr < N) { s += a[rr * N + c]; n += aw[rr * N + c]; } } out[r * N + c] = n > 0 ? s / n : 0; }
    return out;
  }
  // live: null (rim everywhere), a per-texel 0/1 mask (rim only where 1), or 'flat' (no shading at all).
  function finishBake(THREE, state, depth, edge, silTex, w, h, found, live = null) {
    const sign = state.sign ?? (state.side ? -1 : 1), out = state.baked || new Uint16Array(BAKE * BAKE * 4);
    const half = THREE.DataUtils.toHalfFloat, one = half(1);
    // Flat hem (pants cuffs): flatDepth(x, y-from-top) -> {depth, mask}. Where mask is 1 the regular inflation is replaced by one
    // constant thickness (sized by the owner, e.g. from the foot), still closed by the outline falloff so the front and rear
    // never part: a deformation, not an opening. It eases back to the regular inflation as mask falls.
    if (state.flatDepth && edge) for (let r = 0; r < BAKE; r++) for (let c = 0; c < BAKE; c++) {
      const m = state.flatDepth((c + 0.5) / BAKE, 1 - (r + 0.5) / BAKE), i = r * BAKE + c;
      if (m && m.mask > 0) depth[i] += (m.depth * edge[i] - depth[i]) * Math.min(1, m.mask);
    }
    for (let i = 0; i < BAKE * BAKE; i++) { const d = sign * depth[i]; depth[i] = d; out[i * 4] = half(d); out[i * 4 + 3] = one; }
    if (live === 'flat') { const zero = half(0); for (let i = 0; i < BAKE * BAKE; i++) out[i * 4 + 1] = zero; }
    else shadeInto(out, depth, state, silTex, h, w / h, ((found && found.flip) || state.side) ? -1 : 1, half, live);
    state.baked = out; state.depth = depth; state.fields = null;
    return true;
  }
  // Fake shading from the baked depth, stored in the G channel: a light from the upper left front, plus darkening in dips
  // (depth below its neighbourhood average: seams, creases, where cloth overlaps). The fragment shader multiplies colour by 1 + G.
  const smoothstep01 = t => { const k = Math.min(1, Math.max(0, t)); return k * k * (3 - 2 * k); };
  const LIGHT = (() => { const x = -0.5, y = 0.6, z = 0.7, l = Math.hypot(x, y, z); return [x / l, y / l, z / l]; })();
  function shadeInto(out, depth, state, silTex, imgH, aspect, mirror, half, live = null) {
    const N = BAKE, strength = params.shade, outward = new Float32Array(N * N), blur = new Float32Array(N * N), tmp = new Float32Array(N * N);
    const sign = state.sign ?? (state.side ? -1 : 1), H = state.height || 1, tx = H * aspect / N, ty = H / N, R = 5;
    for (let i = 0; i < N * N; i++) outward[i] = depth[i] * sign;
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) { let a = 0, n = 0; for (let k = -R; k <= R; k++) { const cc = c + k; if (cc >= 0 && cc < N) { a += outward[r * N + cc]; n++; } } tmp[r * N + c] = a / n; }
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) { let a = 0, n = 0; for (let k = -R; k <= R; k++) { const rr = r + k; if (rr >= 0 && rr < N) { a += tmp[rr * N + c]; n++; } } blur[r * N + c] = a / n; }
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
      const i = r * N + c, l = blur[r * N + Math.max(0, c - 1)], rt = blur[r * N + Math.min(N - 1, c + 1)], dn = blur[Math.max(0, r - 1) * N + c], up = blur[Math.min(N - 1, r + 1) * N + c]; // Light from the smoothed surface: the raw 128-texel gradient streaks.
      const gx = mirror * (rt - l) / (2 * tx), gy = (up - dn) / (2 * ty), inv = 1 / Math.hypot(gx, gy, 1);
      const lam = (-gx * LIGHT[0] - gy * LIGHT[1] + LIGHT[2]) * inv - LIGHT[2];
      const cav = Math.min(1, Math.max(0, (blur[i] - outward[i]) / (0.015 * H)));
      const edge = 1 - smoothstep01(silTex[i] / Math.max(1, 3 * imgH / 200)); // 0 inside, 1 on the silhouette
      const g = Math.max(-1, Math.max(-params.shadeDark, strength * (Math.max(-0.6, Math.min(0.6, 5 * lam)) - 0.7 * cav)) - params.rim * edge * (live ? live[i] : 1));
      out[i * 4 + 1] = half(g);
    }
  }
  // Brings a material's baked depth up to date (appearance, trace, settings, on/off) and returns the texture to bind.
  function refresh(THREE, material, state) {
    if (!state.texture) { // One DataTexture per material, updated in place: a re-bound texture object was not picked up under WebGPURenderer.
      const data = new Uint16Array(BAKE * BAKE * 4), t = new THREE.DataTexture(data, BAKE, BAKE, THREE.RGBAFormat, THREE.HalfFloatType);
      t.minFilter = t.magFilter = THREE.LinearFilter; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.generateMipmaps = false; t.needsUpdate = true;
      state.texture = t; state.bakeKey = null;
    }
    const map = material.map, image = map && map.image;
    const found = image ? traceOfMap(image) : null;
    const on = params.enabled && !!image && image.width > 0 && !image.hobunjiInflationFlat; // hobunjiInflationFlat: a picture that must never rise (the flat plane of a two-plane avatar).
    const measure = on ? measureOf(map, image) : null;
    const preKey = on ? ['on', paramsRev, overrideRev, found ? found.entry.rev : -1, image.width + 'x' + image.height, state.card ? 1 : 0, measureId(measure)].join('|') : 'off';
    const key = on ? preKey + '|' + (state.flatDepthRev || 0) : 'off';
    if (state.bakeKey === key && (!on || state.mapImage === image)) return state.texture;
    const t0 = performance.now();
    if (!on) { state.baked = new Uint16Array(BAKE * BAKE * 4); state.depth = null; state.texture.image.data.set(state.baked); }
    else {
      // A rear shell measures nothing itself: it brings its front up to date and reuses that measured surface.
      const srcState = state.shareFrom && stateByMaterial.get(state.shareFrom);
      if (srcState && srcState !== state && state.shareFrom.map?.image === image) refresh(THREE, state.shareFrom, srcState);
      const fits = p => p && p.key === preKey && p.image === image && (p.edge || !state.flatDepth) ? p : null;
      const pre = fits(state.pre) || fits(srcState && srcState.pre); // Its own (a hem refit alone) or its front's.
      if (!bake(THREE, material, state, image, found, preKey, pre, measure)) return state.texture;
      if (pre) stats.shared++;
      state.texture.image.data.set(state.baked);
      stats.builds++;
      if (!found) stats.untraced++;
      stats.lastBuildMs = performance.now() - t0; stats.lastBuildPixels = image.width * image.height; stats.totalBuildMs += stats.lastBuildMs;
      state.mapImage = image; state.traceKey = found ? found.entry.rev : -1;
    }
    state.texture.needsUpdate = true;
    state.bakeKey = key;
    return state.texture;
  }

  // --- CPU twin for samplers (hand shoulders, shoulder pets, seated geometry, wing mask) -----------------
  // Reads the very data the shader samples, so the two cannot disagree. 0 until the face has been drawn once or while off.
  let THREE_REF = null;
  function gridDepth(depth, u, v) { // u, v in texture coordinates (v up), bilinear like the sampler.
    const gx = clamp(u * BAKE - 0.5, 0, BAKE - 1), gy = clamp(v * BAKE - 0.5, 0, BAKE - 1), x0 = Math.floor(gx), y0 = Math.floor(gy), x1 = Math.min(BAKE - 1, x0 + 1), y1 = Math.min(BAKE - 1, y0 + 1), a = gx - x0, b = gy - y0;
    return (depth[y0 * BAKE + x0] * (1 - a) + depth[y0 * BAKE + x1] * a) * (1 - b) + (depth[y1 * BAKE + x0] * (1 - a) + depth[y1 * BAKE + x1] * a) * b;
  }
  function visibleMaterial(mesh) {
    const mats = [].concat(mesh?.material || []), wrap = global.HobunjiPortraitTorsoWrap;
    return mats.length > 1 && wrap?.bendSign && wrap.bendSign(mesh) < 0 ? mats[1] : mats[0];
  }
  function offsetZ(mesh, x, y) {
    if (!params.enabled || !mesh) return 0;
    const material = visibleMaterial(mesh), st = material && stateByMaterial.get(material);
    if (!st || !st.sample || !(st.width > 0) || !st.texture) return 0;
    if (THREE_REF) refresh(THREE_REF, material, st); // Settings may have changed since the last draw.
    if (!st.depth) return 0;
    let u = x / st.width + 0.5, v = y / st.height + 0.5;
    const map = material.map;
    if (map) { // Same uv transform the shader sees as vMapUv (portrait flip, rear mirror).
      if (map.matrixAutoUpdate) map.updateMatrix();
      const e = map.matrix.elements, nu = e[0] * u + e[3] * v + e[6]; v = e[1] * u + e[4] * v + e[7]; u = nu;
    }
    return gridDepth(st.depth, u, v);
  }
  function addWorldOffset(mesh, x, y, out) {
    const z = offsetZ(mesh, x, y);
    if (!z || !out) return out;
    const e = mesh.matrixWorld.elements; // Local +Z in world, including the mesh's scale.
    out.x += e[8] * z; out.y += e[9] * z; out.z += e[10] * z;
    stats.samples++;
    return out;
  }
  // Changes whenever offsetZ would answer differently with the pose held (settings, new appearance, camera side).
  function stateKey(mesh) {
    if (!params.enabled || !mesh) return 0;
    const material = visibleMaterial(mesh), st = material && stateByMaterial.get(material);
    return st && st.depth ? 1 + paramsRev * 1e-3 + overrideRev * 1e-5 + (st.traceKey + 2) * 1e-7 + (material === [].concat(mesh.material)[0] ? 0 : 0.5) : 0;
  }

  // --- Shared formula ----------------------------------------------------------------------------
  // CPU twin (tests, samplers): depth in bind-space units from distances (px) and one table row (amount, seam, falloff px).
  // Row [3] > 0: clothing shelf width (px); the seam term then climbs from `seam` to `plateau` over that distance.
  function depthFor(sil, ink, row, plateau = 1) {
    const [amount, seam, fall, shelf] = row;
    const t = (x, f) => { const k = clamp(x / f, 0, 1); return k * k * (3 - 2 * k); };
    const top = shelf > 0 ? Math.max(seam, plateau) : 1, width = shelf > 0 ? shelf : fall;
    return amount * t(Math.max(0, sil - 1), fall) * (seam + (top - seam) * t(Math.max(0, ink - 1), width));
  }

  const GLSL = 'uniform sampler2D hobunjiInflateTex;';
  const FRAG_SHADE = '#ifdef USE_MAP\n\tdiffuseColor.rgb *= 1.0 + texture2D( hobunjiInflateTex, vMapUv ).g; // Inflation shading, baked (js/portrait-inflation.js).\n#endif\n';
  // Cards (animals) are double-sided; the inside of a dome shows through where the two halves part, so it is filled black.
  // `inside` 1: back faces are the inside; -1: front faces are (a rear shell whose geometry winds toward the viewer of the front).
  const FRAG_INSIDE = '\tif ( ! gl_FrontFacing ) diffuseColor.rgb = vec3( 0.0 ); // Inflation seam fill.\n';
  const FRAG_INSIDE_FRONT = '\tif ( gl_FrontFacing ) diffuseColor.rgb = vec3( 0.0 ); // Inflation seam fill (rear shell).\n';
  function injectFragment(source, inside) {
    const anchor = '#include <alphatest_fragment>';
    return source && source.includes(anchor) ? 'uniform sampler2D hobunjiInflateTex;\n' + source.replace(anchor, FRAG_SHADE + (inside > 0 ? FRAG_INSIDE : inside < 0 ? FRAG_INSIDE_FRONT : '') + anchor) : null;
  }

  function injectVertex(source, early) {
    // Raw source still has unresolved #include chunks, so the map's transformed uv (r187 `vMapUv`) is chosen by the preprocessor.
    // `early`: a garment that skins itself in begin_vertex (pants) takes the depth in rest space, before its own skin.
    const apply = '#ifdef USE_MAP\n\ttransformed.z += texture2D( hobunjiInflateTex, vMapUv ).r; // Portrait inflation (js/portrait-inflation.js), bind space.\n#endif\n';
    for (const anchor of early ? ['#include <begin_vertex>'] : ['#include <skinning_vertex>', '#include <project_vertex>']) {
      if (source.includes(anchor)) return GLSL + '\n' + source.replace(anchor, early ? anchor + '\n' + apply : apply + anchor);
    }
    return null;
  }

  // WebGPURenderer draws a converted COPY of the material that carries every own enumerable property, so the state
  // travels on the material itself (`hobunjiInflationState`); the WeakMap only knows the original.
  const stateOfDrawn = m => (m && m.hobunjiInflationState) || stateByMaterial.get(m);
  function setState(material, state) { stateByMaterial.set(material, state); material.hobunjiInflationState = state; }

  function patchMaterial(THREE, material, state) {
    if (!material || patched.has(material)) return material;
    patched.add(material);
    stats.materials++;
    THREE_REF = THREE;
    const previous = material.onBeforeCompile;
    material.onBeforeCompile = function inflationCompile(shader, renderer) {
      previous?.call(this, shader, renderer);
      const owner = this, next = injectVertex(shader.vertexShader, state.early);
      if (!next) return;
      shader.vertexShader = next;
      const frag = injectFragment(shader.fragmentShader, state.inside);
      if (frag) shader.fragmentShader = frag;
      shader.uniforms.hobunjiInflateTex = { get value() { const s = stateByMaterial.get(owner); return s ? refresh(THREE, owner, s) : null; } };
    };
    const previousKey = material.customProgramCacheKey;
    material.customProgramCacheKey = function inflationKey() { return 'hobunji-inflation6|' + (state.inside || 0) + '|' + (previousKey ? previousKey.call(this) : ''); };
    const baseClone = material.clone; // Clones (fades, depth occluders) keep the patch and get their own state.
    if (typeof baseClone === 'function') material.clone = function inflationClone() {
      const copy = patchMaterial(THREE, baseClone.call(this), state), s = stateByMaterial.get(this);
      if (s) setState(copy, { ...s, texture: null, baked: null, depth: null, bakeKey: null, mapImage: null, traceKey: -2, keys: [], kinds: [] });
      return copy;
    };
    // WebGPURenderer: the same single fetch, as the material's positionNode. It is set HERE, before the node material is built:
    // nodes first referenced from inside a setupPosition override (ports.extend) never saw later texture/uniform updates, so a
    // re-bake after the first draw was not re-uploaded. Pants (state.early) skin in their own positionNode, which starts from this one (rest space, before the skin).
    const ports = global.HobunjiNodePorts;
    if (ports?.enabled() && !material.positionNode) {
      const { positionLocal, positionGeometry, normalLocal, normalGeometry, vec3, select } = THREE.TSL, rest = state.early ? positionGeometry : positionLocal;
      // positionNode runs AFTER three's skinning, but the GLSL patch adds z BEFORE it (so the depth rides with the bones). Reproduce that
      // here: push along the skinned bind-space +Z axis, i.e. the skinned normal (flipped on faces whose bind normal points -Z).
      const axis = state.early ? vec3(0, 0, 1) : normalLocal.normalize().mul(select(normalGeometry.z.lessThan(0), -1, 1));
      const tex = ports.textureFromDrawn(({ material: m }) => { const s = stateOfDrawn(m); return s ? refresh(THREE, m, s) : null; });
      material.positionNode = rest.add(axis.mul(tex.sample(ports.drawnMapUv()).level(0).r));
      material.hobunjiNodePort = true;
      if (!material.outputNode) { // Baked shading as the output node: nodes attached here keep receiving texture updates (extend()ed ones froze).
        const { diffuseColor, vec3, vec4, float, frontFacing, select } = THREE.TSL;
        const shadeTex = ports.textureFromDrawn(({ material: m }) => { const s = stateOfDrawn(m); return s ? refresh(THREE, m, s) : null; });
        const lit = diffuseColor.rgb.mul(float(1).add(shadeTex.sample(ports.drawnMapUv()).level(0).g));
        const shown = state.inside > 0 ? select(frontFacing, lit, vec3(0, 0, 0)) : state.inside < 0 ? select(frontFacing, vec3(0, 0, 0), lit) : lit;
        material.outputNode = vec4(shown, diffuseColor.a); // Cards (and pants shells): the inside is black.
      }
    }
    material.needsUpdate = true;
    return material;
  }

  // One material (pants garment, animal card): opts {height, side, sign, early, defaultKind, defaultKey, inside, flatDepth, shareFrom}.
  // shareFrom: an attached material showing the same picture with the same settings (pants front for the rear shell); this
  // one reuses its measured surface and only adds its own sign, hem and shading.
  // inside: 1/-1 fills back/front faces black (cards default to 1); flatDepth(x, yTop) -> {depth, mask}: a flat thickness, in the
  // material's own units, eased in by mask (pants hems thickened to the foot).
  function attachMaterial(THREE, material, opts = {}) {
    if (!THREE?.DataTexture || !THREE.DataUtils || !material || !(Number(opts.height) > 0)) return false;
    const state = { side: opts.side ? 1 : 0, sign: opts.sign, early: !!opts.early, card: !!opts.card, defaultKind: opts.defaultKind || 'flat', defaultKey: opts.defaultKey || null,
      inside: opts.inside != null ? Math.sign(Number(opts.inside) || 0) : (opts.card ? 1 : 0), flatDepth: typeof opts.flatDepth === 'function' ? opts.flatDepth : null, flatDepthRev: 0,
      height: Number(opts.height), texture: null, traceKey: -2, imgW: 0, imgH: 0, keys: [], kinds: [],
      shareFrom: opts.shareFrom && stateByMaterial.get(opts.shareFrom) ? opts.shareFrom : null };
    if (state.shareFrom) stateByMaterial.get(state.shareFrom).sharedBy = true;
    setState(material, state);
    patchMaterial(THREE, material, state);
    if (state.card && params.enabled && THREE.DoubleSide != null) material.side = THREE.DoubleSide; // Domes are double-sided so a gap between the halves shows the (black) inside, not the world behind.
    if (state.early) stats.garments++; else stats.cards++;
    return true;
  }
  // Replaces a material's flat hem (see attachMaterial) and re-bakes it on its next draw.
  function setFlatDepth(material, fn) {
    const state = material && stateByMaterial.get(material);
    if (!state) return false;
    state.flatDepth = typeof fn === 'function' ? fn : null; state.flatDepthRev = (state.flatDepthRev || 0) + 1;
    return true;
  }
  function attach(THREE, mesh, dims = {}) {
    if (!THREE?.DataTexture || !THREE.DataUtils || !mesh) return false;
    const height = Number(dims.height);
    if (!(height > 0)) return false;
    const mats = [].concat(mesh.material || []);
    mats.forEach((material, i) => {
      const state = { side: i === 1 ? 1 : 0, height, width: Number(dims.width) || 0, sample: true, texture: null, traceKey: -2, imgW: 0, imgH: 0, keys: [], kinds: [], defaultKind: 'flat' };
      setState(material, state);
      patchMaterial(THREE, material, state);
    });
    stats.portraits++;
    return true;
  }
  function setParams(next = {}) {
    if ('enabled' in next) params.enabled = next.enabled === true;
    if (next.mode === 'full' || next.mode === 'simple') params.mode = next.mode;
    for (const [key, lo, hi] of [['front', 0, 0.35], ['rear', 0, 0.35], ['scale', 0, 3], ['seam', 0, 1], ['seamLevel', 0, 2], ['falloff', 2, 80], ['falloffScale', 0.25, 3], ['cardScale', 0, 12], ['cardFalloff', 0.25, 3], ['shelf', 1, 40], ['plateau', 0, 1], ['hairBlend', 0, 120], ['smooth', 0, 40], ['smoothKeep', 0, 0.1], ['sideHairAdd', 0, 0.35], ['beardAdd', 0, 0.35], ['headAdd', 0, 0.35], ['cardShelf', 1, 40], ['cardDepth', 0, 0.35], ['shade', 0, 1.5], ['shadeDark', 0, 1], ['rim', 0, 1]]) {
      if (Number.isFinite(Number(next[key]))) params[key] = clamp(Number(next[key]), lo, hi);
    }
    if ('quilt' in next) params.quilt = next.quilt !== false;
    if ('hairInherit' in next) params.hairInherit = next.hairInherit !== false;
    paramsRev++;
    return { ...params };
  }
  // ?portraitInflation=1 (or localStorage hobunjiPortraitInflation=1) turns it on while the feature is a spike.
  try {
    const q = new URLSearchParams(global.location?.search || '').get('portraitInflation');
    const stored = global.localStorage?.getItem('hobunjiPortraitInflation');
    const flag = q !== null ? q : stored; // '1' = full, 'simple' = only overwear and pauldrons.
    if (flag === '1' || flag === 'simple') { params.enabled = true; params.mode = flag === 'simple' ? 'simple' : 'full'; }
  } catch (e) { /* storage blocked */ }

  global.HobunjiPortraitInflation = Object.freeze({
    DEFAULTS, GLSL, registerBehindView, registerSpeciesJson, setSpeciesBodyOffsets, bodyOffset, getSpeciesBodyOffsets: sp => { const o = speciesBody.get(speciesKey(sp)); return o ? { ...o } : null; }, attach, setParams, getParams: () => ({ ...params }), isEnabled: () => params.enabled, inflates, mode: () => params.mode, buildFields, depthFor,
    offsetZ, addWorldOffset, stateKey, rowsFor, attachMaterial, setFlatDepth, planeSegments: () => (params.enabled ? 14 : 1), traceFor, noteTrace, setSpriteInflation, registerCosmeticJson, effective, isExpression,
    shapeFor, standardAdd: slot => STANDARD_ADD[slot] ?? 0, spriteSources: name => (spriteSources.get(name) || []).slice(), getSpriteInflation: key => { const o = key ? overrideFor(key) : null; return o ? { ...o } : null; }, stateOf: material => stateByMaterial.get(material) || null,
    debug: () => ({ ...params, ...stats, overrides: overrides.size }),
  });
})(typeof window === 'undefined' ? globalThis : window);
