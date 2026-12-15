// Canonical source-art color-fill math shared by clothing/weaving, creatures,
 // tool metal/verdigris, and authored item sprites. Keep pixel-color algorithms
 // here so renderers choose masks/semantics without maintaining private tint math.
(() => {
  'use strict';

  if (Number(window.ColorFill?.version) >= 11) return;

  const VERSION = 11;
  let lastShadeFill = null; // Mobile/debug diagnostics: most recent relative-shading fill.
  const lastShadeFillByLabel = new Map(); // Used by Pixel Probe to retain named renderer passes even when later generic fills overwrite "last".
  let shadeFillSequence = 0; // Monotonic render-pass id used to distinguish a current named fill from an older one in copied diagnostics.
  let lastHsvValueFill = null; // Mobile/debug diagnostics: most recent HSV value-preserving fill.

  const clamp01 = value => Math.max(0, Math.min(1, Number(value) || 0));
  const clampByte = value => Math.max(0, Math.min(255, Math.round(value)));

  // The same luminance as relativeLuminance(), scaled to an exact integer: luma10k(r,g,b) / LUMA_UNIT === relativeLuminance(r,g,b).
  // js/gpu-color-fill.js runs the fill in integer arithmetic from these so the GPU result is not at the mercy of float32 rounding.
  const LUMA_WEIGHTS = Object.freeze([2126, 7152, 722]);
  const LUMA_UNIT = 255 * 10000;
  const AUTHORED_WHITE_MIN = 245; // isAuthoredWhite(): every channel at or above this.

  function relativeLuminance(r, g, b) {
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  }

  function rgbToHsv(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const delta = max - min;
    let h = 0;
    if (delta !== 0) {
      if (max === r) h = ((g - b) / delta) % 6;
      else if (max === g) h = (b - r) / delta + 2;
      else h = (r - g) / delta + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    return { h, s: max === 0 ? 0 : delta / max, v: max };
  }

  function hsvToRgb(h, s, v) {
    h = ((Number(h) % 360) + 360) % 360;
    s = clamp01(s);
    v = clamp01(v);
    const c = v * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = v - c;
    let rp = 0, gp = 0, bp = 0;
    if (h < 60) [rp, gp, bp] = [c, x, 0];
    else if (h < 120) [rp, gp, bp] = [x, c, 0];
    else if (h < 180) [rp, gp, bp] = [0, c, x];
    else if (h < 240) [rp, gp, bp] = [0, x, c];
    else if (h < 300) [rp, gp, bp] = [x, 0, c];
    else [rp, gp, bp] = [c, 0, x];
    return [clampByte((rp + m) * 255), clampByte((gp + m) * 255), clampByte((bp + m) * 255)];
  }

  function hueDistance(a, b) {
    const difference = Math.abs(Number(a) - Number(b)) % 360;
    return Math.min(difference, 360 - difference);
  }

  function shadeFillConfig() {
    const cfg = window.SCRATCHBONES_CONFIG?.game?.portrait?.tinting || {};
    return {
      shadowFloor: Number.isFinite(Number(cfg.shadowFloor)) ? Number(cfg.shadowFloor) : 0.18,
      highlightBoost: Number.isFinite(Number(cfg.highlightBoost)) ? Number(cfg.highlightBoost) : 1.18,
      neutralLuminance: Number.isFinite(Number(cfg.neutralLuminance)) ? Number(cfg.neutralLuminance) : 0.55,
      gamma: Number.isFinite(Number(cfg.gamma)) && Number(cfg.gamma) > 0 ? Number(cfg.gamma) : 1,
      preserveNearBlackOutlines: cfg.preserveNearBlackOutlines !== false,
      outlineThreshold: Number.isFinite(Number(cfg.outlineThreshold)) ? Number(cfg.outlineThreshold) : 0.08,
    };
  }

  function normalizeShadeOptions(predicateOrOptions) {
    if (typeof predicateOrOptions === 'function') {
      return { applyPredicate: predicateOrOptions, samplePredicate: predicateOrOptions };
    }
    return predicateOrOptions && typeof predicateOrOptions === 'object' ? predicateOrOptions : {};
  }

  function sourceValue(r, g, b) {
    return relativeLuminance(r, g, b); // Perceptual brightness keeps dark colored fur/body art anchored consistently across hues.
  }

  function isAuthoredWhite(r, g, b) {
    return Math.min(r, g, b) >= AUTHORED_WHITE_MIN; // Excludes white and its near-white antialiasing without rejecting cream or pale colored fur.
  }

  // Use the brightest eligible authored source pixel by perceptual luminance
  // as the normalization anchor. This preserves every authored intermediate
  // shade without making a saturated channel (especially on dark blue/green
  // fur) read artificially brighter than the sprite actually appears.
  // White/near-white neutral details remain excluded so they cannot hijack
  // dark fur/body sprites whose real color range is intentionally low.
  function createShadeReference(sourceData, predicate = null, options = {}) {
    const cfg = options.config || shadeFillConfig();
    const mask = options.sampleMask || null; // Uint8Array, one flag per pixel: same selection as `predicate` without a closure call per pixel.
    let peakValue = 0; // Used by shadeFillPixels as the 1.0 normalization anchor for the selected source region.
    let count = 0;
    for (let i = 0; i < sourceData.length; i += 4) {
      if (sourceData[i + 3] === 0) continue;
      if (mask ? !mask[i >> 2] : (predicate && !predicate(i))) continue;
      if (options.includeNearWhite !== true && isAuthoredWhite(sourceData[i], sourceData[i + 1], sourceData[i + 2])) continue;
      peakValue = Math.max(peakValue, sourceValue(sourceData[i], sourceData[i + 1], sourceData[i + 2]));
      count++;
    }

    const fallback = Math.max(1 / 255, Number(cfg.neutralLuminance) || 0.55); // Only used for an empty/malformed selection.
    const baseValue = peakValue > 0 ? peakValue : fallback;
    return { baseValue, peakLuminance: baseValue, count, config: cfg };
  }

  function shadeFillPixels(data, targetRgb, predicateOrOptions = null) {
    const options = normalizeShadeOptions(predicateOrOptions);
    const applyPredicate = options.applyPredicate || null;
    const samplePredicate = options.samplePredicate ?? applyPredicate;
    const sourceData = options.sourceData?.length === data.length ? options.sourceData : data;
    const reference = options.shadeReference || createShadeReference(sourceData, samplePredicate, options);
    const cfg = reference.config || options.config || shadeFillConfig();
    const baseValue = Math.max(1 / 255, Number(reference.baseValue) || Number(reference.peakLuminance) || Number(reference.neutral) || Number(cfg.neutralLuminance) || 0.55); // Older supplied references remain compatible.
    const [tr, tg, tb] = targetRgb;
    const applyMask = options.applyMask || null; // Uint8Array fast path (see createShadeReference).
    let appliedCount = 0;

    // Pixel art repeats the same few source colors thousands of times, so remember
    // the last result per packed source color in a small direct-mapped cache. The
    // cached value is produced by the exact same expression as the slow path, so
    // output is bit-identical; it only skips recomputation. Reset every call
    // because the output depends on this call's target color and baseValue.
    const CACHE_SIZE = 4096;
    const cacheKeys = new Int32Array(CACHE_SIZE).fill(-1);
    const cacheVals = new Int32Array(CACHE_SIZE);

    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue;
      if (applyMask ? !applyMask[i >> 2] : (applyPredicate && !applyPredicate(i))) continue;
      if (options.includeNearWhite !== true && isAuthoredWhite(sourceData[i], sourceData[i + 1], sourceData[i + 2])) continue;
      const sr = sourceData[i], sg = sourceData[i + 1], sb = sourceData[i + 2];
      const packed = (sr << 16) | (sg << 8) | sb;
      const slot = (Math.imul(packed, 0x9E3779B1) >>> 20) & (CACHE_SIZE - 1);
      let out;
      if (cacheKeys[slot] === packed) {
        out = cacheVals[slot];
      } else {
        const value = sourceValue(sr, sg, sb);
        const shade = Math.max(0, Math.min(1, value / baseValue));
        out = (clampByte(tr * shade) << 16) | (clampByte(tg * shade) << 8) | clampByte(tb * shade);
        cacheKeys[slot] = packed;
        cacheVals[slot] = out;
      }
      data[i] = out >> 16;
      data[i + 1] = (out >> 8) & 255;
      data[i + 2] = out & 255;
      appliedCount++;
    }

    lastShadeFill = {
      sequence: ++shadeFillSequence,
      label: options.debugLabel ? String(options.debugLabel) : null,
      sampledCount: Number(reference.count) || 0,
      appliedCount,
      baseValue: Number(baseValue.toFixed(4)),
      peak: Number(baseValue.toFixed(4)),
      separateSampleMask: !!(options.sampleMask && options.sampleMask !== options.applyMask) || (!!samplePredicate && samplePredicate !== applyPredicate),
      externalSource: sourceData !== data,
    };
    if (lastShadeFill.label) lastShadeFillByLabel.set(lastShadeFill.label, { ...lastShadeFill });
    return reference;
  }

  // One flag per pixel for authored art whose coat is keyed by a source hue
  // (creature coats, Omgurku connectors). Pure so the pixel worker can build the
  // same selection without a main-thread pass over the whole sprite.
  // The numeric gate behind sourceKeyMask, derived once so the CPU loop below and the GPU shader
  // (js/gpu-color-fill.js) select exactly the same pixels from the same authored key.
  function sourceKeyParams(sourceKey) {
    const n = parseInt(String(sourceKey.hex).slice(1), 16);
    const keyHsv = rgbToHsv((n >> 16) & 255, (n >> 8) & 255, n & 255);
    return {
      keyHue: keyHsv.h,
      tolerance: Number.isFinite(sourceKey.hueTolerance) ? sourceKey.hueTolerance : 20,
      minSaturation: Math.max(0.04, keyHsv.s * (Number.isFinite(sourceKey.minSaturationRatio) ? sourceKey.minSaturationRatio : 0.45)),
      minValue: Number.isFinite(sourceKey.minValue) ? Math.max(0, Math.min(1, sourceKey.minValue)) : 0, // Species-specific outline protection for dark pixels whose noisy hue resembles the coat.
    };
  }

  function sourceKeyMask(px, sourceKey) {
    const { keyHue: keyH, tolerance, minSaturation, minValue } = sourceKeyParams(sourceKey);
    const matches = new Uint8Array(px.length >> 2);
    for (let i = 0; i < px.length; i += 4) {
      if (!px[i + 3]) continue;
      // Inlined rgbToHsv (identical arithmetic, no per-pixel object) — this loop runs over every pixel of a 1M+ pixel sprite.
      const r = px[i] / 255, g = px[i + 1] / 255, b = px[i + 2] / 255;
      const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
      if (max < minValue || (max === 0 ? 0 : delta / max) < minSaturation) continue; // v and s gates first: they reject most pixels before any hue math.
      let h = 0;
      if (delta !== 0) {
        if (max === r) h = ((g - b) / delta) % 6;
        else if (max === g) h = (b - r) / delta + 2;
        else h = (r - g) / delta + 4;
        h *= 60;
        if (h < 0) h += 360;
      }
      if (hueDistance(h, keyH) <= tolerance) matches[i >> 2] = 1;
    }
    return matches;
  }

  // Lets a fill done in the pixel worker show up in the main thread's
  // diagnostics exactly as if it had run here.
  function recordShadeFill(entry) {
    if (!entry || typeof entry !== 'object') return;
    lastShadeFill = { ...entry, sequence: ++shadeFillSequence };
    if (lastShadeFill.label) lastShadeFillByLabel.set(lastShadeFill.label, { ...lastShadeFill });
  }

  // Hue/saturation replacement that preserves source HSV value. This remains
  // useful for keyed liquid fills and source-keyed metal regions, but the math
  // lives here rather than in each renderer.
  function hsvValueFillPixels(data, targetRgb, options = {}) {
    const sourceData = options.sourceData?.length === data.length ? options.sourceData : data;
    const applyPredicate = options.applyPredicate || null;
    const target = rgbToHsv(...targetRgb);
    const sourceReferenceSaturation = Number.isFinite(Number(options.sourceReferenceSaturation))
      ? Number(options.sourceReferenceSaturation)
      : target.s;
    const saturationMode = options.saturationMode || 'target';
    let appliedCount = 0;

    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0 || (applyPredicate && !applyPredicate(i))) continue;
      const source = rgbToHsv(sourceData[i], sourceData[i + 1], sourceData[i + 2]);
      let saturation = target.s;
      if (saturationMode === 'original') saturation = source.s;
      else if (saturationMode === 'offset') saturation = clamp01(target.s + (source.s - sourceReferenceSaturation));
      const [r, g, b] = hsvToRgb(target.h, saturation, source.v);
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      appliedCount++;
    }

    lastHsvValueFill = { appliedCount, saturationMode, externalSource: sourceData !== data };
  }

  function debugSnapshot() {
    return {
      version: VERSION,
      shadeFillSequence,
      lastShadeFill: lastShadeFill ? { ...lastShadeFill } : null,
      shadeFillsByLabel: Object.fromEntries(Array.from(lastShadeFillByLabel, ([label, fill]) => [label, { ...fill }])),
      lastHsvValueFill: lastHsvValueFill ? { ...lastHsvValueFill } : null,
    };
  }

  window.ColorFill = Object.freeze({
    version: VERSION,
    relativeLuminance,
    LUMA_WEIGHTS,
    LUMA_UNIT,
    AUTHORED_WHITE_MIN,
    sourceValue,
    rgbToHsv,
    hsvToRgb,
    hueDistance,
    shadeFillConfig,
    createShadeReference,
    shadeFillPixels,
    sourceKeyParams,
    sourceKeyMask,
    recordShadeFill,
    hsvValueFillPixels,
    debugSnapshot,
  });
})();
