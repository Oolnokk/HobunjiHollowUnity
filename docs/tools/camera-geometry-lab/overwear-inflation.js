// Isolated Camera Geometry Lab experiment. The real portrait compositor
// supplies fitted, tinted slices; the live skeleton and torso wrap are shared.
(function (global) {
  'use strict';

  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  const finite = (x, fallback) => Number.isFinite(Number(x)) ? Number(x) : fallback;

  // Padded chamfer distance to transparent pixels, including canvas borders
  // and holes. Cached once per garment face, not recalculated while orbiting.
  // With `seamLuma` (0-255) the result is an INK field instead: only opaque
  // pixels darker than it (black outlines) seed distance 0; transparency does
  // not, so the silhouette edge is never mistaken for a seam. Combined with the
  // silhouette field at depth time, seams rise less than the colored regions
  // between them, which each inflate on their own ("quilt" mode).
  function distanceField(rgba, width, height, alphaThreshold = 0.35, seamLuma = 0) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
        rgba?.length !== width * height * 4) throw new Error('Invalid overwear alpha image');
    const stride = width + 2, rows = height + 2; // Transparent guard band.
    const d = new Float32Array(stride * rows);
    const inkMode = finite(seamLuma, 0) > 0;
    if (inkMode) d.fill(width + height); // No ink anywhere means unbounded distance.
    const cutoff = clamp(finite(alphaThreshold, 0.35), 0, 1) * 255;
    let count = 0, seams = 0; // Occupied / black-ink pixels, for lab diagnostics.
    const inkCut = clamp(finite(seamLuma, 0), 0, 255);
    for (let y = 1; y <= height; y++) for (let x = 1; x <= width; x++) {
      const p = ((y - 1) * width + x - 1) * 4;
      if (rgba[p + 3] > cutoff) {
        count++;
        if (inkCut > 0 && 0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2] < inkCut) {
          seams++;
          d[y * stride + x] = 0;
        }
        else if (!inkMode) d[y * stride + x] = width + height;
      }
    }
    const diagonal = Math.SQRT2;
    for (let y = 1; y <= height; y++) for (let x = 1; x <= width; x++) {
      const i = y * stride + x;
      d[i] = Math.min(d[i], d[i - 1] + 1, d[i - stride] + 1,
        d[i - stride - 1] + diagonal, d[i - stride + 1] + diagonal);
    }
    for (let y = height; y >= 1; y--) for (let x = width; x >= 1; x--) {
      const i = y * stride + x;
      d[i] = Math.min(d[i], d[i + 1] + 1, d[i + stride] + 1,
        d[i + stride - 1] + diagonal, d[i + stride + 1] + diagonal);
    }
    return {d, stride, width, height, count, seams};
  }

  // Continuous sampling in the texture's unflipped pixel coordinates. The
  // first opaque pixel stays flat, so the painted outline is not inflated.
  function sampleDistance(field, u, v) {
    const {d, stride, width, height} = field;
    const x = clamp(u * width + 0.5, 0, width + 1);
    const y = clamp((1 - v) * height + 0.5, 0, height + 1);
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const x1 = Math.min(width + 1, x0 + 1), y1 = Math.min(height + 1, y0 + 1);
    const a = x - x0, b = y - y0;
    const t = d[y0 * stride + x0] * (1 - a) + d[y0 * stride + x1] * a;
    const bottom = d[y1 * stride + x0] * (1 - a) + d[y1 * stride + x1] * a;
    return Math.max(0, t * (1 - b) + bottom * b - 1);
  }

  // Quilt cells: 4-connected runs of opaque, non-ink pixels that ALSO share one
  // source sprite (`owners`: per-pixel sprite id from the compositor trace; a
  // cell therefore never straddles two sprites). Specks under
  // MIN_REGION_PIXELS fold into id 0 ("default"), which also covers seams.
  // Ink pixels then adopt the nearest cell id (a few passes) so a vertex that
  // lands on an outline still reads a neighbouring cell's settings.
  const MIN_REGION_PIXELS = 12;
  function labelRegions(rgba, width, height, alphaThreshold = 0.35, seamLuma = SEAM_LUMA, owners = null) {
    if (rgba?.length !== width * height * 4) throw new Error('Invalid overwear alpha image');
    const cutoff = clamp(finite(alphaThreshold, 0.35), 0, 1) * 255, n = width * height;
    const kind = new Uint8Array(n); // 0 transparent, 1 ink, 2 fill
    for (let i = 0; i < n; i++) {
      const p = i * 4;
      if (rgba[p + 3] > cutoff) kind[i] = 0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2] < seamLuma ? 1 : 2;
    }
    const raw = new Int32Array(n), areas = [0], rawOwner = [0], stack = new Int32Array(n);
    const own = i => owners ? owners[i] : 0;
    for (let s = 0; s < n; s++) {
      if (kind[s] !== 2 || raw[s]) continue;
      const id = areas.length;
      let top = 0, area = 0;
      stack[top++] = s; raw[s] = id;
      while (top) {
        const i = stack[--top], x = i % width;
        area++;
        const o = own(s);
        if (x > 0 && kind[i - 1] === 2 && !raw[i - 1] && own(i - 1) === o) {raw[i - 1] = id; stack[top++] = i - 1;}
        if (x < width - 1 && kind[i + 1] === 2 && !raw[i + 1] && own(i + 1) === o) {raw[i + 1] = id; stack[top++] = i + 1;}
        if (i >= width && kind[i - width] === 2 && !raw[i - width] && own(i - width) === o) {raw[i - width] = id; stack[top++] = i - width;}
        if (i < n - width && kind[i + width] === 2 && !raw[i + width] && own(i + width) === o) {raw[i + width] = id; stack[top++] = i + width;}
      }
      areas.push(area); rawOwner.push(own(s));
    }
    const remap = new Int32Array(areas.length), kept = [0], keptOwner = [0];
    for (let id = 1; id < areas.length; id++) if (areas[id] >= MIN_REGION_PIXELS) {remap[id] = kept.length; kept.push(areas[id]); keptOwner.push(rawOwner[id]);}
    const ids = new Int32Array(n);
    for (let i = 0; i < n; i++) ids[i] = remap[raw[i]];
    for (let pass = 0; pass < 3; pass++) {
      const prev = ids.slice();
      for (let i = 0; i < n; i++) {
        if (kind[i] !== 1 || prev[i]) continue;
        const x = i % width;
        ids[i] = (x > 0 && prev[i - 1]) || (x < width - 1 && prev[i + 1]) || (i >= width && prev[i - width]) || (i < n - width && prev[i + width]) || 0;
      }
    }
    return {ids, kind, width, height, count: kept.length - 1, areas: kept, owner: keptOwner};
  }

  // Texture-space lookup, same convention as sampleDistance (unflipped pixels).
  function regionAt(regions, u, v) {
    const x = clamp(Math.floor(u * regions.width), 0, regions.width - 1);
    const y = clamp(Math.floor((1 - v) * regions.height), 0, regions.height - 1);
    return regions.ids[y * regions.width + x];
  }

  // RGBA picker image: one hue per sprite (cells alternate lightness so they
  // read as separate), dark seams, every cell of the selected sprite lightened.
  function regionPixels(regions, spriteOfCell, selectedSprite = -1) {
    const out = new Uint8ClampedArray(regions.width * regions.height * 4);
    for (let i = 0; i < regions.ids.length; i++) {
      const id = regions.ids[i], k = regions.kind[i], p = i * 4;
      let r = 14, g = 18, b = 22;
      if (k) {
        if (id) {
          const sprite = spriteOfCell[id], h = (sprite * 137.508 + 20) % 360;
          const l = sprite === selectedSprite ? 0.74 - (id % 2) * 0.06 : 0.42 + (id % 2) * 0.07, a = 0.55 * Math.min(l, 1 - l);
          const f = n => Math.round(255 * (l - a * Math.max(-1, Math.min((n + h / 30) % 12 - 3, 9 - (n + h / 30) % 12, 1))));
          r = f(0); g = f(8); b = f(4);
        } else {r = g = b = k === 1 ? 4 : 70;}
      }
      out[p] = r; out[p + 1] = g; out[p + 2] = b; out[p + 3] = 255;
    }
    return out;
  }

  function inflationWeight(distance, falloffPixels) {
    const t = clamp(distance / Math.max(1, finite(falloffPixels, 1)), 0, 1);
    return t * t * (3 - 2 * t); // Smooth at the outline and the plump interior.
  }

  const FLAT = {scale: 0, seam: 1, falloff: 1}; // A flat sprite keeps only the base gap.
  const SEAM_LUMA = 56; // Rec.709 luma below which an opaque pixel counts as black outline ink.
  const OWN_PLANES = ['pauldron']; // Game depth: pieces on a plane of their own, in front of the garment plane, in this order.

  // planes: the compositor's ordered two-plane capture (split.slices): pauldrons, beards and side hair go on the inflating plane
  // with the overwear.
  function makeSlices(make, planes = false) {
    return planes ? {below: make(), garment: make(), above: make(), make, ready: false} : {below: make(), garment: make(), above: make(), ready: false};
  }

  // Receives, from the portrait compositor, which sprite owns every pixel of
  // the finished composite (key = the sprite's image URL).
  function makeTrace(width, height) {
    return {width, height, keys: [], owner: new Int32Array(width * height), ready: false};
  }
  const UNTRACED = '(untraced)';
  const spriteName = key => key === UNTRACED || !key.includes('/') ? key : decodeURIComponent(key.split('?')[0].split('/').pop()).replace(/\.png$/i, '');

  function prepareFace(split, rear, api, THREE, name, alphaThreshold, sprites, gameDepth = false) {
    if (!split?.ready) throw new Error('Portrait did not return overwear slices');
    // Keep the head/hood/pauldrons in their original picture plane. Clip
    // garment pixels covered by these higher layers, rather than bulging them.
    // With split.slices (ordered two-plane capture) the inflating plane holds only the garment slices (overwear, pauldrons, masks, beards,
    // side hair) and the base plane everything else: in draw order, a garment slice is painted on, a base slice erases what it covers.
    // Game depth: pauldrons get a plane of their own in front of the garment's (OWN_PLANES). Every inflating plane's picture is its own
    // slices in draw order, erased by every later slice of any other plane, so each pixel shows on exactly one inflating plane (the
    // overwear under a pauldron is not kept behind it). The base plane stays whole behind them all. Lab depth folds them into the garment.
    const planeOf = p => p === 'base' || gameDepth && OWN_PLANES.includes(p) ? p : 'garment';
    const slices = Array.isArray(split.slices) ? split.slices : [{plane: 'base', canvas: split.above}];
    const ordered = [{plane: 'garment', canvas: split.garment}, ...slices].map(slice => ({plane: planeOf(slice.plane), canvas: slice.canvas}));
    const base = api.makeVariantCanvas(split.below), baseCtx = base.getContext('2d');
    for (const slice of ordered) if (slice.plane === 'base') baseCtx.drawImage(slice.canvas, 0, 0);
    const planeArt = (plane, also = []) => { // also: other planes painted in as well (the garment plane's measure includes the pauldrons).
      const art = api.makeVariantCanvas(split.garment), ctx = art.getContext('2d');
      ctx.clearRect(0, 0, art.width, art.height);
      for (const slice of ordered) {
        ctx.globalCompositeOperation = slice.plane === plane || also.includes(slice.plane) ? 'source-over' : 'destination-out';
        ctx.drawImage(slice.canvas, 0, 0);
      }
      ctx.globalCompositeOperation = 'source-over';
      return rear ? api.makeVariantCanvas(art, {flipX:true}) : art;
    };
    const baseArt = rear ? api.makeVariantCanvas(base, {flipX:true}) : base;
    const garmentArt = planeArt('garment');
    const ownArts = gameDepth ? OWN_PLANES.map(plane => planeArt(plane)) : [];
    if (gameDepth) { // The game module (js/portrait-inflation.js) shapes the garment plane from the piece trace; the base plane never rises.
      baseArt.hobunjiInflationFlat = true;
      // The whole avatar, for where pauldrons and masks meet their own sprite on the other face (smooth there, sheer elsewhere).
      const whole = api.makeVariantCanvas(split.below), wctx = whole.getContext('2d');
      for (const c of [split.garment, ...slices.map(slice => slice.canvas)]) wctx.drawImage(c, 0, 0);
      const outline = rear ? api.makeVariantCanvas(whole, {flipX:true}) : whole;
      if (ownArts.length) { // The garment plane carries on under the pauldrons (out of sight) instead of dipping toward their holes.
        garmentArt.hobunjiInflationMeasure = planeArt('garment', OWN_PLANES);
        garmentArt.hobunjiInflationHide = OWN_PLANES.slice();
        for (const art of ownArts) art.hobunjiInflationOwnPlane = true;
      }
      for (const art of [garmentArt, ...ownArts]) {
        art.hobunjiInflationOutline = outline;
        const source = art.hobunjiTraceSource; // makeVariantCanvas points a (mirrored) picture at its unmirrored source.
        if (source && split.trace?.ready) global.HobunjiPortraitInflation?.noteTrace?.(source, split.trace);
      }
    }
    const pixels = garmentArt.getContext('2d').getImageData(0, 0, garmentArt.width, garmentArt.height);
    // Both fields are baked once per outfit so toggling quilt mode is free.
    const field = distanceField(pixels.data, pixels.width, pixels.height, alphaThreshold);
    const quilt = distanceField(pixels.data, pixels.width, pixels.height, alphaThreshold, SEAM_LUMA);
    const face = rear ? 'back' : 'front';
    // Per-pixel sprite owners follow the same rear mirror as the artwork. Without a
    // trace everything is one untraced sprite.
    const trace = split.trace?.ready && split.trace.owner.length === pixels.width * pixels.height ? split.trace : null;
    let owners = trace ? trace.owner : null;
    if (owners && rear) {
      const flipped = new Int32Array(owners.length);
      for (let y = 0; y < pixels.height; y++) for (let x = 0; x < pixels.width; x++) flipped[y * pixels.width + x] = owners[y * pixels.width + pixels.width - 1 - x];
      owners = flipped;
    }
    const regions = labelRegions(pixels.data, pixels.width, pixels.height, alphaThreshold, SEAM_LUMA, owners);
    regions.sprite = Int32Array.from(regions.owner, o => o && trace ? sprites.index(trace.keys[o - 1], trace.kinds?.[o - 1]) : sprites.index(UNTRACED, 'inflate'));
    return {
      base: api.makePortraitTexture(THREE, baseArt, name + '_base', face),
      garment: api.makePortraitTexture(THREE, garmentArt, name + '_garment', face),
      own: ownArts.map((art, k) => api.makePortraitTexture(THREE, art, name + '_' + OWN_PLANES[k], face)),
      field, quilt, regions,
    };
  }

  // opts.gameDepth: the garment plane is shaped by the game module (its defaults and each piece's item data) instead of the lab
  // sliders; the lab only keeps a small gap so the two planes never z-fight. Needs the avatar built with the game module on.
  function attach(THREE, avatar, slices, opts = {}) {
    const gameDepth = opts.gameDepth === true;
    const source = avatar.userData?.neckRig?.skinnedPlane;
    const api = global.PNGPlaneAvatar;
    if (!source?.isSkinnedMesh || !Array.isArray(source.material) || source.material.length !== 2) {
      throw new Error('Overwear inflation needs the lab’s skinned front/back portrait');
    }
    const height = avatar.userData.portraitModelHeight; // World depth is expressed as a fraction of this height.
    if (!(height > 0 && Number.isFinite(height))) throw new Error('Invalid portrait height');
    const originals = source.material.map(mat => mat.map);
    const spriteKeys = [UNTRACED]; // Sprite registry shared by both faces; index 0 is the untraced bucket.
    const defaultMode = new Map([[UNTRACED, 'inflate']]); // Per sprite, from the compositor: 'inflate' (clothing, side hair) or 'flat'.
    const sprites = {index: (key, kind) => {
      let i = spriteKeys.indexOf(key);
      if (i < 0) i = spriteKeys.push(key) - 1;
      if (!defaultMode.has(key)) defaultMode.set(key, kind === 'flat' ? 'flat' : 'inflate');
      return i;
    }};
    const modeOf = key => overrides.get(key)?.mode || defaultMode.get(key) || 'inflate';
    const faces = [], materials = []; // Owned textures/materials; never dispose the shared skeleton.
    const ownMeshes = []; // Game depth: one mesh per OWN_PLANES entry.
    let mesh = null, geometry = null, lastSourceGeometry = null, lastShape = null, active = false, disposed = false;
    let weights = null, inkWeights = null, vertSprite = null, rev = 0, overrides = new Map(), spriteOv = [], bridged = 0, peak = [0, 0], hasGarment = false; // Bind-space samples and measured peak depths for the live readout.

    function dispose() {
      if (disposed) return;
      disposed = true;
      clearPants();
      for (let i = 0; i < originals.length; i++) source.material[i].map = originals[i];
      mesh?.removeFromParent();
      geometry?.dispose();
      for (const extra of ownMeshes) {extra.removeFromParent(); extra.geometry.dispose();}
      for (const material of materials) material.dispose();
      for (const face of faces) {face.base.dispose(); face.garment.dispose(); for (const t of face.own || []) t.dispose();}
    }

    function rebuildGeometry() {
      geometry?.dispose();
      lastSourceGeometry = source.geometry;
      geometry = source.geometry.clone();
      mesh.geometry = geometry;
      const uv = geometry.getAttribute('uv'), normal = geometry.getAttribute('normal');
      weights = new Float32Array(uv.count);
      inkWeights = new Float32Array(uv.count);
      vertSprite = new Int32Array(uv.count);
      // The rear source canvas has already been flipped once just like the
      // normal avatar; honor the live global portrait UV flip as well.
      const mapU = (i, u) => u * faces[i].garment.repeat.x + faces[i].garment.offset.x;
      for (let i = 0; i < uv.count; i++) {
        const side = normal.getZ(i) < 0 ? 1 : 0, u = mapU(side, uv.getX(i)), v = uv.getY(i);
        weights[i] = sampleDistance(faces[side].field, u, v);
        inkWeights[i] = sampleDistance(faces[side].quilt, u, v);
        vertSprite[i] = faces[side].regions.sprite[regionAt(faces[side].regions, u, v)] || 0;
      }
      // Seam-bridge diagnostic: a mesh edge whose endpoints both rise but
      // whose midpoint lies on a seam would pull the seam up with it.
      const index = geometry.getIndex();
      const tris = (index ? index.count : uv.count) / 3;
      const at = k => index ? index.getX(k) : k;
      bridged = 0;
      for (let t = 0; t < tris; t++) for (let e = 0; e < 3; e++) {
        const a = at(t * 3 + e), b = at(t * 3 + (e + 1) % 3);
        if (inkWeights[a] <= 0 || inkWeights[b] <= 0) continue;
        const side = normal.getZ(a) < 0 ? 1 : 0;
        const mid = sampleDistance(faces[side].quilt, mapU(side, (uv.getX(a) + uv.getX(b)) / 2), (uv.getY(a) + uv.getY(b)) / 2);
        if (mid <= 0) bridged++;
      }
      lastShape = null;
    }

    // --- Pants: a separate skinned garment plane (PantsGarmentRenderer). Its art goes through the same distance
    // fields and cells as a sprite called 'pants'; the resulting per-vertex depth is handed to the garment, which adds
    // it to its rest grid before skinning. Re-baked when the garment's texture changes (appearance swaps).
    let pants = null, pantsApplied = false;
    // Settings that decide how a sprite's cells inflate. Uniform: every cell (any sprite, body included) gets the
    // same multipliers. Otherwise the sprite's own mode/multipliers apply. `add` (per sprite, a fraction of
    // portrait height) is extra depth on top in either case.
    const shapeOf = settings => ({quilt: settings.quilt === true, seam: clamp(finite(settings.seam, 0.25), 0, 1),
      uniform: settings.uniform === true, uScale: clamp(finite(settings.uniformScale, 3), 0, 3),
      uSeam: clamp(finite(settings.uniformSeam, 1), 0, 2), uFall: clamp(finite(settings.uniformFalloff, 3), 0.25, 3),
      shelf: clamp(finite(settings.shelf, 40), 1, 40), plateau: clamp(finite(settings.plateau, 1), 0, 1)});
    const shapeKey = p => [p.quilt, p.seam, p.uniform, p.uScale, p.uSeam, p.uFall, p.shelf, p.plateau].join('|');
    // Clothing (the compositor's kind, whatever mode the sprite is set to) rises by distance from the nearest seam: from the
    // seam level, over `shelf` px per 200 of height, to `plateau`, then level, so cell size no longer sets its height.
    // shelf 40 = off. Same formula as js/portrait-inflation.js.
    const seamRise = (ink, fp, seamLevel, clothing, p, fieldHeight) => clothing && p.shelf < 40
      ? seamLevel + (Math.max(seamLevel, p.plateau) - seamLevel) * inflationWeight(ink, Math.max(1, p.shelf * fieldHeight / 200))
      : seamLevel + (1 - seamLevel) * inflationWeight(ink, fp);
    function effectiveFor(key, p) {
      const o = overrides.get(key), add = o?.add || 0;
      if (p.uniform) return {scale: p.uScale, seam: p.uSeam, falloff: p.uFall, add};
      if (modeOf(key) === 'flat') return {...FLAT, add};
      return o ? {scale: o.scale, seam: o.seam, falloff: o.falloff, add} : null;
    }
    function bakePants() {
      const h = pants.handle, image = h.texture?.image, uv = h.geometry?.getAttribute('uv');
      if (!image?.getContext || !uv) return;
      const w = image.width, ht = image.height, data = image.getContext('2d').getImageData(0, 0, w, ht).data;
      const cutoff = h.material?.alphaTest > 0 ? h.material.alphaTest : 0.35;
      pants.field = distanceField(data, w, ht, cutoff);
      pants.quilt = distanceField(data, w, ht, cutoff, SEAM_LUMA);
      pants.regions = labelRegions(data, w, ht, cutoff);
      const index = sprites.index('pants', 'inflate');
      pants.regions.sprite = new Int32Array(pants.regions.count + 1).fill(index);
      pants.weights = new Float32Array(uv.count); pants.inkWeights = new Float32Array(uv.count); pants.vertSprite = new Int32Array(uv.count);
      for (let i = 0; i < uv.count; i++) {
        pants.weights[i] = sampleDistance(pants.field, uv.getX(i), uv.getY(i));
        pants.inkWeights[i] = sampleDistance(pants.quilt, uv.getX(i), uv.getY(i));
      }
      pants.texture = h.texture; pants.key = ''; pants.offsets = new Float32Array(uv.count);
      lastShape = null; rev++; // The sprite list changed.
    }
    function clearPants() {
      if (!pants || !pantsApplied) return;
      pantsApplied = false; pants.key = '';
      if (!pants.handle.disposed) pants.handle.setDepthOffsets?.(null);
    }
    function updatePants(settings) {
      const h = pants.handle;
      if (h.disposed || !h.setDepthOffsets) return;
      if (h.texture && h.texture !== pants.texture) bakePants();
      if (!pants.field) return;
      const frontAmount = clamp(finite(settings.front, 0), 0, 0.35), falloff = clamp(finite(settings.falloff, 16), 1, 80);
      const shape = shapeOf(settings), quilt = shape.quilt, seam = shape.seam;
      const key = [frontAmount, falloff, shapeKey(shape), rev, pants.texture?.id].join('|');
      if (pants.key === key) return;
      pants.key = key;
      const ov = effectiveFor('pants', shape);
      const fp = falloff * (ov ? ov.falloff : 1) * pants.field.height / 200, seamLevel = ov ? clamp(seam * ov.seam, 0, 1) : seam;
      for (let i = 0; i < pants.offsets.length; i++) {
        const rise = inflationWeight(pants.weights[i], fp) * (quilt ? seamRise(pants.inkWeights[i], fp, seamLevel, true, shape, pants.field.height) : 1);
        pants.offsets[i] = height * (frontAmount * (ov ? ov.scale : 1) + (ov ? ov.add : 0)) * rise;
      }
      pants.peak = Math.max(0, ...pants.offsets) / height;
      if (h.setDepthOffsets(pants.offsets)) pantsApplied = true;
    }
    function attachPants(handle) {
      clearPants();
      pants = handle?.geometry ? {handle, texture: null, field: null, key: ''} : null;
    }

    // One depth formula for mesh vertices and for CPU surface queries (hands, pets, merging geometry).
    // Silhouette edge stays flat; near a seam the rise is only `seam` of full. `cur` is the last applied shape.
    let cur = null;
    function depthOf(side, sil, ink, sprite) {
      const ov = spriteOv[sprite]; // Per-sprite mode and multipliers on that sprite's cells.
      const fraction = (side ? cur.rear : cur.front) * (ov ? ov.scale : 1) + (ov ? ov.add : 0); // Additive depth is a fraction of portrait height, on top.
      const fp = cur.falloff * (ov ? ov.falloff : 1) * faces[side].field.height / 200, seamLevel = ov ? clamp(cur.seam * ov.seam, 0, 1) : cur.seam;
      const rise = inflationWeight(sil, fp) * (cur.quilt ? seamRise(ink, fp, seamLevel, defaultMode.get(spriteKeys[sprite]) === 'inflate', cur.shape, faces[side].field.height) : 1);
      return height * (cur.gap + fraction * rise);
    }
    const texU = (side, u) => u * faces[side].garment.repeat.x + faces[side].garment.offset.x;
    // Exact surface depth (portrait-height units) at a portrait UV, as drawn: the CPU twin of the vertex term.
    function depthAt(side, u, v) {
      if (!cur) return 0;
      const f = faces[side], tu = texU(side, u);
      return depthOf(side, sampleDistance(f.field, tu, v), sampleDistance(f.quilt, tu, v), f.regions.sprite[regionAt(f.regions, tu, v)] || 0);
    }
    // n x n depth samples at cell centres: the small CPU copy gameplay would read back once per appearance.
    function surfaceGrid(side, n) {
      const grid = new Float32Array(n * n);
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) grid[y * n + x] = depthAt(side, (x + 0.5) / n, 1 - (y + 0.5) / n);
      return grid;
    }
    function gridDepth(grid, n, u, v) { // Bilinear read of surfaceGrid.
      const gx = clamp(u * n - 0.5, 0, n - 1), gy = clamp((1 - v) * n - 0.5, 0, n - 1);
      const x0 = Math.floor(gx), y0 = Math.floor(gy), x1 = Math.min(n - 1, x0 + 1), y1 = Math.min(n - 1, y0 + 1), a = gx - x0, b = gy - y0;
      return (grid[y0 * n + x0] * (1 - a) + grid[y0 * n + x1] * a) * (1 - b) + (grid[y1 * n + x0] * (1 - a) + grid[y1 * n + x1] * a) * b;
    }

    const gamePeak = () => [0, 1].map(side => { let m = 0; // Every inflating plane of that side (garment, pauldron).
      materials.forEach((mat, j) => { if (j % 2 !== side) return; const st = global.HobunjiPortraitInflation?.stateOf?.(mat); if (st?.depth) for (const v of st.depth) m = Math.max(m, Math.abs(v)); });
      return m / height; });
    function update(settings) {
      if (disposed) return;
      if (pants) { if (settings.enabled === true) updatePants(settings); else clearPants(); }
      active = settings.enabled === true && hasGarment;
      mesh.visible = active && settings.portraitVisible !== false;
      for (const extra of ownMeshes) extra.visible = mesh.visible;
      for (let i = 0; i < originals.length; i++) {
        const next = active ? faces[i].base : originals[i];
        if (source.material[i].map !== next) source.material[i].map = next;
      }
      if (!active) return;
      if (gameDepth) { // Depth comes from the game module's shader; here only the gap in front of the flat plane.
        const gap = clamp(finite(settings.gap, 0.002), 0.0005, 0.03);
        if (source.geometry !== lastSourceGeometry) {
          rebuildGeometry();
          for (const extra of ownMeshes) {extra.geometry.dispose(); extra.geometry = source.geometry.clone();}
        }
        if (lastShape?.gap === gap && lastShape.game) return;
        lastShape = {gap, game: true, flip: faces[0].garment.repeat.x};
        const normal = geometry.getAttribute('normal'), bindPos = source.geometry.getAttribute('position');
        [geometry, ...ownMeshes.map(extra => extra.geometry)].forEach((g, k) => { // Each plane one gap further forward.
          const pos = g.getAttribute('position');
          for (let i = 0; i < pos.count; i++) pos.setZ(i, bindPos.getZ(i) + (normal.getZ(i) < 0 ? -1 : 1) * height * gap * (k + 1));
          pos.needsUpdate = true;
        });
        return;
      }
      const front = clamp(finite(settings.front, 0), 0, 0.35), rear = clamp(finite(settings.rear, 0), 0, 0.35);
      const falloff = clamp(finite(settings.falloff, 16), 1, 80);
      const gap = clamp(finite(settings.gap, 0.002), 0.0005, 0.03);
      const shape = shapeOf(settings), quilt = shape.quilt, seam = shape.seam;
      const flip = faces[0].garment.repeat.x; // Retessellate if the portrait flip or source grid changed.
      if (source.geometry !== lastSourceGeometry || lastShape?.flip !== flip) rebuildGeometry();
      if (lastShape && lastShape.front === front && lastShape.rear === rear &&
          lastShape.falloff === falloff && lastShape.gap === gap && lastShape.shape === shapeKey(shape) && lastShape.rev === rev) return;
      lastShape = {front, rear, falloff, gap, flip, shape: shapeKey(shape), rev};
      spriteOv = spriteKeys.map(key => effectiveFor(key, shape));
      peak = [0, 0];
      const pos = geometry.getAttribute('position'), normal = geometry.getAttribute('normal');
      const bindPos = source.geometry.getAttribute('position');
      // No UV or x/y displacement, no cumulative edits. The two authored
      // faces bulge in opposite directions and share the live spine skin.
      cur = {front, rear, falloff, gap, quilt, seam, shape};
      for (let i = 0; i < pos.count; i++) {
        const side = normal.getZ(i) < 0 ? 1 : 0;
        const depth = depthOf(side, weights[i], inkWeights[i], vertSprite[i]);
        pos.setZ(i, bindPos.getZ(i) + (side ? -depth : depth));
        if (weights[i] > 0) peak[side] = Math.max(peak[side], depth / height);
      }
      pos.needsUpdate = true;
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
    }

    try {
      for (let i = 0; i < 2; i++) {
        faces.push(prepareFace(slices[i], i === 1, api, THREE, 'lab_overwear_' + i, source.material[i].alphaTest, sprites, gameDepth));
        // Clones retain the torso-wrap shader and its live source state.
        const material = source.material[i].clone();
        material.map = faces[i].garment;
        material.skinning = true;
        material.name = 'lab_inflated_overwear_' + i;
        materials.push(material);
      }
      hasGarment = faces.some(face => face.field.count > 0);
      // One geometry, two independent face groups (only front-facing art is
      // drawn). Child transform is identity; its bind matrix matches the source.
      mesh = new THREE.SkinnedMesh(source.geometry.clone(), materials.slice());
      geometry = mesh.geometry;
      mesh.name = 'LabInflatedOverwear';
      mesh.userData.noOutline = true;
      mesh.userData.labInflatedOverwear = true;
      mesh.frustumCulled = false;
      mesh.renderOrder = source.renderOrder + 1;
      mesh.raycast = () => {};
      mesh.visible = false;
      source.add(mesh);
      mesh.bind(source.skeleton, source.bindMatrix);
      if (gameDepth) OWN_PLANES.forEach((plane, k) => {
        const mats = [0, 1].map(i => { const m = source.material[i].clone(); m.map = faces[i].own[k]; m.skinning = true; m.name = 'lab_inflated_' + plane + '_' + i; materials.push(m); return m; });
        const extra = new THREE.SkinnedMesh(source.geometry.clone(), mats);
        extra.name = 'LabInflated_' + plane; extra.userData.noOutline = true; extra.frustumCulled = false; extra.raycast = () => {};
        extra.renderOrder = source.renderOrder + 2 + k; extra.visible = false;
        source.add(extra); extra.bind(source.skeleton, source.bindMatrix);
        ownMeshes.push(extra);
      });
      rebuildGeometry();
    } catch (error) {
      dispose();
      throw error;
    }
    // Per-sprite multipliers on the shared sliders (height, seam level, falloff),
    // applied to every cell that originates from that sprite.
    function setSprite(key, values) {
      if (!spriteKeys.includes(key)) return false;
      const mode = values?.mode === 'flat' || values?.mode === 'inflate' ? values.mode : null;
      const next = {scale: clamp(finite(values?.scale, 1), 0, 3), seam: clamp(finite(values?.seam, 1), 0, 2), falloff: clamp(finite(values?.falloff, 1), 0.25, 3)};
      if (mode && mode !== defaultMode.get(key)) next.mode = mode;
      next.add = clamp(finite(values?.add, 0), 0, 0.35);
      if (!values || (!next.mode && next.scale === 1 && next.seam === 1 && next.falloff === 1 && next.add === 0)) overrides.delete(key);
      else overrides.set(key, next);
      rev++;
      return true;
    }
    function resetSprites() {overrides.clear(); rev++;}
    const getSprite = key => ({scale: 1, seam: 1, falloff: 1, add: 0, ...(overrides.get(key) || {}), mode: modeOf(key),
      cells: faces.reduce((n, face) => n + face.regions.sprite.filter((s, c) => c && spriteKeys[s] === key).length, 0) + (key === 'pants' ? pants?.regions?.count || 0 : 0)});
    const spriteIdAt = (side, x, y) => {
      const r = faces[side].regions;
      return spriteKeys[r.sprite[r.ids[clamp(Math.floor(y), 0, r.height - 1) * r.width + clamp(Math.floor(x), 0, r.width - 1)]]] ?? null;
    };
    return {update, dispose, attachPants, depthAt, surfaceGrid, gridDepth, setSprite, resetSprites, getSprite, spriteIdAt, spriteName,
      // Sprites that own at least one cell, with their name, for the lab list.
      sprites: () => spriteKeys.map((key, i) => ({key, name: spriteName(key), mode: modeOf(key),
        cells: faces.reduce((n, face) => n + face.regions.sprite.filter((s, c) => c && s === i).length, 0) + (key === 'pants' ? pants?.regions?.count || 0 : 0)})).filter(s => s.cells),
      regionSize: side => [faces[side].regions.width, faces[side].regions.height],
      regionPixels: (side, selectedKey) => regionPixels(faces[side].regions, faces[side].regions.sprite, spriteKeys.indexOf(selectedKey)),
      get active() {return active;}, snapshot: () => (gameDepth && (peak = gamePeak()), { // Game depth: read the module's bake as drawn.
      active, opaquePixels: faces.map(face => face.field.count), seamPixels: faces.map(face => face.quilt.seams), bridgedEdges: bridged, regions: faces.map(face => face.regions.count), sprites: spriteKeys.length - 1 || 1, overrides: overrides.size, pants: pants?.field ? {opaquePixels: pants.field.count, cells: pants.regions.count, peak: pants.peak || 0} : null, peak: [...peak],
      triangles: geometry.getAttribute('position').count / 3,
    })};
  }

  const api = {distanceField, sampleDistance, inflationWeight, labelRegions, regionAt, makeSlices, makeTrace, attach};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else global.HobunjiOverwearInflation = api;
})(typeof window !== 'undefined' ? window : globalThis);
