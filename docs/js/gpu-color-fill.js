// GPU backend for ColorFill's whole-image shade fill (docs/js/color-fill.js).
//
// ColorFill stays the one semantic owner of the algorithm: for every opaque-enough source pixel that is
// selected (explicit per-pixel mask, source-hue key, or the whole sprite) and is not authored white, the
// output is the target colour scaled by (pixel luminance / reference luminance), where the reference is
// either an authored colour or the brightest selected pixel. This module runs that same fill in a
// fragment shader so a 3000x2250 coat is a few draw calls instead of a main-thread getImageData, a
// per-pixel loop in the pixel worker (plus two 27 MB transfer copies) and a putImageData.
//
//   GpuColorFill.shadeFill(image, [r,g,b], { mask, sourceKey, sourceReferenceHex, label }) -> canvas | null
//
// `image` is an HTMLImageElement or canvas; `mask` a Uint8Array of per-pixel flags the size of the image;
// `sourceKey` a ColorFill.sourceKeyMask key. The result is a normal 2D canvas, so every caller keeps
// drawing it with drawImage. null means "use the CPU path": no hardware WebGL2, a context loss, an
// unsupported size, the page-local ?gpuRecolor=0 A/B switch, or a failed start-up parity check.
//
// Arithmetic is integer, mirroring ColorFill exactly rather than approximating it in float32:
// luminance is the exact integer ColorFill.LUMA_WEIGHTS dot product, the shade is
// round(target * lumaPixel / lumaReference) in integer maths, and un-/re-premultiplying the canvas
// alpha follows getImageData/putImageData. Only the hue gate of sourceKey is float (as on the CPU).
// The first use runs a small parity check against ColorFill itself and switches the path off for the
// session if the driver disagrees.
//
// Own WebGL2 context, never the game renderer's: nothing here is a three.js material, so the GLSL/TSL
// twin rule in docs/architecture/webgpu-migration.md does not apply (the game renderer, WebGL or
// WebGPU, is untouched). Software GL (SwiftShader/llvmpipe) is refused because it is slower than the
// pixel worker; tests opt in with configure({ allowSoftware: true }).
(() => {
  'use strict';

  if (Number(window.GpuColorFill?.version) >= 1) return;
  const VERSION = 1;
  const BLOCK = 8; // Reduction fan-in per pass (8x8 = 64 fetches per fragment: Windows' HLSL compiler may unroll constant loops, and 32x32 would be 1024 copies of the selection test). 3000x2250 reaches one texel in four passes.
  const idleReleaseMs = 8000;

  const settings = {
    enabled: true,
    allowSoftware: false,
    textureBudgetBytes: (() => {
      const mobile = !!globalThis.matchMedia?.('(pointer: coarse)')?.matches;
      const memory = Number(globalThis.navigator?.deviceMemory) || 0;
      return mobile || (memory && memory < 8) ? 48 * 1024 * 1024 : 160 * 1024 * 1024;
    })(),
    maxPixels: 16 * 1024 * 1024,
  };
  try { // Page-local A/B override, never persisted: ?gpuRecolor=0 keeps the pixel-worker path.
    const flag = new URLSearchParams(globalThis.location?.search || '').get('gpuRecolor');
    if (flag && /^(0|off|false|no|cpu)$/i.test(flag)) settings.enabled = false;
  } catch (_) { /* No location (tests): defaults apply. */ }

  const stats = {
    jobs: 0, fallbacks: 0, declined: 0, failures: 0, contextLosses: 0, selfTests: 0,
    uploadedBytes: 0, sourceHits: 0, sourceMisses: 0, maskHits: 0, maskMisses: 0, evictions: 0,
    reductionPasses: 0, drawMs: 0, maxDrawMs: 0, lastLabel: null, lastError: null, lastDeclined: null, lastRefusal: null,
  };

  let state = 'idle'; // idle | ready | unavailable
  let unavailableReason = null;
  let canvasGL = null, gl = null, programs = null, maxTextureSize = 0;
  const cache = new Map(); // key -> { tex, w, h, bytes }, oldest first: sources by "src|WxH", masks by their Uint8Array.
  let cacheBytes = 0;
  let idleTimer = 0;
  let consecutiveFailures = 0;
  let selfTestPassed = false;

  const colorFill = () => window.ColorFill;

  function shaders() {
    const [wr, wg, wb] = colorFill().LUMA_WEIGHTS;
    const white = colorFill().AUTHORED_WHITE_MIN;
    const common = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uImage;   // premultiplied RGBA8, row 0 = top of the image
uniform sampler2D uMask;    // R8 per-pixel selection flags
uniform ivec2 uSize;
uniform int uSelect;        // 0 whole sprite, 1 mask, 2 source-hue key
uniform vec4 uKey;          // key hue (deg), hue tolerance (deg), min saturation, min value
out vec4 outColor;
ivec4 straight(vec4 t) {    // What getImageData hands the CPU path: un-premultiplied bytes.
  ivec4 c = ivec4(t * 255.0 + 0.5);
  if (c.a > 0 && c.a < 255) c.rgb = min((c.rgb * 255 + c.a / 2) / c.a, ivec3(255));
  return c;
}
int luma(ivec3 c) { return ${wr} * c.r + ${wg} * c.g + ${wb} * c.b; }
bool keyGate(ivec3 c) {     // ColorFill.sourceKeyMask, line for line.
  vec3 v = vec3(c) / 255.0;
  float mx = max(v.r, max(v.g, v.b));
  float mn = min(v.r, min(v.g, v.b));
  float d = mx - mn;
  float s = mx == 0.0 ? 0.0 : d / mx;
  if (mx < uKey.w || s < uKey.z) return false;
  float h = 0.0;
  if (d != 0.0) {
    if (mx == v.r) h = (v.g - v.b) / d;
    else if (mx == v.g) h = (v.b - v.r) / d + 2.0;
    else h = (v.r - v.g) / d + 4.0;
    h *= 60.0;
    if (h < 0.0) h += 360.0;
  }
  float diff = abs(h - uKey.x);
  return min(diff, 360.0 - diff) <= uKey.y;
}
bool eligible(ivec2 p, ivec4 c) {
  if (c.a == 0) return false;
  if (uSelect == 1) { if (texelFetch(uMask, p, 0).r <= 0.0) return false; }
  else if (uSelect == 2) { if (!keyGate(c.rgb)) return false; }
  return min(c.r, min(c.g, c.b)) < ${white};
}
vec4 encodeInt(int v) { return vec4(float(v & 255), float((v >> 8) & 255), float((v >> 16) & 255), 255.0) / 255.0; }
int decodeInt(vec4 t) { ivec3 q = ivec3(t.rgb * 255.0 + 0.5); return q.r | (q.g << 8) | (q.b << 16); }
`;
    const vertex = `#version 300 es
void main() { vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;
    // Pass 1 of the reference reduction: brightest selected pixel of each BLOCK x BLOCK tile (exact integer, 3 bytes).
    const reduceImage = `${common}
void main() {
  ivec2 lo = ivec2(gl_FragCoord.xy) * ${BLOCK};
  int best = 0;
  for (int y = 0; y < ${BLOCK}; y++) {
    for (int x = 0; x < ${BLOCK}; x++) {
      ivec2 p = lo + ivec2(x, y);
      if (p.x >= uSize.x || p.y >= uSize.y) continue;
      ivec4 c = straight(texelFetch(uImage, p, 0));
      if (eligible(p, c)) best = max(best, luma(c.rgb));
    }
  }
  outColor = encodeInt(best);
}`;
    const reduceTexture = `${common}
uniform sampler2D uSrc;
uniform ivec2 uSrcSize;
void main() {
  ivec2 lo = ivec2(gl_FragCoord.xy) * ${BLOCK};
  int best = 0;
  for (int y = 0; y < ${BLOCK}; y++) {
    for (int x = 0; x < ${BLOCK}; x++) {
      ivec2 p = lo + ivec2(x, y);
      if (p.x >= uSrcSize.x || p.y >= uSrcSize.y) continue;
      best = max(best, decodeInt(texelFetch(uSrc, p, 0)));
    }
  }
  outColor = encodeInt(best);
}`;
    const shade = `${common}
uniform sampler2D uRef;
uniform int uRefMode;       // 0: uRefV is the reference; 1: the reduction result in uRef
uniform int uRefV;
uniform int uFallbackV;     // reduction found no selected pixel brighter than black
uniform ivec3 uTarget;
void main() {
  ivec2 fc = ivec2(gl_FragCoord.xy);
  ivec2 p = ivec2(fc.x, uSize.y - 1 - fc.y);   // framebuffer rows run bottom-up
  vec4 t = texelFetch(uImage, p, 0);
  ivec4 c = straight(t);
  if (!eligible(p, c)) { outColor = t; return; }
  int ref = uRefV;
  if (uRefMode == 1) { int peak = decodeInt(texelFetch(uRef, ivec2(0), 0)); ref = peak > 0 ? peak : uFallbackV; }
  ref = max(ref, ${Math.round(colorFill().LUMA_UNIT / 255)});   // Math.max(1/255, ...) in shadeFillPixels
  int v = luma(c.rgb);
  ivec3 o = v >= ref ? uTarget : (uTarget * (2 * v) + ref) / (2 * ref);   // Math.round(target * v / ref), exactly
  ivec3 pm = c.a == 255 ? o : (o * c.a + 127) / 255;
  outColor = vec4(vec3(pm), float(c.a)) / 255.0;
}`;
    return { vertex, reduceImage, reduceTexture, shade };
  }

  function compile(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    return shader;
  }
  // Compile and link without reading any status yet, so the browser can build every program in parallel; finish() then checks them.
  function program(vertexSource, fragmentSource, names) {
    const p = gl.createProgram();
    const vs = compile(gl.VERTEX_SHADER, vertexSource), fs = compile(gl.FRAGMENT_SHADER, fragmentSource);
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.linkProgram(p);
    return { p, vs, fs, names, u: {} };
  }
  function finish(prog) {
    if (!gl.getProgramParameter(prog.p, gl.LINK_STATUS)) {
      const log = [gl.getShaderInfoLog(prog.vs), gl.getShaderInfoLog(prog.fs), gl.getProgramInfoLog(prog.p)].filter(Boolean).join(' | ');
      throw new Error('shader build: ' + log);
    }
    for (const name of prog.names) prog.u[name] = gl.getUniformLocation(prog.p, name);
    gl.deleteShader(prog.vs); gl.deleteShader(prog.fs);
    return prog;
  }

  function refuse(reason) {
    state = 'unavailable';
    unavailableReason = reason;
    stats.lastRefusal = reason;
    return false;
  }

  function dropContext() {
    try { clearCache(); } catch (_) { /* Context already gone. */ }
    cache.clear(); cacheBytes = 0;
    gl = null; canvasGL = null; programs = null;
  }

  function create() {
    if (typeof document === 'undefined' || !colorFill()?.LUMA_WEIGHTS) return refuse('ColorFill unavailable');
    canvasGL = document.createElement('canvas');
    canvasGL.width = canvasGL.height = 1;
    gl = canvasGL.getContext('webgl2', {
      alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false,
      preserveDrawingBuffer: false, // powerPreference left at the default on purpose: the game renderer does the same, so both contexts land on one GPU on dual-GPU machines (no cross-GPU copy of the result).
      failIfMajorPerformanceCaveat: !settings.allowSoftware,
    });
    if (!gl) { canvasGL = null; return refuse(settings.allowSoftware ? 'WebGL2 unavailable' : 'No hardware WebGL2'); }
    maxTextureSize = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), ...Array.from(gl.getParameter(gl.MAX_VIEWPORT_DIMS)));
    canvasGL.addEventListener('webglcontextlost', event => {
      event.preventDefault();
      stats.contextLosses++;
      dropContext();
      state = stats.contextLosses >= 2 ? 'unavailable' : 'idle'; // One lost context may be recreated; repeated loss means the GPU is struggling.
      if (state === 'unavailable') unavailableReason = 'repeated context loss';
    }, false);
    try {
      const src = shaders();
      const common = ['uImage', 'uMask', 'uSize', 'uSelect', 'uKey'];
      programs = {
        reduceImage: program(src.vertex, src.reduceImage, common),
        reduceTexture: program(src.vertex, src.reduceTexture, [...common, 'uSrc', 'uSrcSize']),
        shade: program(src.vertex, src.shade, [...common, 'uRef', 'uRefMode', 'uRefV', 'uFallbackV', 'uTarget']),
      };
      for (const prog of Object.values(programs)) finish(prog);
    } catch (error) {
      dropContext();
      stats.lastError = String(error?.message || error);
      return refuse('shader: ' + stats.lastError);
    }
    gl.disable(gl.DITHER); // Dithering would perturb exact byte outputs.
    gl.disable(gl.BLEND);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    state = 'ready';
    return true;
  }

  function texture() {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  function uploadImage(image) {
    const tex = texture();
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true); // Canvas and decoded images are premultiplied already: no conversion, the shader un-premultiplies like getImageData.
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
    return tex;
  }
  function uploadMask(mask, w, h) {
    const tex = texture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, mask);
    return tex;
  }
  function renderTarget(w, h) {
    const tex = texture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fbo, w, h };
  }

  function clearCache() {
    if (gl) for (const entry of cache.values()) gl.deleteTexture(entry.tex);
    cache.clear(); cacheBytes = 0;
  }
  // Oldest first; `keep` is the texture the running job already holds.
  function trim(incoming, keep) {
    for (const [key, entry] of cache) {
      if (cacheBytes + incoming <= settings.textureBudgetBytes) break;
      if (entry === keep) continue;
      gl.deleteTexture(entry.tex);
      cache.delete(key);
      cacheBytes -= entry.bytes;
      stats.evictions++;
    }
  }
  // A cached texture for `key`, or a fresh upload. Anything too large to share the budget is a one-job temporary.
  function acquire(key, bytes, upload, keep = null) {
    const hit = key !== null ? cache.get(key) : null;
    if (hit) { cache.delete(key); cache.set(key, hit); return { entry: hit, temporary: false, hit: true }; }
    const cacheable = key !== null && bytes <= settings.textureBudgetBytes / 2;
    if (cacheable) trim(bytes, keep);
    const entry = { tex: upload(), bytes };
    stats.uploadedBytes += bytes;
    if (cacheable) { cache.set(key, entry); cacheBytes += bytes; }
    return { entry, temporary: !cacheable, hit: false };
  }

  function scheduleIdleRelease() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(release, idleReleaseMs);
  }
  function release() {
    clearTimeout(idleTimer);
    if (!gl) return;
    clearCache();
    canvasGL.width = canvasGL.height = 1; // Give back the drawing buffer too.
  }

  function bind(unit, tex) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex); }
  function fullScreen(w, h) { gl.viewport(0, 0, w, h); gl.drawArrays(gl.TRIANGLES, 0, 3); }

  function referenceLuma(hex) {
    const n = parseInt(String(hex).slice(1), 16);
    const [wr, wg, wb] = colorFill().LUMA_WEIGHTS;
    return wr * ((n >> 16) & 255) + wg * ((n >> 8) & 255) + wb * (n & 255);
  }

  // An input this path does not handle (not a GPU fault): the caller just takes the pixel-worker path.
  const declined = message => Object.assign(new Error(message), { declined: true });

  // Runs one fill; throws on any GL problem so the caller can fall back to the CPU path.
  function run(image, targetRgb, options) {
    const w = image.naturalWidth || image.width, h = image.naturalHeight || image.height;
    if (!(w > 0 && h > 0)) throw declined('image has no pixels');
    if (w > maxTextureSize || h > maxTextureSize || w * h > settings.maxPixels) throw declined('image too large for the GPU path: ' + w + 'x' + h);
    const mask = options.mask || null;
    if (mask && mask.length !== w * h) throw declined('mask size differs from image');
    const sourceKey = options.sourceKey || null;
    const cfg = colorFill().shadeFillConfig();
    const temporary = [];
    const src = image.currentSrc || image.src;
    const imageKey = typeof src === 'string' && src && !src.startsWith('data:') ? src + '|' + w + 'x' + h : null;
    const acquiredImage = acquire(imageKey, w * h * 4, () => uploadImage(image));
    (acquiredImage.hit ? stats.sourceHits++ : stats.sourceMisses++);
    if (acquiredImage.temporary) temporary.push(acquiredImage.entry.tex);
    let maskEntry = null;
    if (mask && !sourceKey) {
      maskEntry = acquire(mask, w * h, () => uploadMask(mask, w, h), acquiredImage.entry);
      (maskEntry.hit ? stats.maskHits++ : stats.maskMisses++);
      if (maskEntry.temporary) temporary.push(maskEntry.entry.tex);
    }
    const select = sourceKey ? 2 : maskEntry ? 1 : 0;
    const key = sourceKey ? colorFill().sourceKeyParams(sourceKey) : null;
    const auto = !options.sourceReferenceHex;
    const targets = [];
    const bindShared = prog => {
      gl.useProgram(prog.p);
      bind(0, acquiredImage.entry.tex); gl.uniform1i(prog.u.uImage, 0);
      bind(1, maskEntry ? maskEntry.entry.tex : acquiredImage.entry.tex); gl.uniform1i(prog.u.uMask, 1); // A bound-but-unused mask keeps WebGL's feedback checks quiet.
      gl.uniform2i(prog.u.uSize, w, h);
      gl.uniform1i(prog.u.uSelect, select);
      gl.uniform4f(prog.u.uKey, key ? key.keyHue : 0, key ? key.tolerance : 0, key ? key.minSaturation : 0, key ? key.minValue : 0);
    };
    let refTexture = null;
    try {
      if (auto) { // The brightest selected pixel, reduced on the GPU: BLOCK x BLOCK tiles until one texel is left.
        let tw = Math.ceil(w / BLOCK), th = Math.ceil(h / BLOCK);
        let target = renderTarget(tw, th); targets.push(target);
        bindShared(programs.reduceImage);
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
        fullScreen(tw, th); stats.reductionPasses++;
        while (target.w > 1 || target.h > 1) {
          const nw = Math.ceil(target.w / BLOCK), nh = Math.ceil(target.h / BLOCK);
          const next = renderTarget(nw, nh); targets.push(next);
          bindShared(programs.reduceTexture);
          bind(2, target.tex); gl.uniform1i(programs.reduceTexture.u.uSrc, 2);
          gl.uniform2i(programs.reduceTexture.u.uSrcSize, target.w, target.h);
          gl.bindFramebuffer(gl.FRAMEBUFFER, next.fbo);
          fullScreen(nw, nh); stats.reductionPasses++;
          target = next;
        }
        refTexture = target.tex;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (canvasGL.width !== w || canvasGL.height !== h) { canvasGL.width = w; canvasGL.height = h; }
      if (gl.drawingBufferWidth !== w || gl.drawingBufferHeight !== h) throw declined('drawing buffer ' + gl.drawingBufferWidth + 'x' + gl.drawingBufferHeight + ' is smaller than the ' + w + 'x' + h + ' image'); // A size limit of this browser/GPU, not a fault: this image takes the pixel worker without counting toward the failure breaker.
      const shade = programs.shade;
      bindShared(shade);
      if (refTexture) { bind(2, refTexture); gl.uniform1i(shade.u.uRef, 2); }
      gl.uniform1i(shade.u.uRefMode, auto ? 1 : 0);
      const minLuma = Math.round(colorFill().LUMA_UNIT / 255);
      gl.uniform1i(shade.u.uRefV, auto ? 0 : Math.max(minLuma, referenceLuma(options.sourceReferenceHex)));
      const fallback = Math.max(1 / 255, Number(cfg.neutralLuminance) || 0.55); // createShadeReference's answer when nothing selected is brighter than black.
      gl.uniform1i(shade.u.uFallbackV, Math.max(minLuma, Math.round(fallback * colorFill().LUMA_UNIT)));
      gl.uniform3i(shade.u.uTarget, targetRgb[0] | 0, targetRgb[1] | 0, targetRgb[2] | 0);
      fullScreen(w, h);
      const out = document.createElement('canvas');
      out.width = w; out.height = h;
      out.getContext('2d').drawImage(canvasGL, 0, 0); // Same task as the draw: the drawing buffer is only guaranteed until the frame is presented.
      const error = gl.getError();
      if (error !== gl.NO_ERROR) throw new Error('GL error 0x' + error.toString(16));
      return out;
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      for (const t of targets) { gl.deleteFramebuffer(t.fbo); gl.deleteTexture(t.tex); }
      for (const tex of temporary) gl.deleteTexture(tex);
    }
  }

  function shadeFill(image, targetRgb, options = {}) {
    if (!ensure()) { stats.fallbacks++; return null; }
    const started = performance.now();
    try {
      const out = run(image, targetRgb, options);
      consecutiveFailures = 0;
      stats.jobs++;
      stats.lastLabel = options.label || null;
      const ms = performance.now() - started;
      stats.drawMs += ms; stats.maxDrawMs = Math.max(stats.maxDrawMs, ms);
      scheduleIdleRelease();
      return out;
    } catch (error) {
      stats.fallbacks++;
      if (error?.declined) { stats.declined++; stats.lastDeclined = String(error.message); return null; }
      stats.failures++;
      stats.lastError = String(error?.message || error);
      if (++consecutiveFailures >= 3) refuse('repeated failures: ' + stats.lastError);
      try { window.__farmLog?.('[gpu-color-fill] ' + stats.lastError + ' — using the pixel worker', 'warn'); } catch (_) { /* Logging is optional. */ }
      return null;
    }
  }

  // ---- start-up parity check ----------------------------------------------------------------------
  function checkerImage() {
    const w = 40, h = 24, canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const image = ctx.createImageData(w, h);
    const palette = [[153, 191, 153], [107, 134, 107], [40, 60, 38], [200, 90, 60], [18, 18, 18], [250, 250, 248], [230, 120, 20], [90, 90, 200], [120, 160, 118], [0, 0, 0]];
    for (let i = 0; i < w * h; i++) {
      const c = palette[(i * 7 + (i >> 3)) % palette.length];
      const alpha = i % 11 === 0 ? 0 : i % 5 === 0 ? 60 + (i % 7) * 20 : 255;
      image.data.set([c[0], c[1], c[2], alpha], i * 4);
    }
    ctx.putImageData(image, 0, 0);
    return canvas;
  }
  function cpuFill(source, targetRgb, mask, sourceKey, referenceHex) {
    const canvas = document.createElement('canvas');
    canvas.width = source.width; canvas.height = source.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(source, 0, 0);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const flags = sourceKey ? colorFill().sourceKeyMask(data.data, sourceKey) : mask;
    let shadeReference = null;
    if (referenceHex) {
      const n = parseInt(referenceHex.slice(1), 16);
      const value = Math.max(1 / 255, colorFill().relativeLuminance((n >> 16) & 255, (n >> 8) & 255, n & 255));
      shadeReference = { baseValue: value, peakLuminance: value, count: 0, config: colorFill().shadeFillConfig() };
    }
    colorFill().shadeFillPixels(data.data, targetRgb, { applyMask: flags, sampleMask: flags, shadeReference });
    ctx.putImageData(data, 0, 0);
    return ctx.getImageData(0, 0, canvas.width, canvas.height);
  }
  function selfTest() {
    stats.selfTests++;
    const source = checkerImage();
    const mask = new Uint8Array(source.width * source.height).map((_, i) => (i % 3 ? 1 : 0));
    const key = { hex: '#99BF99', hueTolerance: 15, minSaturationRatio: 0.6, minValue: 0.12 };
    const cases = [
      ['whole', null, null, null], ['mask', mask, null, null], ['key', null, key, null],
      ['key+reference', null, key, '#99BF99'], ['mask+reference', mask, null, '#6B866B'],
    ];
    for (const [label, m, k, ref] of cases) {
      const gpu = run(source, [180, 40, 90], { mask: m, sourceKey: k, sourceReferenceHex: ref });
      const got = gpu.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, gpu.width, gpu.height).data;
      const want = cpuFill(source, [180, 40, 90], m, k, ref).data;
      for (let i = 0; i < want.length; i += 4) {
        const a = want[i + 3];
        if (got[i + 3] !== a) throw new Error(`parity check "${label}" alpha differs at pixel ${i >> 2}`);
        for (let c = 0; c < 3; c++) {
          // Opaque and fully transparent pixels must be byte-identical. A translucent pixel only has to agree in
          // the premultiplied values the canvas actually stores: getImageData's un-premultiply rounding is the browser's.
          const gotValue = a === 255 || a === 0 ? got[i + c] : Math.round(got[i + c] * a / 255);
          const wantValue = a === 255 || a === 0 ? want[i + c] : Math.round(want[i + c] * a / 255);
          if (Math.abs(gotValue - wantValue) > (a === 255 || a === 0 ? 0 : 1)) throw new Error(`parity check "${label}" differs at byte ${i + c}: gpu ${got[i + c]} cpu ${want[i + c]}`);
        }
      }
    }
    clearCache(); // The check's tiny mask would otherwise sit in the shared budget.
  }
  function ensure() {
    if (state === 'ready' && gl && selfTestPassed) return true;
    if (state === 'unavailable') return false;
    if (!settings.enabled) return refuse('disabled (?gpuRecolor=0 or configure)');
    if (state !== 'ready' && !create()) return false;
    if (!selfTestPassed) {
      try { selfTest(); selfTestPassed = true; }
      catch (error) {
        stats.lastError = String(error?.message || error);
        try { window.__farmLog?.('[gpu-color-fill] start-up parity check failed — pixel worker stays in use: ' + stats.lastError, 'warn'); } catch (_) { /* Logging is optional. */ }
        dropContext();
        return refuse('parity check: ' + stats.lastError);
      }
    }
    return state === 'ready';
  }

  function configure(next = {}) {
    if (typeof next.enabled === 'boolean') settings.enabled = next.enabled;
    if (typeof next.allowSoftware === 'boolean') settings.allowSoftware = next.allowSoftware;
    if (Number.isFinite(next.textureBudgetBytes)) settings.textureBudgetBytes = Math.max(0, next.textureBudgetBytes);
    if (Number.isFinite(next.maxPixels)) settings.maxPixels = Math.max(1, next.maxPixels);
    if (next.reset) { dropContext(); state = 'idle'; unavailableReason = null; selfTestPassed = false; consecutiveFailures = 0; }
    return { ...settings };
  }
  function status() {
    return { version: VERSION, state, unavailableReason, selfTestPassed, enabled: settings.enabled, cachedTextures: cache.size, cachedBytes: cacheBytes, budgetBytes: settings.textureBudgetBytes, ...stats };
  }

  window.GpuColorFill = Object.freeze({
    version: VERSION,
    isAvailable: () => ensure(),
    shadeFill,
    configure,
    release,
    status,
  });
})();
