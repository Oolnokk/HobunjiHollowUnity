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
  // Lab "uniform" source defaults (Whole-body settings): amount = front*scale of portrait height.
  const DEFAULTS = Object.freeze({
    enabled: false, front: 0.1, rear: 0.1, scale: 3, seam: 0.2, seamLevel: 1, falloff: 40, falloffScale: 3, quilt: true,
    cardScale: 4, // Animal cards: their outlined cells are small next to the image-height falloff, so the same settings rise about 4x less than on a humanoid portrait (measured, docs/architecture/portrait-inflation.md).
  });
  const params = { ...DEFAULTS };
  const stats = { portraits: 0, materials: 0, builds: 0, untraced: 0, garments: 0, cards: 0, samples: 0, lastBuildMs: 0, lastBuildPixels: 0, totalBuildMs: 0 };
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
    const trace = { width: canvas.width, height: canvas.height, keys: [], kinds: [], owner: new Int32Array(canvas.width * canvas.height), ready: false };
    traces.set(canvas, { sig, trace, rev: 0, pending: true });
    return trace;
  }
  function noteTrace(canvas, trace) {
    const entry = traces.get(canvas);
    if (entry && entry.trace === trace) { entry.pending = false; entry.rev = ++traceRev; return; }
    traces.set(canvas, { sig: null, trace, rev: ++traceRev, pending: false }); // Supplied by a caller (the lab).
  }
  // Per-sprite settings from item data / the lab: match is a layer URL, its file name, or a file-name fragment.
  // spec: {mode:'inflate'|'flat', scale, seam, falloff, add} (multipliers on the shared settings, add = fraction of portrait height).
  const overrides = new Map();
  function setSpriteInflation(match, spec) {
    if (!match) return;
    if (spec == null) overrides.delete(String(match)); else overrides.set(String(match), { mode: spec.mode === 'flat' ? 'flat' : 'inflate', scale: finite(spec.scale, 1), seam: finite(spec.seam, 1), falloff: finite(spec.falloff, 1), add: clamp(finite(spec.add, 0), 0, 0.35) });
    overrideRev++;
  }
  // Cosmetic item JSON (config/cosmetics/**): parts.<part>.layers.<layer>.inflation = {mode, scale, seam, falloff, add}
  // is registered under that layer's image file name. Called by portrait-utils.js for every cosmetic file it loads.
  function registerCosmeticJson(json) {
    let count = 0;
    for (const part of Object.values(json?.parts || {})) {
      for (const layer of Object.values(part?.layers || {})) {
        const url = layer?.image?.url, spec = layer?.inflation;
        if (!url || !spec || typeof spec !== 'object') continue;
        setSpriteInflation(String(url).split('?')[0].split('/').pop().replace(/\.png$/i, ''), spec);
        count++;
      }
    }
    return count;
  }
  const baseName = key => decodeURIComponent(String(key).split('?')[0].split('/').pop()).replace(/\.png$/i, '');
  function overrideFor(key) {
    return overrides.get(key) || overrides.get(baseName(key)) || null;
  }
  // Eyes, blinks, mouths and expression marks add/move black pixels; they project onto the surface and never seed seams.
  const EXPRESSION = /(^|[^a-z])(eye|eyes|blink|mouth|yap|brow|brows|lash|lashes|pupil|expression|emote)([^a-z]|$)/i;
  const isExpression = key => EXPRESSION.test(baseName(key));

  // Effective (amp multiplier, seam level, falloff multiplier, add) for one sprite. Body sprites (kind 'flat' in the trace:
  // skin, face, hair, appearance cosmetics) inflate AS ONE with the shared uniform settings; clothing-like sprites
  // ('inflate') use their own mode and multipliers.
  function effective(key, kind) {
    const ov = key ? overrideFor(key) : null, add = ov ? ov.add : 0;
    if (kind !== 'inflate') return { scale: params.scale, seam: params.seamLevel, falloff: params.falloffScale, add };
    if (ov && ov.mode === 'flat') return { scale: 0, seam: 1, falloff: 1, add };
    return { scale: ov ? ov.scale : 1, seam: ov ? ov.seam : 1, falloff: ov ? ov.falloff : 1, add };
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
  function toTextureData(THREE, fields) {
    const { sil, ink, stride, rows } = fields, half = THREE.DataUtils.toHalfFloat, out = new Uint16Array(stride * rows * 4), one = half(1);
    for (let i = 0; i < stride * rows; i++) {
      out[i * 4] = half(Math.min(sil[i], 60000));
      out[i * 4 + 1] = half(Math.min(ink[i], 60000));
      out[i * 4 + 3] = one;
    }
    return out;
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
  // Nearest-neighbour owner id per padded texel (guard band copies the edge).
  function idTextureData(owner, ow, oh, flip, w, h) {
    const stride = w + 2, rows = h + 2, out = new Uint8Array(stride * rows * 4);
    for (let y = 0; y < rows; y++) for (let x = 0; x < stride; x++) {
      const px = Math.min(w - 1, Math.max(0, x - 1)), py = Math.min(h - 1, Math.max(0, y - 1));
      let sx = Math.min(ow - 1, Math.floor((px + 0.5) * ow / w)); if (flip) sx = ow - 1 - sx;
      const sy = Math.min(oh - 1, Math.floor((py + 0.5) * oh / h));
      out[(y * stride + x) * 4] = Math.min(255, owner[sy * ow + sx]);
    }
    return out;
  }

  // Rebuilds a material's height + owner textures when its appearance changed (new trace, new size), NOT on every
  // texture upload: blinks, mouth shapes and breathing re-upload the map several times a second.
  function refresh(THREE, material, state) {
    const map = material.map;
    if (!map?.image) return state.texture;
    const found = traceOfMap(map.image), image = map.image;
    const traceKey = found ? found.entry.rev : -1, sizeKey = image.width + 'x' + image.height;
    if (state.texture && state.traceKey === traceKey && state.sizeKey === sizeKey && state.mapImage === image) return state.texture;
    const px = readPixels(image);
    if (!px) return state.texture;
    const t0 = performance.now(), w = px.width, h = px.height;
    let veto = image.hobunjiSilhouetteOnly ? true : null, owner = null, tr = null;
    if (found) {
      tr = found.entry.trace;
      const ow = tr.width, oh = tr.height, flip = found.flip, keys = tr.keys;
      const expr = keys.map(isExpression);
      if (expr.some(Boolean)) veto = i => {
        const x = i % w, y = (i - x) / w;
        let sx = Math.min(ow - 1, Math.floor((x + 0.5) * ow / w)); if (flip) sx = ow - 1 - sx;
        const id = tr.owner[Math.min(oh - 1, Math.floor((y + 0.5) * oh / h)) * ow + sx];
        return id > 0 && expr[id - 1];
      };
      owner = idTextureData(tr.owner, ow, oh, flip, w, h);
    }
    const fields = buildFields(px.data, w, h, veto);
    const data = toTextureData(THREE, fields);
    state.texture?.dispose(); state.ids?.dispose();
    const texture = new THREE.DataTexture(data, fields.stride, fields.rows, THREE.RGBAFormat, THREE.HalfFloatType);
    texture.minFilter = texture.magFilter = THREE.LinearFilter;
    texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.generateMipmaps = false;
    texture.needsUpdate = true;
    const ids = new THREE.DataTexture(owner || new Uint8Array(fields.stride * fields.rows * 4), fields.stride, fields.rows, THREE.RGBAFormat, THREE.UnsignedByteType);
    ids.minFilter = ids.magFilter = THREE.NearestFilter;
    ids.generateMipmaps = false;
    ids.needsUpdate = true;
    if (state.sample) { state.fields = fields; state.idArr = owner; state.grid = null; } // CPU twin for hand/pet/seated samplers.
    Object.assign(state, { texture, ids, traceKey, sizeKey, mapImage: image, imgW: w, imgH: h, keys: tr ? tr.keys.slice() : [], kinds: tr ? tr.kinds.slice() : [], tableKey: '' });
    stats.builds++;
    if (!found) stats.untraced++;
    stats.lastBuildMs = performance.now() - t0;
    stats.lastBuildPixels = w * h;
    stats.totalBuildMs += stats.lastBuildMs;
    return texture;
  }
  // 256 rows of (amount, seam level, falloff px, 0) for a face under the current settings; shared by the GPU table and the CPU twin.
  function rowsFor(state) {
    const rows = new Float32Array(256 * 4), base = state.side ? params.rear : params.front;
    for (let id = 0; id < 256; id++) {
      const traced = id > 0 && id <= state.keys.length, k = traced ? state.keys[id - 1] : (state.defaultKey || null), e = effective(k, traced ? state.kinds[id - 1] : (state.defaultKind || 'flat')); // Untraced pixels (pants, animal cards) use the owner's default.
      rows[id * 4] = state.height * (base * e.scale * (state.card ? params.cardScale : 1) + e.add); // `add` is authored per sprite and is never multiplied.
      rows[id * 4 + 1] = params.quilt ? clamp(params.seam * e.seam, 0, 1) : 1;
      rows[id * 4 + 2] = Math.max(1, params.falloff * e.falloff * state.imgH / 200);
    }
    return rows;
  }
  // --- CPU twin for samplers (hand shoulders, shoulder pets, seated geometry, wing mask) -----------------
  // A 32x32 copy of the surface depth per face, built lazily from the fields the bake already holds: no GPU readback.
  const GRID = 32;
  function surfaceGrid(state) {
    const key = [paramsRev, overrideRev, state.traceKey].join('|');
    if (state.grid && state.gridKey === key) return state.grid;
    const f = state.fields; if (!f) return null;
    const rows = rowsFor(state), grid = state.grid && state.grid.length === GRID * GRID ? state.grid : new Float32Array(GRID * GRID), { sil, ink, stride, width, height } = f;
    const at = (arr, x, y) => { // Bilinear in padded-grid index space: identical to the vertex shader's hardware filter.
      const gx = clamp(x, 0, width + 1), gy = clamp(y, 0, height + 1), x0 = Math.floor(gx), y0 = Math.floor(gy), x1 = Math.min(width + 1, x0 + 1), y1 = Math.min(height + 1, y0 + 1), a = gx - x0, b = gy - y0;
      return (arr[y0 * stride + x0] * (1 - a) + arr[y0 * stride + x1] * a) * (1 - b) + (arr[y1 * stride + x0] * (1 - a) + arr[y1 * stride + x1] * a) * b;
    };
    for (let j = 0; j < GRID; j++) for (let i = 0; i < GRID; i++) {
      const x = (i + 0.5) / GRID * width + 0.5, y = (j + 0.5) / GRID * height + 0.5; // y from the top of the picture.
      const id = state.idArr ? state.idArr[(Math.round(clamp(y, 0, height + 1)) * stride + Math.round(clamp(x, 0, width + 1))) * 4] : 0, r = id * 4;
      grid[j * GRID + i] = depthFor(at(sil, x, y), at(ink, x, y), [rows[r], rows[r + 1], rows[r + 2]]);
    }
    state.grid = grid; state.gridKey = key;
    return grid;
  }
  function gridDepth(grid, u, v) { // u, v in texture coordinates (v up), bilinear between cell centres.
    const gx = clamp(u * GRID - 0.5, 0, GRID - 1), gy = clamp((1 - v) * GRID - 0.5, 0, GRID - 1), x0 = Math.floor(gx), y0 = Math.floor(gy), x1 = Math.min(GRID - 1, x0 + 1), y1 = Math.min(GRID - 1, y0 + 1), a = gx - x0, b = gy - y0;
    return (grid[y0 * GRID + x0] * (1 - a) + grid[y0 * GRID + x1] * a) * (1 - b) + (grid[y1 * GRID + x0] * (1 - a) + grid[y1 * GRID + x1] * a) * b;
  }
  // Depth offset (bind-space z, signed for the camera-facing side) at a bind-space point (x, y) of a portrait mesh.
  // Same contract as HobunjiPortraitTorsoWrap.offsetZ; 0 until the face has been drawn once or while off.
  function visibleMaterial(mesh) {
    const mats = [].concat(mesh?.material || []), wrap = global.HobunjiPortraitTorsoWrap;
    return mats.length > 1 && wrap?.bendSign && wrap.bendSign(mesh) < 0 ? mats[1] : mats[0];
  }
  function offsetZ(mesh, x, y) {
    if (!params.enabled || !mesh) return 0;
    const material = visibleMaterial(mesh), st = material && stateByMaterial.get(material);
    if (!st || !st.sample || !st.fields || !(st.width > 0)) return 0;
    let u = x / st.width + 0.5, v = y / st.height + 0.5;
    const map = material.map;
    if (map) { // Same uv transform the shader sees as vMapUv (portrait flip, rear mirror).
      if (map.matrixAutoUpdate) map.updateMatrix();
      const e = map.matrix.elements, nu = e[0] * u + e[3] * v + e[6]; v = e[1] * u + e[4] * v + e[7]; u = nu;
    }
    const grid = surfaceGrid(st);
    return grid ? (st.sign ?? (st.side ? -1 : 1)) * gridDepth(grid, u, v) : 0;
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
    return st && st.fields ? 1 + paramsRev * 1e-3 + overrideRev * 1e-5 + (st.traceKey + 2) * 1e-7 + (material === [].concat(mesh.material)[0] ? 0 : 0.5) : 0;
  }

  // One row per sprite id (256 wide): x = depth amount, y = seam level, z = falloff px. Rebuilt only when settings change.
  function tableFor(THREE, state) {
    const key = [paramsRev, overrideRev, state.traceKey, state.imgH].join('|');
    if (state.table && state.tableKey === key) return state.table;
    const data = new Uint16Array(256 * 4), half = THREE.DataUtils.toHalfFloat, rows = rowsFor(state);
    for (let i = 0; i < 256 * 4; i++) data[i] = i % 4 === 3 ? half(1) : half(rows[i]);
    if (!state.table) {
      state.table = new THREE.DataTexture(data, 256, 1, THREE.RGBAFormat, THREE.HalfFloatType);
      state.table.minFilter = state.table.magFilter = THREE.NearestFilter;
      state.table.generateMipmaps = false;
    } else state.table.image.data.set(data);
    state.table.needsUpdate = true;
    state.tableKey = key;
    return state.table;
  }

  // --- Shared formula ----------------------------------------------------------------------------
  // Per drawn material: S = (imgW, imgH, enabled, 0), side sign. Per-sprite amount / seam level / falloff come from the table.
  function values(state, S) {
    const on = params.enabled && state && state.texture && !!state.imgW;
    S.set(state?.imgW || 1, state?.imgH || 1, on ? 1 : 0, state ? (state.sign ?? (state.side ? -1 : 1)) : 1);
    return on;
  }
  // CPU twin (tests, samplers): depth in bind-space units from distances (px) and one table row (amount, seam, falloff px).
  function depthFor(sil, ink, row) {
    const [amount, seam, fall] = row;
    const t = x => { const k = clamp(x / fall, 0, 1); return k * k * (3 - 2 * k); };
    return amount * t(Math.max(0, sil - 1)) * (seam + (1 - seam) * t(Math.max(0, ink - 1)));
  }

  const GLSL = [
    'uniform sampler2D hobunjiInflateTex;',
    'uniform sampler2D hobunjiInflateIds;',
    'uniform sampler2D hobunjiInflateTable;',
    'uniform vec4 hobunjiInflateS;',
    'float hobunjiInflateZ( vec2 uvIn ) {',
    '\tif ( hobunjiInflateS.z < 0.5 ) return 0.0;',
    '\tvec2 q = vec2( ( uvIn.x * hobunjiInflateS.x + 1.0 ) / ( hobunjiInflateS.x + 2.0 ), ( ( 1.0 - uvIn.y ) * hobunjiInflateS.y + 1.0 ) / ( hobunjiInflateS.y + 2.0 ) );',
    '\tvec2 d = max( texture2D( hobunjiInflateTex, q ).rg - 1.0, 0.0 );',
    '\tfloat id = floor( texture2D( hobunjiInflateIds, q ).r * 255.0 + 0.5 );',
    '\tvec4 row = texture2D( hobunjiInflateTable, vec2( ( id + 0.5 ) / 256.0, 0.5 ) );', // x amount, y seam level, z falloff px.
    '\tvec2 t = clamp( d / row.z, 0.0, 1.0 );',
    '\tvec2 w = t * t * ( 3.0 - 2.0 * t );',
    '\treturn hobunjiInflateS.w * row.x * w.x * ( row.y + ( 1.0 - row.y ) * w.y );',
    '}',
  ].join('\n');

  function injectVertex(source, early) {
    // Raw source still has unresolved #include chunks, so the map's transformed uv (r187 `vMapUv`) is chosen by the preprocessor.
    const apply = '#ifdef USE_MAP\n\ttransformed.z += hobunjiInflateZ( vMapUv ); // Portrait inflation (js/portrait-inflation.js), bind space.\n#endif\n';
    // `early`: a garment that skins itself in begin_vertex (pants) takes the depth in rest space, before its own skin.
    for (const anchor of early ? ['#include <begin_vertex>'] : ['#include <skinning_vertex>', '#include <project_vertex>']) {
      if (early && source.includes(anchor)) return GLSL + '\n' + source.replace(anchor, anchor + '\n' + apply);
      if (source.includes(anchor)) return GLSL + '\n' + source.replace(anchor, apply + anchor);
    }
    return null;
  }

  function patchMaterial(THREE, material, state) {
    if (!material || patched.has(material)) return material;
    patched.add(material);
    stats.materials++;
    const S = new THREE.Vector4();
    const blank = new THREE.DataTexture(new Uint16Array(4), 1, 1, THREE.RGBAFormat, THREE.HalfFloatType);
    blank.needsUpdate = true;
    const blankIds = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
    blankIds.needsUpdate = true;
    const previous = material.onBeforeCompile;
    material.onBeforeCompile = function inflationCompile(shader, renderer) {
      previous?.call(this, shader, renderer);
      const owner = this, next = injectVertex(shader.vertexShader, state.early);
      if (!next) return;
      shader.vertexShader = next;
      const live = () => { const s = stateByMaterial.get(owner); return s && params.enabled ? (refresh(THREE, owner, s), s) : null; };
      shader.uniforms.hobunjiInflateTex = { get value() { const s = live(); return s?.texture || blank; } };
      shader.uniforms.hobunjiInflateIds = { get value() { const s = live(); return s?.ids || blankIds; } };
      shader.uniforms.hobunjiInflateTable = { get value() { const s = live(); return s?.texture ? tableFor(THREE, s) : blank; } };
      shader.uniforms.hobunjiInflateS = { get value() { values(live(), S); return S; } };
    };
    const previousKey = material.customProgramCacheKey;
    material.customProgramCacheKey = function inflationKey() { return 'hobunji-inflation2|' + (previousKey ? previousKey.call(this) : ''); };
    const baseClone = material.clone; // Clones (fades, depth occluders) keep the patch and the shared state.
    if (typeof baseClone === 'function') material.clone = function inflationClone() {
      const copy = patchMaterial(THREE, baseClone.call(this), state), s = stateByMaterial.get(this);
      if (s) stateByMaterial.set(copy, { ...s, texture: null, ids: null, table: null, tableKey: '', traceKey: -2, keys: [], kinds: [] });
      return copy;
    };
    // WebGPURenderer: same term in positionLocal ahead of the node material's skinning step.
    const ports = global.HobunjiNodePorts;
    ports?.extend(material, 'setupPosition', 'portrait-inflation2', function inflationNode(builder, base) {
      const { positionLocal, vec3, vec2, float, smoothstep, max, floor } = THREE.TSL;
      const probe = new THREE.Vector4();
      const S = ports.fromDrawn(new THREE.Vector4(), ({ material: m }) => { const s = stateByMaterial.get(m); if (s && params.enabled) refresh(THREE, m, s); values(s, probe); return probe.clone(); });
      const tex = ports.textureFromDrawn(({ material: m }) => { const s = stateByMaterial.get(m); return s && params.enabled ? refresh(THREE, m, s) : null; });
      const ids = ports.textureFromDrawn(({ material: m }) => { const s = stateByMaterial.get(m); return s && params.enabled && s.texture ? s.ids : null; });
      const table = ports.textureFromDrawn(({ material: m }) => { const s = stateByMaterial.get(m); return s && params.enabled && s.texture ? tableFor(THREE, s) : null; });
      const uvNode = ports.drawnMapUv();
      const q = vec2(uvNode.x.mul(S.x).add(1).div(S.x.add(2)), float(1).sub(uvNode.y).mul(S.y).add(1).div(S.y.add(2)));
      const d = max(tex.sample(q).level(0).rg.sub(1), 0);
      const id = floor(ids.sample(q).level(0).r.mul(255).add(0.5));
      const row = table.sample(vec2(id.add(0.5).div(256), 0.5)).level(0);
      const w = vec2(smoothstep(0, row.z, d.x), smoothstep(0, row.z, d.y));
      const z = S.w.mul(row.x).mul(w.x).mul(row.y.add(float(1).sub(row.y).mul(w.y))).mul(S.z);
      positionLocal.addAssign(vec3(0, 0, z));
      return base();
    });
    material.needsUpdate = true;
    return material;
  }

  // Called by png-plane-avatar.js for every skinned humanoid portrait it builds.
  // dims: {height} in the mesh's local units; materials[0] is the front face, materials[1] (if any) the rear.
  // One material (pants garment, animal card): opts {height, side, sign, early, defaultKind, defaultKey}.
  function attachMaterial(THREE, material, opts = {}) {
    if (!THREE?.DataTexture || !THREE.DataUtils || !material || !(Number(opts.height) > 0)) return false;
    const state = { side: opts.side ? 1 : 0, sign: opts.sign, early: !!opts.early, card: !!opts.card, defaultKind: opts.defaultKind || 'flat', defaultKey: opts.defaultKey || null,
      height: Number(opts.height), texture: null, traceKey: -2, imgW: 0, imgH: 0, keys: [], kinds: [] };
    stateByMaterial.set(material, state);
    patchMaterial(THREE, material, state);
    if (state.early) stats.garments++; else stats.cards++;
    return true;
  }
  function attach(THREE, mesh, dims = {}) {
    if (!THREE?.DataTexture || !THREE.DataUtils || !mesh) return false;
    const height = Number(dims.height);
    if (!(height > 0)) return false;
    const mats = [].concat(mesh.material || []);
    mats.forEach((material, i) => {
      const state = { side: i === 1 ? 1 : 0, height, width: Number(dims.width) || 0, sample: true, texture: null, traceKey: -2, imgW: 0, imgH: 0, keys: [], kinds: [], defaultKind: 'flat' };
      stateByMaterial.set(material, state);
      patchMaterial(THREE, material, state);
    });
    stats.portraits++;
    return true;
  }
  function setParams(next = {}) {
    if ('enabled' in next) params.enabled = next.enabled === true;
    for (const [key, lo, hi] of [['front', 0, 0.35], ['rear', 0, 0.35], ['scale', 0, 3], ['seam', 0, 1], ['seamLevel', 0, 2], ['falloff', 2, 80], ['falloffScale', 0.25, 3], ['cardScale', 0, 12]]) {
      if (Number.isFinite(Number(next[key]))) params[key] = clamp(Number(next[key]), lo, hi);
    }
    if ('quilt' in next) params.quilt = next.quilt !== false;
    paramsRev++;
    return { ...params };
  }
  // ?portraitInflation=1 (or localStorage hobunjiPortraitInflation=1) turns it on while the feature is a spike.
  try {
    const q = new URLSearchParams(global.location?.search || '').get('portraitInflation');
    const stored = global.localStorage?.getItem('hobunjiPortraitInflation');
    if (q === '1' || (q === null && stored === '1')) params.enabled = true;
  } catch (e) { /* storage blocked */ }

  global.HobunjiPortraitInflation = Object.freeze({
    DEFAULTS, GLSL, attach, setParams, getParams: () => ({ ...params }), buildFields, depthFor, values,
    offsetZ, addWorldOffset, stateKey, surfaceGridOf: material => { const st = stateByMaterial.get(material); return st ? surfaceGrid(st) : null; }, rowsFor, attachMaterial, planeSegments: () => (params.enabled ? 14 : 1), traceFor, noteTrace, setSpriteInflation, registerCosmeticJson, effective, isExpression, tableFor,
    stateOf: material => stateByMaterial.get(material) || null,
    debug: () => ({ ...params, ...stats, overrides: overrides.size }),
  });
})(typeof window === 'undefined' ? globalThis : window);
