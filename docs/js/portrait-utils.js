// ============================================================
// PORTRAIT UTILS
// Shared portrait generation and rendering logic.
// Used by: character-tools.html, ScratchbonesBluffGame.html
//
// Setup (call before rendering):
//   setPortraitAssetBase('./assets/');          // character-tools (default)
//   setPortraitAssetBase('./docs/assets/');     // ScratchbonesBluffGame
// ============================================================

// ── Constants / Config ─────────────────────────────────────

// ── Xform Presets ──────────────────────────────────────────
// B: used for all portrait layers (head, ur-head overlays, body, and cosmetics)
// C/D: placeholder presets (identity)
const portraitMaskIds = new Set();
function isPortraitMaskCosmeticId(id) {
  return portraitMaskIds.has(id) || /^(?:festivalmask_|hachutu_binding_mask)/.test(String(id || ''));
}
window.isPortraitMaskCosmeticId = isPortraitMaskCosmeticId;

const portraitAlternateSlotOptions = new Map(); // Cosmetics with alternateSlots, by id (e.g. Bzabag's helm worn as a mask).
// The article worn in the mask slot that is not a mask cosmetic (the helm as a faceplate), with that slot's rules and
// MASK tint, or null. Builders either put the option in profile.mask (save cards) or only mark it in bodyColors.
function portraitFaceplateFor(profile) {
  let option = profile?.mask;
  if (!option?.alternateSlots?.mask) {
    if (option?.id && option.id !== 'none') return null;
    option = portraitAlternateSlotOptions.get(window.MetalArmorSystem?.portraitAlternateArticle?.(profile?.bodyColors, 'mask'));
  }
  const rules = option?.alternateSlots?.mask;
  return rules ? { ...option, slot: 'mask', tintSlot: 'MASK', wornOverrides: rules.wornOverrides || null } : null;
}
window.portraitFaceplateFor = portraitFaceplateFor;

const _XFORM_PRESET_DEFAULTS = {
  A: { ax: -0.2,    ay: 0,       sx: 2.55, sy: 2.55 },
  B: { ax: -0.0983, ay: -0.0809, sx: 2.49, sy: 2.49 },
  C: { ax: 0,       ay: 0,       sx: 1,    sy: 1    },
  D: { ax: 0,       ay: 0,       sx: 1,    sy: 1    },
};

/**
 * Returns the current normalized xform for a named preset (A/B/C/D).
 * Values are read live from SCRATCHBONES_CONFIG so the lobby panel can
 * update them and have all sprites re-render with the new values.
 */
function getPortraitXformPreset(name) {
  const cfg = window.SCRATCHBONES_CONFIG?.game?.portrait?.xformPresets;
  const preset = (cfg && cfg[name]) || _XFORM_PRESET_DEFAULTS[name] || _XFORM_PRESET_DEFAULTS.C;
  return {
    ax: preset.ax ?? 0,
    ay: preset.ay ?? 0,
    sx: preset.scaleX ?? preset.sx ?? 1,
    sy: preset.scaleY ?? preset.sy ?? 1,
  };
}

const _PORTRAIT_DEFAULTS = {
  canvas: { width: 200, height: 200, layerSize: 80 },
  headXform: { ax: 0, ay: -0.1, sx: 0.95, sy: 1.14 },
  fighters: [
    {
      id:      'M',
      speciesId: 'mao_ao',
      gender:  'male',
      label:   'Mao-ao (M)',
      headUrl: 'fightersprites/mao-ao-m/head_mint.png',
      bodyLayers: [
        { id: 'armL', url: 'portraitsprites/arm-L_mao-ao_m.png', tintSlot: 'A', pos: 'back' },
        { id: 'torso', url: 'portraitsprites/torso_mao-ao_m.png', tintSlot: 'A', pos: 'back' },
        { id: 'armR', url: 'portraitsprites/arm-R_mao-ao_m.png', tintSlot: 'A', pos: 'back' },
      ],
      urLayers: [
        { url: 'fightersprites/mao-ao-m/untinted_regions/ur-head.png' },
      ],
    },
    {
      id:      'F',
      speciesId: 'mao_ao',
      gender:  'female',
      label:   'Mao-ao (F)',
      headUrl: 'fightersprites/mao-ao-f/head.png',
      bodyLayers: [
        { id: 'armL', url: 'portraitsprites/arm-L_mao-ao_f.png', tintSlot: 'A', pos: 'back' },
        { id: 'torso', url: 'portraitsprites/torso_mao-ao_f.png', behindUrl: 'portraitsprites/torso-behind_mao-ao_f.png', tintSlot: 'A', pos: 'back' },
        { id: 'armR', url: 'portraitsprites/arm-R_mao-ao_f.png', tintSlot: 'A', pos: 'back' },
      ],
      urLayers: [
        { url: 'fightersprites/mao-ao-f/untinted_regions/ur-head.png' },
      ],
    },
  ],
  bodyColorLimits: {
    A: { hMin: -100, hMax:  -30, sMin: 0.05, sMax: 0.75, vMin: -0.50, vMax: 0.20 },
    B: { hMin: -100, hMax:  -30, sMin: -0.20, sMax: 0.90, vMin: -0.85, vMax: 0.10 },
    C: { hMin: -100, hMax:  -30, sMin: -0.65, sMax: 0.65, vMin: -0.25, vMax: 0.55 },
  }
};

let _portraitConfig = {
  ..._PORTRAIT_DEFAULTS,
  ...(window.PORTRAIT_CONFIG || {})
};

function normalizePortraitLayerXform(layer) {
  if (!layer || typeof layer !== 'object') return layer;
  const next = { ...layer };
  const xf = (layer.xform && typeof layer.xform === 'object') ? layer.xform : null;
  if (next.ax == null) next.ax = xf?.ax ?? 0;
  if (next.ay == null) next.ay = xf?.ay ?? 0;
  if (next.sx == null) next.sx = xf?.sx ?? xf?.scaleX ?? xf?.scaleMulX ?? 1;
  if (next.sy == null) next.sy = xf?.sy ?? xf?.scaleY ?? xf?.scaleMulY ?? 1;
  return next;
}

function normalizePortraitMaskLayer(maskLayer) {
  if (!maskLayer || typeof maskLayer !== 'object') return null;
  return normalizePortraitLayerXform(maskLayer);
}

function normalizedFighterPortrait(fighter) {
  if (!fighter || typeof fighter !== 'object') return fighter;
  return {
    ...fighter,
    bodyLayers: Array.isArray(fighter.bodyLayers)
      ? fighter.bodyLayers.map(normalizePortraitLayerXform)
      : fighter.bodyLayers,
    opacityMaskLayer: normalizePortraitMaskLayer(fighter.opacityMaskLayer),
  };
}

function setPortraitConfig(overrides) {
  _portraitConfig = {
    ..._PORTRAIT_DEFAULTS,
    ..._portraitConfig,
    ...(overrides || {})
  };
  PORTRAIT_CW = _portraitConfig.canvas?.width ?? 200;
  PORTRAIT_CH = _portraitConfig.canvas?.height ?? 200;
  PORTRAIT_L = _portraitConfig.canvas?.layerSize ?? 80;
  HEAD_XFORM = _portraitConfig.headXform || _PORTRAIT_DEFAULTS.headXform;
  FIGHTERS = (_portraitConfig.fighters || _PORTRAIT_DEFAULTS.fighters).map(normalizedFighterPortrait);
  BODYCOLOR_LIMITS = _portraitConfig.bodyColorLimits || _PORTRAIT_DEFAULTS.bodyColorLimits;
}

let PORTRAIT_CW = _portraitConfig.canvas?.width ?? 200;
let PORTRAIT_CH = _portraitConfig.canvas?.height ?? 200;
let PORTRAIT_L  = _portraitConfig.canvas?.layerSize ?? 80;
let HEAD_XFORM = _portraitConfig.headXform || _PORTRAIT_DEFAULTS.headXform;
let FIGHTERS = (_portraitConfig.fighters || _PORTRAIT_DEFAULTS.fighters).map(normalizedFighterPortrait);
let BODYCOLOR_LIMITS = _portraitConfig.bodyColorLimits || _PORTRAIT_DEFAULTS.bodyColorLimits;
let LAST_RANDOMIZATION_RULES_BY_FIGHTER = {};
let LAST_SPECIES_DATA_BY_ID = {};
let LAST_COSMETIC_FALLBACK_GROUPS = null;

// Persistent offscreen canvas reused for ur-head masking — avoids allocating a
// new canvas element on every renderProfile call (was creating ~240/second).
let _urMaskOffCanvas = null;
let _urMaskOffCtx = null;
function _getUrMaskCanvas(w, h) {
  if (!_urMaskOffCanvas || _urMaskOffCanvas.width !== w || _urMaskOffCanvas.height !== h) {
    _urMaskOffCanvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
    _urMaskOffCtx = _urMaskOffCanvas.getContext('2d');
  }
  return { canvas: _urMaskOffCanvas, ctx: _urMaskOffCtx };
}

// Older Kenkari-specific kasa IDs stay readable, but new purchases use one item per style.
function canonicalRiverlandKasaId(id) {
  const legacy = /^appearance::Kenkari_[MF]::kenk_riverlandskasa_(low|wide)$/.exec(String(id || ''));
  if (legacy) return `appearance::hat::riverlandskasa_${legacy[1]}`;
  return /^appearance::Kenkari_[MF]::kenk_bowlkasa$/.test(String(id || ''))
    ? 'appearance::hat::bowlkasa' : id;
}
window.canonicalRiverlandKasaId = canonicalRiverlandKasaId;

function _normalizeSpeciesKey(speciesId) {
  return String(speciesId || '').trim().toLowerCase().replace(/_/g, '-');
}
// Legacy Mao-ao cosmetics were authored with a `mao-ao_` short-id prefix; strip
// it so species-neutral ids line up with optionCache/allowedCosmetics ids.
const MAO_AO_SHORT_ID_PREFIX_RE = /^mao-ao_/i;

function _configuredRandomizableGenders(speciesId) {
  const availability = window.SCRATCHBONES_CONFIG?.game?.appearanceEditor?.availability || {};
  const key = _normalizeSpeciesKey(speciesId);
  const entry = availability[key] || availability[String(speciesId || '').trim()] || null;
  const genders = entry?.randomizableGenders || entry?.genders;
  return Array.isArray(genders) && genders.length
    ? genders.map(gender => String(gender).toLowerCase()).filter(Boolean)
    : null;
}

function _isRandomizableSpeciesGender(speciesId, gender) {
  const genders = _configuredRandomizableGenders(speciesId);
  return !genders || genders.includes(String(gender || '').toLowerCase());
}

const BLINK_STATE_BY_HEAD_URL = new Map();

function getBlinkConfig() {
  const cfg = window.SCRATCHBONES_CONFIG?.game?.portrait?.blink || {};
  return {
    enabled: cfg.enabled !== false,
    minIntervalMs: Number(cfg.minIntervalMs) || 2500,
    maxIntervalMs: Number(cfg.maxIntervalMs) || 6000,
    durationMs: Number(cfg.durationMs) || 140,
    flurryChance: Number.isFinite(Number(cfg.flurryChance)) ? Number(cfg.flurryChance) : 0.18,
    flurryCountMin: Math.max(1, Number(cfg.flurryCountMin) || 1),
    flurryCountMax: Math.max(1, Number(cfg.flurryCountMax) || 2),
    flurryIntervalMs: Number(cfg.flurryIntervalMs) || 280,
  };
}

function blinkUrlFor(headOverlayUrl) {
  if (typeof headOverlayUrl !== 'string' || !headOverlayUrl.endsWith('.png')) return null;
  // Omgurku's fighter folder has authored head + horn overlays with the
  // variant suffix after "blink", unlike the older generic ur-head_blink.png.
  // The fixed horns should never request nonexistent per-blink substitutes.
  if (/\/ur-(?:horns-(?:back|front)_omgurku_m|head_tusks)\.png$/i.test(headOverlayUrl)) return null; // Fixed horns and tusks stay visible through a blink.
  if (/\/ur-head_omgurku_m\.png$/i.test(headOverlayUrl)) {
    return headOverlayUrl.replace(/ur-head_omgurku_m\.png$/i, 'ur-head_blink_omgurku_m.png');
  }
  return headOverlayUrl.replace(/\.png$/i, '_blink.png');
}

window.blinkUrlForPortraitLayer = blinkUrlFor; // Baked custom eyes (js/custom-eyes.js) supply their own blink frame.

function getBlinkState(headUrl) {
  if (!headUrl) return null;
  let state = BLINK_STATE_BY_HEAD_URL.get(headUrl);
  if (!state) {
    state = { supported: null, nextBlinkAtMs: 0, closeUntilMs: 0, flurryBlinksLeft: 0 };
    BLINK_STATE_BY_HEAD_URL.set(headUrl, state);
  }
  return state;
}

function shouldRenderBlink(headUrl, nowMs) {
  const cfg = getBlinkConfig();
  if (!cfg.enabled || !headUrl) return false;
  const state = getBlinkState(headUrl);
  if (!state || state.supported !== true) return false;
  const minGap = Math.min(cfg.minIntervalMs, cfg.maxIntervalMs);
  const maxGap = Math.max(cfg.minIntervalMs, cfg.maxIntervalMs);
  if (!state.nextBlinkAtMs) {
    state.nextBlinkAtMs = nowMs + minGap + Math.random() * (maxGap - minGap);
    return false;
  }
  if (nowMs >= state.closeUntilMs && nowMs >= state.nextBlinkAtMs) {
    state.closeUntilMs = nowMs + cfg.durationMs;
    if (state.flurryBlinksLeft > 0) {
      state.flurryBlinksLeft--;
      state.nextBlinkAtMs = state.closeUntilMs + cfg.flurryIntervalMs;
    } else if (Math.random() < cfg.flurryChance) {
      const flurryCount = cfg.flurryCountMin + Math.floor(Math.random() * (cfg.flurryCountMax - cfg.flurryCountMin + 1));
      state.flurryBlinksLeft = flurryCount;
      state.nextBlinkAtMs = state.closeUntilMs + cfg.flurryIntervalMs;
    } else {
      state.nextBlinkAtMs = state.closeUntilMs + minGap + Math.random() * (maxGap - minGap);
    }
  }
  return nowMs < state.closeUntilMs;
}

// ── Image loading ──────────────────────────────────────────

let _puAssetBase = './assets/';
// Eviction drops cache references only: active renders keep their full-size pixels.
class PortraitPixelCache extends Map {
  constructor(byteLimit, entryLimit = 256) {
    super();
    this.byteLimit = byteLimit; // Checked when source images or tint canvases enter this cache.
    this.entryLimit = entryLimit; // Bounds pending loads and small entries as well as pixel bytes.
    this.pixelBytes = 0; // Estimated RGBA bytes of retained cache values, exposed in mobile reports.
    this.bytesByKey = new Map(); // Lets replacement/deletion subtract the original estimate exactly.
    this.evictions = 0; // Counts reference eviction; this is not a browser-memory measurement.
  }
  get(key) {
    const value = super.get(key); // Promote hits without changing their byte accounting.
    if (super.has(key)) { super.delete(key); super.set(key, value); }
    return value;
  }
  set(key, value) {
    this.delete(key);
    const width = Number(value?.naturalWidth || value?.width) || 0; // Promises have zero pixel bytes until decoded.
    const height = Number(value?.naturalHeight || value?.height) || 0; // Counts native dimensions without resizing anything.
    const bytes = Math.max(0, width * height * 4); // Approximate decoded/canvas RGBA storage only.
    super.set(key, value);
    this.bytesByKey.set(key, bytes);
    this.pixelBytes += bytes;
    while (this.pixelBytes > this.byteLimit || this.size > this.entryLimit) {
      this.delete(this.keys().next().value);
      this.evictions++;
    }
    return this;
  }
  delete(key) {
    this.pixelBytes -= this.bytesByKey.get(key) || 0;
    this.bytesByKey.delete(key);
    return super.delete(key);
  }
  clear() {
    super.clear();
    this.bytesByKey.clear();
    this.pixelBytes = 0;
  }
  snapshot() {
    return { entries: this.size, estimatedBytes: this.pixelBytes, budgetBytes: this.byteLimit, evictions: this.evictions };
  }
}
const IMG_CACHE = new PortraitPixelCache(48 * 1024 * 1024);
const PORTRAIT_IMAGE_RETRY_BASE_MS = 1000; // First failed image retries on demand after a one-second cooldown.
const PORTRAIT_IMAGE_RETRY_MAX_MS = 30000; // Persistent missing required art backs off instead of retrying every portrait frame.
const PORTRAIT_OPTIONAL_IMAGE_MAX_ATTEMPTS = 3; // Optional art (blink/mouth/behind overlays) stops probing after this many failed attempts per session.
const PORTRAIT_OPTIONAL_LOAD = Object.freeze({ optional: true }); // Shared flag object: threading optional through callers allocates nothing per render.
// Authored paths confirmed absent from the repo: never probe any serving
// root or mirror for them. Remove an entry when its PNG is authored; the
// mouth/behind generators and donor-head fallback then pick it up again.
const KNOWN_MISSING_PORTRAIT_ASSETS = new Set([
  'portraitsprites/expressions/mouth/yap_mashtz_m.png', // Mashtzarr/Mammakhbuur male yap mouth not authored yet.
  'fightersprites/engh-sho-f/head_harlyao_f.png', // Harlyao female head not authored yet; donor fallback still applies.
  'fightersprites/engh-sho-m/untinted_regions/ur-head-behind_omgurku_m.png', // Omgurku rear skull reserved but not authored yet.
]);
const KNOWN_MISSING_PORTRAIT_SUFFIXES = [...KNOWN_MISSING_PORTRAIT_ASSETS].map(known => '/' + known); // Precomputed: suffix checks allocate nothing per render.
const _portraitOptionalNegatives = new Map(); // relPath -> rejected promise, retained outside the evicting pixel cache for the session.
const _portraitKnownMissingRejections = new Map(); // relPath -> one shared rejection; known-missing art allocates/requests nothing per render.

function _knownMissingPortraitAsset(relPath) {
  if (typeof relPath !== 'string') return false;
  if (KNOWN_MISSING_PORTRAIT_ASSETS.has(relPath)) return true;
  let normalized = relPath; // Only allocate when a marker below is actually present.
  if (normalized.includes('/./')) normalized = normalized.replace('/./', '/'); // Chathead profiles insert ./ before the filename.
  if (normalized.includes('?')) normalized = normalized.split('?')[0];
  if (KNOWN_MISSING_PORTRAIT_ASSETS.has(normalized)) return true;
  for (const suffix of KNOWN_MISSING_PORTRAIT_SUFFIXES) {
    if (normalized.endsWith(suffix)) return true; // Absolute/assets-prefixed forms of the same authored path.
  }
  return false;
}

function _knownMissingPortraitRejection(relPath) {
  let rejection = _portraitKnownMissingRejections.get(relPath);
  if (!rejection) {
    const error = new Error(`Failed to load portrait asset "${relPath}"`);
    error.name = 'PortraitImageLoadError';
    error.relPath = relPath;
    error.attemptedUrls = []; // No candidate root/mirror was probed.
    error.knownMissingPortraitAsset = true;
    rejection = Promise.reject(error);
    rejection.catch(() => {}); // Shared rejection: callers still observe it via their own await/catch.
    _portraitKnownMissingRejections.set(relPath, rejection);
  }
  return rejection;
}
const portraitImageLoadDebug = { failures: 0, retries: 0, recoveries: 0,
  cacheHits: 0, pendingHits: 0, requests: 0, slowLoads: 0, longestLoadMs: 0, slowestAsset: null, // Existing mobile pixel-cache panel uses these counters to identify a slow image path.
  latestChange: 'Head-only rendering skips all non-head PNGs; static portraits skip blink assets. Cold image-load timings are tracked.' }; // Included in existing mobile pixel-cache diagnostics.

const DEFAULT_BEHIND_LAYER_ORDER = [
  'hoodTrim', // A hood's trim lines the face opening: from behind it sits under the whole body (facial hair is not drawn from behind).
  'sideLeft', 'rightSideHair',
  'baseLeftArm', 'baseTorso', 'baseRightArm',
  'head', 'frontHair',
  'torsoClothing', 'overwear',
  'snowgoggles', // Rear goggle strap: it lies on the head, so every hat and hood covers it.
  'hatUnder', 'hood', 'pauldron', 'hatOver',
  'hairBack',
];

/** Set the asset base URL used by loadImg(). Call before rendering. */
function setPortraitAssetBase(base) {
  _puAssetBase = base;
  IMG_CACHE.clear();
  _portraitOptionalNegatives.clear(); // A new asset base is a new session for optional negatives; known-missing paths stay unprobed.
}

function resolvePortraitAssetUrl(relPath) {
  if (!relPath) return relPath;
  const raw = String(relPath);
  if (/^(?:data:|blob:|https?:|file:)/i.test(raw)) return raw; // Already self-contained/absolute: used by metal recolor data URLs and external authoring previews.
  const ensureTrailingSlash = (base) => String(base || './assets/').replace(/\/?$/, '/');
  const baseHref = (typeof document !== 'undefined' && document.baseURI)
    || (typeof location !== 'undefined' && location.href)
    || '';
  const configuredBase = ensureTrailingSlash(_puAssetBase);
  try {
    return baseHref ? new URL(configuredBase + raw, baseHref).href : configuredBase + raw;
  } catch (_) {
    return configuredBase + raw;
  }
}

// Repository mirrors must keep the exact owner, repository and revision.
// In particular, a preview must never recover by silently borrowing main.
function portraitRepositoryUrlCandidates(value) {
  const original = String(value);
  const candidates = [original];
  try {
    const url = new URL(original);
    let match;
    if (url.hostname === 'cdn.jsdelivr.net' && (match = /^\/gh\/([^/]+)\/([^/@]+)@([^/]+)\/(.+)$/.exec(url.pathname))) {
      candidates.push(`https://raw.githubusercontent.com/${match[1]}/${match[2]}/${match[3]}/${match[4]}${url.search}`);
    } else if (url.hostname === 'raw.githubusercontent.com' && (match = /^\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/.exec(url.pathname))) {
      candidates.push(`https://cdn.jsdelivr.net/gh/${match[1]}/${match[2]}@${match[3]}/${match[4]}${url.search}`);
    }
  } catch (_) { /* Local/relative assets retain their existing serving root. */ }
  return candidates;
}

async function fetchPortraitJson(url, options) {
  let lastError;
  for (const candidate of portraitRepositoryUrlCandidates(url)) {
    try {
      const response = await fetch(candidate, options);
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${candidate}`);
      return await response.json();
    } catch (error) { lastError = error; }
  }
  throw lastError;
}

function loadImg(relPath, options) {
  const optional = options?.optional === true; // Optional art caps attempts; required art keeps recovering after backoff.
  const cached = IMG_CACHE.get(relPath);
  // Fast path: image already resolved — return a pre-resolved promise so callers
  // can still await it uniformly, but the microtask queue is not involved.
  // Checked first so a donor image cached under a known-missing head still wins.
  if (cached instanceof Image) { portraitImageLoadDebug.cacheHits++; return Promise.resolve(cached); }
  if (_knownMissingPortraitAsset(relPath)) return _knownMissingPortraitRejection(relPath); // Never probe docs/root x raw/jsDelivr candidates.
  if (optional) {
    const negative = _portraitOptionalNegatives.get(relPath);
    if (negative) return negative; // Permanent session negative: no request, no new allocation.
  }
  if (cached !== undefined && (optional || _portraitOptionalNegatives.get(relPath) !== cached)
      && (!cached.portraitRetryAtMs || Date.now() < cached.portraitRetryAtMs)) {
    if (optional) cached.portraitOptional = true; else cached.portraitRequired = true; // A required joiner preserves recovery for a shared attempt.
    portraitImageLoadDebug.pendingHits++; return cached;
  }
  const startedAtMs = Date.now(); // One wall-clock start for the complete source/fallback attempt in mobile diagnostics.
  const previousFailures = cached?.portraitFailureCount || 0; // A retry replaces only an expired failure; pending loads still deduplicate.
  if (previousFailures) portraitImageLoadDebug.retries++;

  const ensureTrailingSlash = (base) => String(base || './assets/').replace(/\/?$/, '/');
  const baseHref = (typeof document !== 'undefined' && document.baseURI)
    || (typeof location !== 'undefined' && location.href)
    || '';
  const configuredBase = ensureTrailingSlash(_puAssetBase);
  let localBase = configuredBase;
  try {
    // Resolve before deriving the repo-root fallback. A configured "./assets/"
    // on docs/index.html already resolves to ".../docs/assets/"; manipulating
    // the unresolved string first produced the bogus ".../docs/docs/assets/"
    // requests seen in commit-pinned RawGitHack builds.
    if (baseHref) localBase = ensureTrailingSlash(new URL(configuredBase, baseHref).href);
  } catch (_) {}

  let fallbackBase = null;
  if (localBase.includes('/docs/assets/')) {
    fallbackBase = localBase.replace('/docs/assets/', '/assets/');
  } else if (localBase.includes('/assets/')) {
    fallbackBase = localBase.replace('/assets/', '/docs/assets/');
  }

  const directUrl = /^(?:data:|blob:|https?:|file:)/i.test(String(relPath || '')) ? String(relPath) : null; // Recolored metal layers arrive as data URLs and must never be prefixed with the portrait asset base.
  const candidateUrls = directUrl ? [directUrl] : [
    localBase + relPath,
    fallbackBase ? fallbackBase + relPath : null,
  ];

  const seen = new Set();
  const uniqueCandidates = candidateUrls.filter(Boolean).flatMap(portraitRepositoryUrlCandidates).filter((url) => {
    if (!url || seen.has(url)) return false;
    seen.add(url);
    return true;
  });

  const tryLoadUrl = (url) => new Promise((resolve, reject) => {
    portraitImageLoadDebug.requests++; // Includes any necessary alternate host requests.
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(url);
    img.src = url;
  });

  // Try the correctly resolved serving root first. Only probe the alternate
  // repo-root layout when that request actually fails; racing both candidates
  // made every successful portrait emit a spurious fallback 404.
  const promise = uniqueCandidates.reduce(
    (chain, url) => chain.catch(() => {
      // Keep the raw image request block intact: commit-pinned Animation Author
      // installs its bounded mirror fallback there. Shared hits need no request.
      const shared=globalThis.FullPreloadRuntime?.getDecodedImage?.(url);
      return shared || tryLoadUrl(url);
    }),
    Promise.reject()
  ).catch(() => {
    const error = new Error(`Failed to load portrait asset "${relPath}"`);
    error.name = 'PortraitImageLoadError';
    error.relPath = relPath;
    error.attemptedUrls = uniqueCandidates;
    throw error;
  });

  if (optional) promise.portraitOptional = true; else promise.portraitRequired = true; // Joiners above may upgrade a shared attempt to required.
  globalThis.HobunjiLiveLoadingStatus?.track?.(promise, 'portrait art').catch(() => {}); // Corner status; failures are handled below.

  // Once the image resolves, upgrade the cache entry from Promise → Image so
  // subsequent calls get a synchronous hit and renderProfile can skip await.
  const recordLoadDuration = () => {
    const elapsedMs = Math.max(0, Date.now() - startedAtMs); // Includes all fallback attempts for this asset, whether successful or failed.
    if (elapsedMs > 1500) portraitImageLoadDebug.slowLoads++;
    if (elapsedMs > portraitImageLoadDebug.longestLoadMs) {
      portraitImageLoadDebug.longestLoadMs = elapsedMs;
      portraitImageLoadDebug.slowestAsset = String(relPath).slice(0, 180); // Mobile diagnostics can reveal a stalled/missing file even when its final attempt fails.
    }
  }; // Shared by successful and failed loads so neither delay disappears from the slow-asset report.
  promise.then(img => {
    recordLoadDuration();
    _portraitOptionalNegatives.delete(relPath); // Recovered art is no longer a session negative.
    if (IMG_CACHE.get(relPath) !== promise) return; // Cleared/evicted requests cannot resurrect their cache entries.
    IMG_CACHE.set(relPath, img);
    if (previousFailures) portraitImageLoadDebug.recoveries++;
  }, () => {
    recordLoadDuration();
    if (IMG_CACHE.get(relPath) !== promise) return;
    promise.portraitFailureCount = previousFailures + 1;
    if (promise.portraitOptional && !promise.portraitRequired
        && promise.portraitFailureCount >= PORTRAIT_OPTIONAL_IMAGE_MAX_ATTEMPTS) {
      promise.portraitRetryAtMs = Infinity; // Optional-only art: permanent session negative, no further candidate probing.
      _portraitOptionalNegatives.set(relPath, promise);
    } else {
      promise.portraitRetryAtMs = Date.now() + Math.min(PORTRAIT_IMAGE_RETRY_MAX_MS,
        PORTRAIT_IMAGE_RETRY_BASE_MS * 2 ** Math.min(previousFailures, 5)); // Required art keeps its recovery backoff.
    }
    portraitImageLoadDebug.failures++;
  });

  IMG_CACHE.set(relPath, promise);
  return promise;
}

// ── CSS filter helpers ─────────────────────────────────────

function buildCSSFilter(h, s, v) {
  const hueOffset  = (window.SCRATCHBONES_CONFIG?.clothingHueOffset)   ?? 0;
  const satOffset  = (window.SCRATCHBONES_CONFIG?.clothingSatOffset)   ?? 0;
  const lightOffset = (window.SCRATCHBONES_CONFIG?.clothingLightOffset) ?? 0;
  const sat = Math.max(0, 1 + (Number(s) || 0) + satOffset);
  const bri = Math.max(0, 1 + (Number(v) || 0) + lightOffset);
  const finalH = (Number(h) || 0) + hueOffset;
  if (finalH === 0 && sat === 1 && bri === 1) return 'none';
  return `hue-rotate(${finalH.toFixed(1)}deg) saturate(${sat.toFixed(3)}) brightness(${bri.toFixed(3)})`;
}

function makeCSSFilter(color) {
  if (!color) return 'none';
  return buildCSSFilter(color.h, color.s, color.v ?? color.l);
}


// ── Tint descriptor / hue+saturation-fill helpers ─────────────────────────
//
// Every clothing/body layer is recolored by ONE algorithm: each opaque
// source pixel's HUE and SATURATION are replaced by the target dye's hue
// and saturation while that pixel's own VALUE (brightness) is left exactly
// as painted. This used to be two different implementations — an approximate
// CSS hue-rotate()/saturate()/brightness() filter chain (a linear color-
// matrix transform, not a true hue rotation, so its visual result drifted
// depending on each sprite's own base pixel colors) for "legacy" delta-style
// colors, and a separate luminance-multiply flat-hex flood fill (which
// discarded the source's own hue/saturation AND derived brightness from a
// multiplier rather than the pixel's real value) for dye-catalog colors that
// happened to carry a `.hex`. That split is exactly why some clothing/body
// sprites matched their swatch exactly while others were visibly off: which
// path a given color took depended on incidental object shape, not on any
// real difference in how "exact" the two produced. See sprite-recolor.js for
// the original version of this per-pixel approach (used for item icons).

const _HUESAT_FILL_CACHE = new PortraitPixelCache(8 * 1024 * 1024);
const _TARGET_HUESAT_CACHE = new Map();

function parseHexColor(hex) {
  if (typeof hex !== 'string') return null;
  const raw = hex.trim().replace(/^#/, '');
  const expanded = raw.length === 3 ? raw.split('').map(ch => ch + ch).join('') : raw;
  if (!/^[0-9a-fA-F]{6}$/.test(expanded)) return null;
  return {
    r: parseInt(expanded.slice(0, 2), 16),
    g: parseInt(expanded.slice(2, 4), 16),
    b: parseInt(expanded.slice(4, 6), 16),
    hex: '#' + expanded.toUpperCase(),
  };
}

function colorFillApi() {
  const api = window.ColorFill; // Shared raster-fill owner used by portraits, weaving, creatures, tools, terrain, and authored PNG surfaces.
  if (!api) throw new Error('ColorFill must load before portrait-utils.js');
  return api;
}

function clampByte(value) {
  return Math.max(0, Math.min(255, Math.round(Number(value) || 0)));
}

function relativeLuminance(r, g, b) {
  return colorFillApi().relativeLuminance(r, g, b);
}

function isEffectivelyZeroSaturation(r, g, b) {
  // A one-byte allowance includes authored near-grays such as #4D4E4D without admitting visibly colored pixels.
  return Math.max(r, g, b) - Math.min(r, g, b) <= 1;
}

function _rgbToHsvPU(r, g, b) {
  return colorFillApi().rgbToHsv(r, g, b);
}

function _hsvToRgbPU(h, s, v) {
  return colorFillApi().hsvToRgb(h, s, v);
}

function getPortraitTintingConfig() {
  const cfg = window.SCRATCHBONES_CONFIG?.game?.portrait?.tinting || {};
  return {
    ...colorFillApi().shadeFillConfig(),
    cacheEnabled: cfg.cacheEnabled !== false,
  };
}

// 1×1 canvas reused to resolve a legacy delta-style color ({h,s,v} tuned for
// the CSS filter chain, no absolute `.hex`) to an absolute target hue/sat:
// the same swatch-preview filter (see swatchStyle() in onboarding.js /
// character-studio) is run against the same reference swatch base color the
// picker itself shows, and the resulting pixel is read back. This makes the
// actual sprite fill match what the swatch preview promises, consistently,
// instead of re-running the filter against each sprite's own (unrelated)
// base pixel colors, which is what produced inconsistent results before.
let _filterSimCanvas = null;
function _resolveTargetHueSat(color, referenceHex) {
  if (!color) return null;
  if (color.hex) {
    const parsed = parseHexColor(color.hex);
    if (parsed) return _rgbToHsvPU(parsed.r, parsed.g, parsed.b);
  }
  if (color.h == null && color.s == null && color.v == null) return null;
  const ref = parseHexColor(referenceHex) || { r: 125, g: 200, b: 154 };
  const filter = makeCSSFilter(color);
  const cacheKey = ref.hex + '|' + filter;
  if (_TARGET_HUESAT_CACHE.has(cacheKey)) return _TARGET_HUESAT_CACHE.get(cacheKey);
  if (!_filterSimCanvas) _filterSimCanvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 });
  const ctx = _filterSimCanvas.getContext('2d', { willReadFrequently: true }); // Shared 1x1 probe, read on every call.
  ctx.clearRect(0, 0, 1, 1);
  ctx.filter = filter;
  ctx.fillStyle = `rgb(${ref.r},${ref.g},${ref.b})`;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  const result = _rgbToHsvPU(r, g, b);
  _TARGET_HUESAT_CACHE.set(cacheKey, result);
  return result;
}

function tintForBodyColor(color, referenceHex) {
  const targetHS = _resolveTargetHueSat(color, referenceHex);
  if (!targetHS) return { mode: 'none' };
  return { mode: 'hueSatFill', hue: targetHS.h, sat: targetHS.s, options: getPortraitTintingConfig() };
}

// Same reference-swatch CSS-filter simulation as _resolveTargetHueSat above,
// but returns the raw absolute RGB instead of converting it to hue/sat --
// shadeFill scales that absolute color by each pixel's own luminance rather
// than replacing hue/sat while keeping the pixel's own value, so it needs the
// literal target color, not a hue/sat pair. Kept as its own cache/function
// (rather than reusing _TARGET_HUESAT_CACHE) to avoid touching the existing
// hueSatFill path at all.
const _TARGET_RGB_CACHE = new Map();
function _resolveTargetRgbColor(color, referenceHex) {
  if (!color) return null;
  if (color.hex) {
    const parsed = parseHexColor(color.hex);
    if (parsed) return [parsed.r, parsed.g, parsed.b];
  }
  if (color.h == null && color.s == null && color.v == null) return null;
  const ref = parseHexColor(referenceHex) || { r: 125, g: 200, b: 154 };
  const filter = makeCSSFilter(color);
  const cacheKey = ref.hex + '|' + filter;
  if (_TARGET_RGB_CACHE.has(cacheKey)) return _TARGET_RGB_CACHE.get(cacheKey);
  if (!_filterSimCanvas) _filterSimCanvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 });
  const ctx = _filterSimCanvas.getContext('2d', { willReadFrequently: true }); // Shared 1x1 probe, read on every call.
  ctx.clearRect(0, 0, 1, 1);
  ctx.filter = filter;
  ctx.fillStyle = `rgb(${ref.r},${ref.g},${ref.b})`;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  const result = [r, g, b];
  _TARGET_RGB_CACHE.set(cacheKey, result);
  return result;
}

// Multiplicative luminance-based tint descriptor consumed by ColorFill's
// canonical shade-fill implementation. It reads correctly on dark, cel-shaded
// art where a hue/sat value-replace crushes everything toward one muddy tone.
// Used for species whose
// body art needs to look like animal fur/pattern layers rather than the
// standard NPC hueSatFill skin.
function shadeFillTintForBodyColor(color, referenceHex) {
  const rgb = _resolveTargetRgbColor(color, referenceHex);
  if (!rgb) return { mode: 'none' };
  return { mode: 'shadeFill', rgb, options: getPortraitTintingConfig() };
}

// Body colors and clothing dyes deliberately share the same peak-anchored
// shade-fill as animal genotypes/patterns and weaving. Keep these helpers as
// compatibility seams for callers, but do not permit per-species/clothing
// overrides to silently select a different raster color algorithm.
function bodyTintModeForSpecies(_speciesId) {
  return 'shadeFill';
}

function clothingTintMode() {
  return 'shadeFill';
}

// Body/fur tint slots are the bare letters A/B/C (see BODYCOLOR_LIMITS);
// clothing dye tint slots are named keys (TORSO, HAT, HOOD, CLOTH, optionally
// with a _B/_C suffix — see applyGearClothingToPlayerData/appliedDyes in
// game.js). Body slots simulate against the character's own species swatch
// base (what the Appearance tab's color picker itself previews against);
// clothing slots simulate against the shared cloth dye swatch base.
function _dyeReferenceHexForSlot(slot, speciesId) {
  const isBodySlot = slot === 'A' || slot === 'B' || slot === 'C';
  const dyesCfg = window.SCRATCHBONES_CONFIG?.game?.dyes || {};
  if (isBodySlot) {
    const cfgSpecies = window.SCRATCHBONES_CONFIG?.game?.appearanceEditor?.species || {};
    const key = _normalizeSpeciesKey(speciesId);
    return cfgSpecies[key]?.swatchBase || cfgSpecies[String(speciesId || '')]?.swatchBase || dyesCfg.swatchBase || '#7dc89a';
  }
  return dyesCfg.swatchBase || '#7dc89a';
}

function getHueSatFillCanvas(img, sourceKey, tint) {
  if (!img || tint?.mode !== 'hueSatFill') return img;
  const options = tint.options || getPortraitTintingConfig();
  const cacheKey = [
    sourceKey || img.currentSrc || img.src || 'inline', tint.hue.toFixed(2), tint.sat.toFixed(4),
    options.preserveNearBlackOutlines, options.outlineThreshold, options.preserveZeroSaturation,
  ].join('|');
  if (options.cacheEnabled && _HUESAT_FILL_CACHE.has(cacheKey)) return _HUESAT_FILL_CACHE.get(cacheKey);

  const canvas = Object.assign(document.createElement('canvas'), {
    width: img.naturalWidth || img.width,
    height: img.naturalHeight || img.height,
  });
  const offCtx = canvas.getContext('2d');
  const imageData = _readTintSourcePixels(img, canvas.width, canvas.height);
  const data = imageData.data;
  const shared = colorFillApi(); // Canonical value-preserving HSV fill; portrait code only supplies its semantic preserve mask.
  const shouldTint = i => {
    if (data[i + 3] === 0) return false;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (options.preserveNearBlackOutlines && shared.relativeLuminance(r, g, b) <= options.outlineThreshold) return false;
    if (options.preserveZeroSaturation && isEffectivelyZeroSaturation(r, g, b)) return false;
    return true;
  };
  shared.hsvValueFillPixels(data, shared.hsvToRgb(tint.hue, tint.sat, 1), {
    sourceData: data,
    applyPredicate: shouldTint,
    saturationMode: 'target',
  });
  offCtx.putImageData(imageData, 0, 0);
  if (options.cacheEnabled) _HUESAT_FILL_CACHE.set(cacheKey, canvas);
  return canvas;
}

// Authored mint body paint includes both muted green and blue-green highlights.
// Non-mint details, grayscale, and black outlines remain native; evaluated only on cache misses.
function isOmgurkuMintPixel(r, g, b) {
  const delta = g - Math.min(r, b); // Green must be the dominant channel; hue is 120 + (b-r)/delta * 60.
  if (g < r || g < b || g === 0 || delta / g < .09) return false;
  const hue = 120 + 60 * (b - r) / delta;
  return hue >= 100 && hue <= 165;
}
const _SHADE_FILL_CACHE = new PortraitPixelCache(12 * 1024 * 1024);
// Reads through a CPU-backed scratch canvas: getImageData on the (GPU) result
// canvas stalled gameplay frames. The result canvas only receives putImageData.
function _readTintSourcePixels(img, width, height) {
  const scratch = Object.assign(document.createElement('canvas'), { width, height });
  const ctx = scratch.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, width, height);
}
function getShadeFillCanvas(img, sourceKey, tint) {
  if (!img || tint?.mode !== 'shadeFill') return img;
  const options = tint.options || getPortraitTintingConfig();
  const [tr, tg, tb] = tint.rgb;
  const cacheKey = [
    sourceKey || img.currentSrc || img.src || 'inline', tr, tg, tb,
    options.shadowFloor, options.highlightBoost, options.neutralLuminance, options.gamma,
    options.preserveNearBlackOutlines, options.outlineThreshold, options.preserveZeroSaturation, options.omgurkuMintOnly === true,
  ].join('|');
  if (options.cacheEnabled && _SHADE_FILL_CACHE.has(cacheKey)) return _SHADE_FILL_CACHE.get(cacheKey);

  const canvas = Object.assign(document.createElement('canvas'), {
    width: img.naturalWidth || img.width,
    height: img.naturalHeight || img.height,
  });
  const offCtx = canvas.getContext('2d');
  const imageData = _readTintSourcePixels(img, canvas.width, canvas.height);
  const data = imageData.data;
  const shouldTint = i => {
    if (data[i + 3] === 0) return false;
    if (options.omgurkuMintOnly) return isOmgurkuMintPixel(data[i], data[i + 1], data[i + 2]);
    return !(options.preserveZeroSaturation && isEffectivelyZeroSaturation(data[i], data[i + 1], data[i + 2]));
  };
  colorFillApi().shadeFillPixels(data, [tr, tg, tb], {
    sourceData: data,
    samplePredicate: shouldTint,
    applyPredicate: shouldTint,
    config: options,
  });
  offCtx.putImageData(imageData, 0, 0);
  if (options.cacheEnabled) _SHADE_FILL_CACHE.set(cacheKey, canvas);
  return canvas;
}

function _imageForTint(img, sourceKey, tint) {
  if (img?.hobunjiEyeKey) sourceKey = `${sourceKey}|${img.hobunjiEyeKey}`; // Baked custom-eye art shares its source URL.
  if (tint?.mode === 'hueSatFill') return getHueSatFillCanvas(img, sourceKey, tint);
  if (tint?.mode === 'shadeFill') return getShadeFillCanvas(img, sourceKey, tint);
  return img;
}

// The default colour of a pixel dye: its defaultHex, or one hue of its defaultHexPool chosen by a stable seed (same character, same hue).
function pixelDyeDefaultHex(pixelDye, seed, dyeSlot) {
  const pool = Array.isArray(pixelDye?.defaultHexPool) ? pixelDye.defaultHexPool.filter(hex => parseHexColor(hex)) : [];
  if (!pool.length) return pixelDye?.defaultHex || pixelDye?.sourceHex;
  let h = 2166136261;
  for (const ch of String(seed) + '|' + dyeSlot) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return pool[(h >>> 0) % pool.length];
}
window.pixelDyeDefaultHex = pixelDyeDefaultHex;

// Exact authored marker selection happens before ordinary cloth tinting. Both
// partitions preserve alpha; only the selected pixels use the third dye.
const _PIXEL_DYE_CACHE = new PortraitPixelCache(8 * 1024 * 1024);
function pixelDyeLayerImage(img, layer, rgb) {
  if (!layer.pixelDye) return img;
  const key = [layer.url, layer.pixelDye.sourceHex, layer.pixelDyeOnly, ...(rgb || [])].join('|');
  const cached = _PIXEL_DYE_CACHE.get(key);
  if (cached) return cached;
  const source = parseHexColor(layer.pixelDye.sourceHex);
  if (!source) return img;
  // The marker is a COLOUR FAMILY, not one exact value: artists shade it, so a second glowing mass may only contain darker versions of
  // the same hue (e.g. (74,0,148) next to (127,0,255)). A pixel belongs when it is the source scaled by some brightness k, within a small
  // tolerance; its dye colour is scaled by the same k, so the whole eye (core, gradient and ring) follows the dye instead of only the
  // few exactly-#7F00FF pixels.
  const peak = Math.max(source.r, source.g, source.b, 1);
  const tolerance = 10;
  const canvas = Object.assign(document.createElement('canvas'), {
    width: img.naturalWidth || img.width, height: img.naturalHeight || img.height,
  });
  canvas.naturalWidth = canvas.width;
  canvas.naturalHeight = canvas.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const W = canvas.width, H = canvas.height, data = pixels.data;
  const brightness = new Float32Array(W * H); // k for marker-family pixels, 0 elsewhere.
  for (let p = 0; p < W * H; p++) {
    const i = p * 4;
    if (!data[i + 3]) continue;
    const k = Math.max(data[i], data[i + 1], data[i + 2]) / peak;
    if (k >= 0.28 && k <= 1.04
      && Math.abs(data[i] - source.r * k) <= tolerance && Math.abs(data[i + 1] - source.g * k) <= tolerance && Math.abs(data[i + 2] - source.b * k) <= tolerance) brightness[p] = Math.min(1, k);
  }
  for (let p = 0; p < W * H; p++) {
    const i = p * 4, k = brightness[p], matches = k > 0;
    if (matches !== !!layer.pixelDyeOnly) { data[i + 3] = 0; continue; }
    if (layer.pixelDyeOnly && data[i + 3]) {
      const dye = rgb || [source.r, source.g, source.b];
      data[i] = Math.round(dye[0] * k); data[i + 1] = Math.round(dye[1] * k); data[i + 2] = Math.round(dye[2] * k);
    }
  }
  ctx.putImageData(pixels, 0, 0);
  // One centroid per connected glowing mass (each eye), weighted toward the bright core.
  const seen = new Uint8Array(W * H), masses = [];
  for (let start = 0; start < W * H && layer.pixelDyeOnly; start++) {
    if (!brightness[start] || seen[start]) continue;
    const stack = [start]; seen[start] = 1;
    let weight = 0, sumX = 0, sumY = 0, count = 0;
    while (stack.length) {
      const p = stack.pop(), x = p % W, y = (p - x) / W, w = brightness[p] * brightness[p] * data[p * 4 + 3];
      sumX += (x + 0.5) * w; sumY += (y + 0.5) * w; weight += w; count++;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const q = ny * W + nx;
        if (brightness[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    if (count >= 4 && weight > 0) masses.push({ x: sumX / weight / W, y: sumY / weight / H, weight });
  }
  const strongest = Math.max(1, ...masses.map(m => m.weight));
  canvas.pixelDyeCentroids = masses.map(m => ({ x: m.x, y: m.y, scale: Math.max(0.6, Math.min(1, Math.sqrt(m.weight / strongest))) })); // Smaller eyes get a proportionally smaller glow.
  canvas.pixelDyeCentroid = canvas.pixelDyeCentroids[0] || null; // First mass, kept for callers that expect one.
  _PIXEL_DYE_CACHE.set(key, canvas);
  return canvas;
}

// Behind-view layers pre-flip their pixel source (see _cloneBehindLayer).
// Keep that reflection explicit in image space, so both ordinary draws and
// mesh-deformed draws share the same positive-sized source rectangle.
const _flippedImageCache = new WeakMap();
function _getFlippedImage(img) {
  let flipped = _flippedImageCache.get(img);
  if (flipped) return flipped;
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const fctx = canvas.getContext('2d');
  fctx.translate(w, 0);
  fctx.scale(-1, 1);
  fctx.drawImage(img, 0, 0, w, h);
  _flippedImageCache.set(img, canvas);
  return canvas;
}

// Canonical body-sprite tint path. renderProfile, procedural hands, rocks, and
// cliffs all call this same helper so species tint-mode selection and per-pixel
// recoloring cannot diverge between 2D character art and 3D surface textures.
function bodySpriteTintForColor(color, speciesId, slot = 'A') {
  const referenceHex = _dyeReferenceHexForSlot(slot, speciesId);
  return shadeFillTintForBodyColor(color, referenceHex);
}

function getBodyTintedCanvas(img, sourceKey, color, speciesId = '', slot = 'A') {
  return _imageForTint(img, sourceKey, bodySpriteTintForColor(color, speciesId, slot));
}

// Same-style texture PNGs (wavy_surface/carved_smooth) are authored as complete
// opaque swatches rather than cutout body sprites. Their luminance histogram is
// much narrower: wavy_surface is roughly 0.55..0.73, while a real body sprite
// reaches from black outlines through ~0.71 highlights. Feeding the swatches
// directly into shadeFill therefore makes the texture almost flat, and makes
// carved_smooth much darker than its requested target color. Normalize only
// these surface PNGs into the body's tonal envelope BEFORE the exact same body
// tint stage. The body sprites themselves are untouched.
const _AUTHORED_SURFACE_TONE_CACHE = new PortraitPixelCache(4 * 1024 * 1024);
// Small bounded caches shared by temporary NPC portrait canvases and persistent player/dialogue canvases.
const _BEARD_HOOD_RESULT_CACHE = new PortraitPixelCache(8 * 1024 * 1024, 32); // Two 200x200 negotiated layers per entry.
const _BEARD_HOOD_SOURCE_CACHE = new PortraitPixelCache(4 * 1024 * 1024, 24); // Pristine beard ImageData, never mutated by negotiation.
const _BEARD_HOOD_CLOTH_CACHE = new PortraitPixelCache(4 * 1024 * 1024, 24); // Immutable unwarped hood readbacks shared across beard combinations.
const _BEARD_HOOD_IMAGE_IDS = new WeakMap(); // Identifies decoded canonical images without keeping them alive.
let _beardHoodNextImageId = 0;
const _beardHoodPerf = { hits:0, misses:0, beardReadHits:0, beardReads:0, hoodReadHits:0, clothReadHits:0, clothReads:0, bypasses:0 };
function beardHoodIdentity(value) {
  let id = _BEARD_HOOD_IMAGE_IDS.get(value);
  if (!id) { id = ++_beardHoodNextImageId; _BEARD_HOOD_IMAGE_IDS.set(value,id); }
  return id;
}
function beardHoodLayerKey(layers, imgMap, resolveXform, prepared) {
  const parts = [PORTRAIT_CW,PORTRAIT_CH,PORTRAIT_L]; // Authoring can change logical dimensions and layer size.
  for (const entry of layers) {
    const layer = entry.layer;
    const image = imgMap.get(layer.url);
    if (layer.pixelDye || !(image instanceof Image) || !image.complete || !image.naturalWidth || !image.naturalHeight) return null;
    const tint = entry.tint || entry.filter;
    const options = tint?.mode === 'shadeFill' || tint?.mode === 'hueSatFill' ? (tint.options || getPortraitTintingConfig()) : null;
    if (options && !options.cacheEnabled) return null; // Authoring tools may deliberately request a fresh tint.
    const xform = resolveXform(layer);
    if (![xform.ax,xform.ay,xform.sx,xform.sy].every(Number.isFinite)) return null;
    // Resolve each immutable tint once and draw that exact object. Even a
    // tint-cache eviction during another layer's preparation cannot make
    // the key describe different pixels than the actual source draw.
    const tinted = _imageForTint(image,layer.url,tint);
    prepared.set(entry,{image:tinted,xform});
    parts.push([beardHoodIdentity(image),beardHoodIdentity(tinted),image.currentSrc||image.src,
      image.naturalWidth,image.naturalHeight,layer.url,xform]);
  }
  return JSON.stringify(parts);
}
function beardHoodReadContext(scratch) {
  // The FIRST getContext call chooses backing-store policy. Request the CPU
  // surface before clear/draw/stretch, not only when negotiation reads pixels.
  if (scratch.width !== PORTRAIT_CW) scratch.width = PORTRAIT_CW;
  if (scratch.height !== PORTRAIT_CH) scratch.height = PORTRAIT_CH;
  return scratch.getContext('2d',{willReadFrequently:true});
}
window.__portraitPixelCacheDebug = () => ({
  images: IMG_CACHE.snapshot(), hueSat: _HUESAT_FILL_CACHE.snapshot(),
  shade: _SHADE_FILL_CACHE.snapshot(), surfaceTone: _AUTHORED_SURFACE_TONE_CACHE.snapshot(),
  imageLoads: { ...portraitImageLoadDebug },
  beardHood: { ..._beardHoodPerf, negotiated: _BEARD_HOOD_RESULT_CACHE.snapshot(), pristine: _BEARD_HOOD_SOURCE_CACHE.snapshot(), pristineCloth: _BEARD_HOOD_CLOTH_CACHE.snapshot() },
});
function _surfaceToneConfig() {
  const cfg = window.SCRATCHBONES_CONFIG?.game?.portrait?.tinting || {};
  return {
    sourceLowPercentile: Number.isFinite(Number(cfg.surfaceSourceLowPercentile)) ? Number(cfg.surfaceSourceLowPercentile) : 0.10,
    sourceHighPercentile: Number.isFinite(Number(cfg.surfaceSourceHighPercentile)) ? Number(cfg.surfaceSourceHighPercentile) : 0.90,
    targetLow: Number.isFinite(Number(cfg.surfaceToneLow)) ? Number(cfg.surfaceToneLow) : 0.22,
    targetHigh: Number.isFinite(Number(cfg.surfaceToneHigh)) ? Number(cfg.surfaceToneHigh) : 0.88,
  };
}

function normalizeAuthoredSurfacePngTone(img, sourceKey) {
  if (!img) return img;
  const tintOptions = getPortraitTintingConfig();
  const tone = _surfaceToneConfig();
  const cacheKey = [
    sourceKey || img.currentSrc || img.src || 'inline-surface',
    tone.sourceLowPercentile, tone.sourceHighPercentile,
    tone.targetLow, tone.targetHigh,
    tintOptions.outlineThreshold,
  ].join('|');
  if (_AUTHORED_SURFACE_TONE_CACHE.has(cacheKey)) return _AUTHORED_SURFACE_TONE_CACHE.get(cacheKey);

  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  if (!width || !height) return img;
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, width, height);
  const imageData = ctx.getImageData(0, 0, width, height);
  const data = imageData.data;
  const luminances = [];
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] <= 8) continue;
    const lum = relativeLuminance(data[i], data[i + 1], data[i + 2]);
    if (lum > tintOptions.outlineThreshold) luminances.push(lum);
  }
  if (luminances.length < 8) return img;
  luminances.sort((a, b) => a - b);
  const percentile = q => luminances[Math.max(0, Math.min(luminances.length - 1, Math.round((luminances.length - 1) * q)))];
  const sourceLow = percentile(Math.max(0, Math.min(1, tone.sourceLowPercentile)));
  const sourceHigh = percentile(Math.max(0, Math.min(1, tone.sourceHighPercentile)));
  const sourceSpan = sourceHigh - sourceLow;
  if (!(sourceSpan > 0.015)) return img;

  const targetLow = Math.max(tintOptions.outlineThreshold + 0.01, Math.min(0.95, tone.targetLow));
  const targetHigh = Math.max(targetLow + 0.02, Math.min(1, tone.targetHigh));
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const lum = relativeLuminance(r, g, b);
    // Preserve authored near-black outlines exactly, matching the body tint
    // pipeline's own outline-preservation rule.
    if (tintOptions.preserveNearBlackOutlines && lum <= tintOptions.outlineThreshold) continue;
    const t = Math.max(0, Math.min(1, (lum - sourceLow) / sourceSpan));
    const targetLum = targetLow + (targetHigh - targetLow) * t;
    const scale = targetLum / Math.max(0.0001, lum);
    data[i] = clampByte(r * scale);
    data[i + 1] = clampByte(g * scale);
    data[i + 2] = clampByte(b * scale);
  }
  ctx.putImageData(imageData, 0, 0);
  _AUTHORED_SURFACE_TONE_CACHE.set(cacheKey, canvas);
  return canvas;
}

function getSurfaceTintedCanvas(img, sourceKey, color, speciesId = '', slot = 'A') {
  // Use the authored PNG's own luminance directly, exactly like ordinary body
  // sprite art. The previous 0.22->0.88 surface remap was a workaround for a
  // problem that turned out to be the CORS-tainted flat fallback instead.
  return _imageForTint(img, sourceKey, bodySpriteTintForColor(color, speciesId, slot));
}

// Canonical authored-PNG appearance path. Character body sprites, the final
// avatar plane, and same-style 3D surface PNGs all go through this one API:
// source PNG -> body-style recolor canvas -> CanvasTexture -> MeshBasicMaterial.
function configureSpritePngTexture(THREE, texture, debugName) {
  if (!texture) return texture;
  if (debugName) texture.name = debugName;
  // Keep the exact color-management behavior used by the assembled character
  // sprite texture. Do not give same-style surface PNGs a separate encoding path.
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

function makeSpritePngCanvasTexture(THREE, imageOrCanvas, debugName) {
  return configureSpritePngTexture(THREE, new THREE.CanvasTexture(imageOrCanvas), debugName);
}

function spritePngAlphaTest() {
  return window.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar?.alphaTest ?? 0.001;
}

function spritePngMaskAlphaTest() {
  const configured = Number(window.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar?.maskAlphaTest);
  return Number.isFinite(configured) && configured > 0 ? Math.min(1, configured) : 0.35;
}

function spritePngMaterialOptions(THREE, texture, debugName, overrides = {}) {
  const options = Object.assign({
    name: debugName,
    map: texture || null,
    transparent: true,
    alphaTest: spritePngAlphaTest(),
    side: THREE.FrontSide,
    depthTest: true,
    depthWrite: true,
    opacity: 1,
  }, overrides);
  // The same fragments supply both color and depth in a normal sprite draw.
  // Faint PNG fringe must not stamp a much wider silhouette over other planes.
  // Depth-disabled translucent effects keep their original soft-edge cutoff.
  if (options.transparent && options.depthWrite && options.map) {
    options.alphaTest = Math.max(Number(options.alphaTest) || 0, spritePngMaskAlphaTest());
  }
  return options;
}

// Solid-depth black ink should be solid in color too, without changing
// silhouette coverage, transparent draw order or deliberately soft effects.
function installSpritePngInkCoverage(material, cutoff) {
  const coverage = cutoff.toFixed(6); // Same solid-coverage cutoff as PNG depth replays.
  const previousCompile = material.onBeforeCompile;
  const previousKey = material.customProgramCacheKey;
  material.onBeforeCompile = function spriteInkCompile(shader, renderer) {
    previousCompile?.call(this, shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace('#include <alphatest_fragment>', `
      #include <alphatest_fragment>
      #if defined(USE_MAP) && !defined(USE_ALPHAMAP)
        // The original alpha test still rejects empty pixels first.
        if (opacity >= 0.999 && diffuseColor.a >= ${coverage}
            && max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b)) <= 0.025) {
          diffuseColor.a = 1.0;
        }
      #endif
    `);
  };
  material.customProgramCacheKey = function spriteInkKey() {
    return 'hobunji-sprite-ink-' + coverage + '|' + (previousKey?.call(this) || '');
  };
  // WebGPURenderer: the same rule after the node material's alpha test (js/node-material-ports.js).
  window.HobunjiNodePorts?.extend(material, 'setupDiffuseColor', 'sprite-ink:' + coverage, function spriteInkNode(builder, base) {
    const result = base();
    if (!this.map || this.alphaMap) return result; // USE_MAP && !USE_ALPHAMAP
    const { If, max, diffuseColor, materialOpacity } = window.THREE.TSL;
    If(materialOpacity.greaterThanEqual(0.999).and(diffuseColor.a.greaterThanEqual(cutoff))
      .and(max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b)).lessThanEqual(0.025)), () => { diffuseColor.a.assign(1); });
    return result;
  });
  const baseClone = material.clone; // Three.js Material.copy drops shader callbacks.
  if (typeof baseClone === 'function') {
    material.clone = function spriteInkClone() {
      return installSpritePngInkCoverage(baseClone.call(this), cutoff);
    };
  }
  return material;
}

function makeSpritePngUnlitMaterial(THREE, texture, debugName, overrides = {}) {
  const options = spritePngMaterialOptions(THREE, texture, debugName, overrides);
  const material = new THREE.MeshBasicMaterial(options);
  // Keep UI, glows, alpha maps and explicitly translucent effects unchanged.
  if (options.map && options.transparent && options.depthWrite && options.opacity === 1 && !options.alphaMap) {
    installSpritePngInkCoverage(material, spritePngMaskAlphaTest());
  }
  return material;
}

// Carvings retain the authored stroke but darken only a thinner core inside it.
function carveSpritePngCanvas(canvas, coreCanvas = null, options = {}) {
  const ctx = canvas.getContext('2d'), image = ctx.getImageData(0, 0, canvas.width, canvas.height); // Original coverage defines the full authored stroke.
  const strokeOpacity = Number.isFinite(options.strokeOpacity) ? Math.max(0,Math.min(1,options.strokeOpacity)) : .65, coreOpacity = Number.isFinite(options.coreOpacity) ? Math.max(strokeOpacity,Math.min(1,options.coreOpacity)) : .95; // Furniture supplies final opacities; sign callers retain their existing material opacity.
  let corePixels=0,strokePixels=0; // Preview diagnostics distinguish an absent core from a subtle contrast difference.
  const alpha = new Uint8Array(canvas.width * canvas.height); // Immutable coverage supports sign-text erosion without expanding onto the backing surface.
  for (let p = 0; p < alpha.length; p++) alpha[p] = image.data[p * 4 + 3];
  const core = coreCanvas?.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data; // Motifs supply the canonical source-space thinning pass; text uses a two-pixel inset.
  for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
    const p = y * canvas.width + x, i = p * 4; // Dark basins lie inside the original stroke, with softer restored edge pixels.
    if (!alpha[p]) continue;
    let coverage = core ? core[i+3] / 255 : 1; // Preserve anti-aliasing of the separately thinned motif core.
    if (!core) for(let oy=-2;oy<=2;oy++)for(let ox=-2;ox<=2;ox++) {
      if(ox*ox+oy*oy>4)continue;
      const nx=x+ox,ny=y+oy; // Canvas clipping is not a motif boundary; only actual transparent pixels thin the text.
      if(nx>=0&&ny>=0&&nx<canvas.width&&ny<canvas.height)coverage=Math.min(coverage,alpha[ny*canvas.width+nx]/Math.max(1,alpha[p]));
    }
    image.data[i] = 20; image.data[i + 1] = 16; image.data[i + 2] = 12;
    image.data[i + 3] = Math.round(alpha[p] * (strokeOpacity + (coreOpacity-strokeOpacity) * coverage));
    if(coverage>.5)corePixels++;else strokePixels++;
  }
  ctx.putImageData(image, 0, 0);
  canvas.engravingDiagnostics={strokeOpacity,coreOpacity,corePixels,strokePixels}; // Read only on completed composition, never from a permanent frame loop.
  return canvas;
}

window.HobunjiSpritePngSurface = {
  tintForBodyColor: bodySpriteTintForColor,
  tintBodyCanvas: getBodyTintedCanvas,
  normalizeSurfaceTone: normalizeAuthoredSurfacePngTone,
  tintSurfaceCanvas: getSurfaceTintedCanvas,
  configureTexture: configureSpritePngTexture,
  carveCanvas: carveSpritePngCanvas,
  makeCanvasTexture: makeSpritePngCanvasTexture,
  materialOptions: spritePngMaterialOptions,
  makeMaterial: makeSpritePngUnlitMaterial,
  alphaTest: spritePngAlphaTest,
  maskAlphaTest: spritePngMaskAlphaTest,
};

// Legacy direct exports remain for editors and older consumers.
window.bodySpriteTintForColor = bodySpriteTintForColor;
window.getBodyTintedCanvas = getBodyTintedCanvas;

// ── Canvas helpers ─────────────────────────────────────────

// Draw rectangle of a whole layer image. Normally the image IS the standard
// layer canvas (e.g. 234x173 headwear). An optional xform.frame {x, y, width,
// height} says where that standard canvas sits inside a larger, padded PNG --
// hats whose brims reach past the standard canvas -- so the frame keeps the
// usual size/position and the padding simply extends around it.
function _portraitLayerDrawRect(img, xform) {
  const { ax, ay, sx, sy } = xform;
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  const frame = _validLayerFrame(xform.frame, iw, ih);
  const fw = frame ? frame.width : iw, fh = frame ? frame.height : ih;
  const h  = PORTRAIT_L * sy;
  const w  = (fw / fh) * PORTRAIT_L * Math.abs(sx);
  const cx = PORTRAIT_CW / 2 + ay * PORTRAIT_L;
  const cy = PORTRAIT_CH / 2 - ax * PORTRAIT_L;
  if (!frame) return { x: cx - w / 2, y: cy - h / 2, w, h };
  const kx = w / fw, ky = h / fh;
  const fx = sx < 0 ? iw - frame.x - frame.width : frame.x; // Pre-flipped behind layers mirror the padding too.
  return { x: cx - w / 2 - fx * kx, y: cy - h / 2 - frame.y * ky, w: iw * kx, h: ih * ky };
}

function _validLayerFrame(frame, iw, ih) {
  if (!frame || typeof frame !== 'object') return null;
  const x = Number(frame.x), y = Number(frame.y), width = Number(frame.width), height = Number(frame.height);
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  if (iw && ih && (x < 0 || y < 0 || x + width > iw + 0.5 || y + height > ih + 0.5)) return null; // A frame must lie inside its PNG.
  return { x, y, width, height };
}

function drawPortraitLayer(ctx, img, xform, tint, sourceKey, imageForTint = _imageForTint) {
  const { sx } = xform;
  const { x: rx, y: ry, w, h } = _portraitLayerDrawRect(img, xform);
  ctx.save();
  // A negative sx (a behind-view layer pre-flipped to cancel the later
  // whole-canvas mirror; see _cloneBehindLayer) is handled by pre-flipping the
  // pixel content via _getFlippedImage, not a canvas transform -- see its
  // comment for why a translate+scale here breaks as soon as a caller further
  // down (e.g. the mesh-warp path) needs matching source coordinates.
  let drawImg = imageForTint(img, sourceKey, tint);
  if (sx < 0) drawImg = _getFlippedImage(drawImg);
  ctx.filter = 'none';
  ctx.drawImage(drawImg, rx, ry, w, h);
  ctx.restore();
}

// ── Mesh-deformation warp helpers ─────────────────────────
// Adapted from docs/tools/mesh-deformation-author/index.html.
// Renders one triangle of a mesh-deformed image using an affine
// transform that maps the source (neutral) triangle → destination
// (deformed) triangle. cssFilter must be applied by the caller
// before this function via ctx.save / ctx.filter.

function _drawPortraitLayerTriangle(ctx, img, imgX, imgY, imgW, imgH, s0, s1, s2, d0, d1, d2) {
  const [sx0, sy0] = s0, [sx1, sy1] = s1, [sx2, sy2] = s2;
  const [dx0, dy0] = d0, [dx1, dy1] = d1, [dx2, dy2] = d2;
  const det = sx0 * (sy1 - sy2) + sx1 * (sy2 - sy0) + sx2 * (sy0 - sy1);
  if (Math.abs(det) < 1e-10) return;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(dx0, dy0); ctx.lineTo(dx1, dy1); ctx.lineTo(dx2, dy2);
  ctx.closePath();
  ctx.clip();
  const m_a = (dx0 * (sy1 - sy2) + dx1 * (sy2 - sy0) + dx2 * (sy0 - sy1)) / det;
  const m_b = (dy0 * (sy1 - sy2) + dy1 * (sy2 - sy0) + dy2 * (sy0 - sy1)) / det;
  const m_c = (sx0 * (dx1 - dx2) + sx1 * (dx2 - dx0) + sx2 * (dx0 - dx1)) / det;
  const m_d = (sx0 * (dy1 - dy2) + sx1 * (dy2 - dy0) + sx2 * (dy0 - dy1)) / det;
  const m_e = (dx0 * (sx1 * sy2 - sx2 * sy1) + dx1 * (sx2 * sy0 - sx0 * sy2) + dx2 * (sx0 * sy1 - sx1 * sy0)) / det;
  const m_f = (dy0 * (sx1 * sy2 - sx2 * sy1) + dy1 * (sx2 * sy0 - sx0 * sy2) + dy2 * (sx0 * sy1 - sx1 * sy0)) / det;
  ctx.transform(m_a, m_b, m_c, m_d, m_e, m_f); // Compose with the canvas's existing logical-to-device scale and padding.
  ctx.drawImage(img, imgX, imgY, imgW, imgH);
  ctx.restore();
}

/**
 * Draw a portrait layer warped by a mesh.
 * neutralPts / deformedPts: normalized [0..1] control point arrays (same format
 * as BreathingComposer / mesh-deformation-author JSON).
 * The outer ctx.save() / ctx.filter setup is the caller's responsibility so that
 * CSS filters compose correctly with existing canvas state.
 */
function _drawPortraitLayerWarped(ctx, img, layerX, layerY, layerW, layerH, neutralPts, deformedPts, gridCols, gridRows, rearMirrored = false) {
  // Reflect both source and destination triangles, including their diagonal, in rear canvas space.
  const toCanvas = (pt) => [layerX + (rearMirrored ? 1 - pt[0] : pt[0]) * layerW, layerY + pt[1] * layerH];
  for (let r = 0; r < gridRows - 1; r++) {
    for (let c = 0; c < gridCols - 1; c++) {
      const i00 = r * gridCols + c,      i10 = r * gridCols + c + 1;
      const i01 = (r + 1) * gridCols + c, i11 = (r + 1) * gridCols + c + 1;
      const s00 = toCanvas(neutralPts[i00]), s10 = toCanvas(neutralPts[i10]);
      const s01 = toCanvas(neutralPts[i01]), s11 = toCanvas(neutralPts[i11]);
      const d00 = toCanvas(deformedPts[i00]), d10 = toCanvas(deformedPts[i10]);
      const d01 = toCanvas(deformedPts[i01]), d11 = toCanvas(deformedPts[i11]);
      _drawPortraitLayerTriangle(ctx, img, layerX, layerY, layerW, layerH, s00, s10, s01, d00, d10, d01);
      _drawPortraitLayerTriangle(ctx, img, layerX, layerY, layerW, layerH, s10, s11, s01, d10, d11, d01);
    }
  }
}

// Memoised neutral grid cache — avoids rebuilding the same array on every frame.
const _neutralGridCache = new Map();
function _buildNeutralGrid(cols, rows) {
  const key = `${cols}x${rows}`;
  let pts = _neutralGridCache.get(key);
  if (pts) return pts;
  pts = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      pts.push([cols > 1 ? c / (cols - 1) : 0.5, rows > 1 ? r / (rows - 1) : 0.5]);
  _neutralGridCache.set(key, pts);
  return pts;
}

/**
 * Draw a portrait layer with optional mesh-deformation breathing warp.
 * seatId: identifies which seat this portrait belongs to, used to scope emote overlays.
 * Falls back to a plain drawImage when the composer has no data for this portrait.
 */
/**
 * staticDeform (optional): array of 24 [dx, dy] offset pairs (one per 4×6 grid point,
 * in normalised body-layer space). Applied additively on top of the breathing animation
 * (or on top of the neutral grid when no breathing composer is present).
 */
function drawPortraitLayerWarped(ctx, img, xform, tint, breathingComposer, speciesId, gender, nowMs, phaseOffsetMs, seatId, staticDeform, sourceKey, imageForTint = _imageForTint, preparedBreathing = null) {
  const { sx } = xform;
  const { x: layerX, y: layerY, w, h } = _portraitLayerDrawRect(img, xform); // Padded big-hat PNGs: see _portraitLayerDrawRect.
  // See drawPortraitLayer's identical pre-flip: a negative sx (a behind-view
  // layer pre-flipped in _cloneBehindLayer) is handled by flipping the pixel
  // content itself via _getFlippedImage, not a canvas transform -- a transform
  // here would have to be coordinated with every mesh triangle's source
  // and destination coordinates. This path is the one hood/overwear/torso layers
  // actually take (they're drawn via drawBreathingLayers, not drawEmoteLayers),
  // so it needs the same fix.
  let drawImg = imageForTint(img, sourceKey, tint);
  if (sx < 0) drawImg = _getFlippedImage(drawImg);

  const breathingPts = preparedBreathing ? preparedBreathing.points : breathingComposer?.getInterpolatedPoints(speciesId, gender, nowMs, phaseOffsetMs, seatId);
  if (!breathingPts && !staticDeform) {
    ctx.save();
    ctx.filter = 'none';
    ctx.drawImage(drawImg, layerX, layerY, w, h);
    ctx.restore();
    return;
  }

  const anim = breathingPts ? (preparedBreathing ? preparedBreathing.anim : breathingComposer.getAnimData(speciesId, gender)) : null;
  const gridCols = anim?.gridCols ?? 4;
  const gridRows = anim?.gridRows ?? 6;
  const neutralPts = _buildNeutralGrid(gridCols, gridRows);

  // Apply static permanent deform additively on top of breathing (or neutral).
  // staticDeform is always a 24-element (4×6) array matching the breathing grid.
  // The length check guards against stale data from a differently-sized grid.
  let finalPts = breathingPts || neutralPts;
  if (staticDeform && staticDeform.length === finalPts.length) {
    finalPts = finalPts.map((p, i) => [
      p[0] + (staticDeform[i]?.[0] ?? 0),
      p[1] + (staticDeform[i]?.[1] ?? 0),
    ]);
  }

  ctx.save();
  ctx.filter = 'none';
  _drawPortraitLayerWarped(ctx, drawImg, layerX, layerY, w, h, neutralPts, finalPts, gridCols, gridRows, xform.rearMirrored === true);
  ctx.restore();
}

// The full-portrait cloud opacity mask has been removed. Species keep their
// portraitOpacityMaskLayer only as the source shape for the arm-only hard cut
// in js/portrait-arm-cloud-mask.js, which loads that image itself.


function getPortraitLayeringConfig() {
  const layering = window.SCRATCHBONES_CONFIG?.game?.portrait?.layering || {};
  return {
    hatUnderHoodTag: layering.hatUnderHoodTag || null,
    eyeAccessoryAboveUnderHoodHatTag: layering.eyeAccessoryAboveUnderHoodHatTag || null,
    hoodHidesFacialHairTag: layering.hoodHidesFacialHairTag || null,
    hoodShowsFrontHairTag: layering.hoodShowsFrontHairTag || null,
  };
}

function hasPortraitTag(option, tag) {
  if (!option || !tag) return false;
  return Array.isArray(option.tags) && option.tags.includes(tag);
}

function hatLayersUnderHood(hat, hood) {
  const { hatUnderHoodTag } = getPortraitLayeringConfig();
  return hat?.hoodLayering === 'under' || hasPortraitTag(hat, hatUnderHoodTag)
    || _triggeredWornOverrides(hat, { hood }).some(rule => rule.hoodLayering === 'under'); // Only tucked in while that hood is worn.
}

// Face-covering hoods (e.g. a facewrap) hide facial hair entirely rather than
// just layering over it, since the beard sprite would otherwise poke out past
// the wrap's edges. Fine hoods leave facial hair visible, so this is opt-in
// per cosmetic via a tag rather than tied to "any hood equipped" like the
// existing hairFront/hairSide hiding below.
function hoodHidesFacialHair(hood) {
  const { hoodHidesFacialHairTag } = getPortraitLayeringConfig();
  return hasPortraitTag(hood, hoodHidesFacialHairTag);
}

// Front hair is occluded by actual worn hats, not removed from the profile.
function hatHidesFrontHair(hat, fighter) {
  if (!hat || hat.id === 'none') return false;
  const preservesFrontHair = [hat.id, hat.originalId].some(id => {
    const key = String(id || '').split('::').pop().toLowerCase(); // Canonical cosmetic ID, including decorated equipment.
    return /headband|circlet/.test(key) || key === 'five_blossom_crown';
  });
  return !preservesFrontHair && resolveOptionLayers(hat, fighter).length > 0;
}

// Oliphanti hoods redraw the wearer's trunk over the hood cloth, which would also cover a tang tucked under the hood.
// Headwear layers marked overHoodAnatomy repeat just that tang on top of the redrawn trunk; they draw in no other case.
function hoodRedrawsAnatomy(hood, fighter) {
  return resolveOptionLayers(hood, fighter).some(layer => layer?.layerRole === 'exposedSkin');
}

function eyeAccessoryLayersAboveUnderHoodHat(eyes, hat, hood) {
  if (!hatLayersUnderHood(hat, hood)) return false;
  const { eyeAccessoryAboveUnderHoodHatTag } = getPortraitLayeringConfig();
  return hasPortraitTag(eyes, eyeAccessoryAboveUnderHoodHatTag);
}

// Role of one cosmetic hood layer inside the crafted fur-hood stack
// (FurHoodLeatherworking.orderLayersForView). Exposed wearer anatomy
// (mashtzarr ear/tusk/trunk) keeps its authored side of the trim instead of
// being sorted in with the hood fabric under the animal pieces.
function furHoodStackRole(layer, index, layers) {
  if (layer?.layerRole === 'exposed' || layer?.layerRole === 'exposedSkin') {
    const trimIndex = layers.findIndex(other => other?.paletteColorKey === 'B' && other?.layerRole !== 'exposed' && other?.layerRole !== 'exposedSkin');
    return trimIndex >= 0 && index < trimIndex ? 'exposedUnderTrim' : 'exposed';
  }
  return layer?.paletteColorKey === 'B' ? 'trim' : 'base';
}

function furHoodProfileLayers(profile) {
  const descriptors = profile?.bodyColors?.__hobunjiWovenClothing; // Item-specific decoration metadata shared by saved player and NPC portrait builders.
  const furHood = Array.isArray(descriptors) ? descriptors.find(item => item?.slot === 'hood' && item?.furHood)?.furHood : null;
  return (window.FurHoodLeatherworking?.specialPartsFor?.(furHood, profile?.fighter?.speciesId, profile?.fighter?.gender) || []).map(layer => ({
    ...layer, url: portraitRelPath('./' + layer.url), behindUrl: portraitRelPath('./' + layer.url), // Species pieces stay on both planes; explicit same-art rear URL prevents generic hood replacement/hiding.
  }));
}

function getProfileSpriteXforms(profile) {
  if (!profile) return [];
  const { fighter, hair, hairFront, hairBack, hairSide, hairSideL, hood, mask, eyes, facialHair, pauldron, hat, torsoCosmetic, armCosmetic } = profile;
  const resolvedFighter = resolvePortraitFighter(fighter) || fighter;
  const opacityMaskLayer = resolvedFighter?.opacityMaskLayer || fighter?.opacityMaskLayer || null;
  const headUrl = resolvedFighter?.headUrl || fighter?.headUrl;
  const bodyLayerSource = resolvedFighter?.bodyLayers || fighter?.bodyLayers || [];
  const urLayerSource = resolvedFighter?.urLayers || fighter?.urLayers || [];
  const resolveLayerXform = (layer) => layer?.xformPreset
    ? getPortraitXformPreset(layer.xformPreset)
    : {
      ax: layer?.ax ?? 0,
      ay: layer?.ay ?? 0,
      sx: layer?.sx ?? 1,
      sy: layer?.sy ?? 1,
    };
  const toRecord = (part, layer, extra = {}) => ({
    part,
    url: layer?.url || null,
    xform: resolveLayerXform(layer),
    ...extra,
  });
  const records = [];
  const hatIsUnderHood = hatLayersUnderHood(hat, hood);
  const eyesLayerAboveUnderHoodHat = eyeAccessoryLayersAboveUnderHoodHat(eyes, hat, hood);
  const pushGroupRecords = (group, layerFilter = null) => {
    if (!group) return;
    const groupLayers = resolveOptionLayers(group, resolvedFighter);
    for (const layer of groupLayers) {
      if (layer.overHoodAnatomy && !layerFilter) continue; // Recorded after the hood below.
      if (layerFilter && !layerFilter(layer)) continue;
      records.push(toRecord('cosmetic', layer, { group: group.id || null, hairSlot: group.hairSlot || null, pos: layer.pos || 'front' }));
    }
  };
  if (hairFront !== undefined) {
    // Pre-arm back layers: back hairstyle then hat back sprite
    for (const group of [hairBack, hat]) {
      if (!group) continue;
      for (const layer of resolveOptionLayers(group, resolvedFighter)) {
        if (layer.pos === 'back') records.push(toRecord('cosmetic', layer, { group: group.id || null, hairSlot: group.hairSlot || null, pos: 'back' }));
      }
    }
  }
  // Body layers (arms, torso)
  for (const layer of bodyLayerSource) records.push(toRecord('body', layer, { pos: layer.pos || 'back', id: layer.id || null }));
  // Clothing and overwear
  for (const group of [torsoCosmetic, armCosmetic]) {
    if (!group) continue;
    const groupLayers = resolveOptionLayers(group, resolvedFighter);
    if (!groupLayers.length) continue;
    for (const layer of groupLayers) {
      records.push(toRecord('bodyCosmetic', layer, { group: group.id || null, pos: layer.pos || 'front' }));
    }
  }
  if (hairFront !== undefined) {
    // Only structural hood back layers belong behind the skull. Species "-back" PNGs belong in the front hood stack, despite the filename.
    pushGroupRecords(hairSideL);
    pushGroupRecords(hood, layer => layer.pos === 'back');
    // Head
    if (headUrl) records.push({ part: 'head', url: headUrl, xform: getPortraitXformPreset('B') });
    // Facial hair and standard eyes after head, before ur-head. Tagged eye accessories
    // draw after the head overlays when an under-hood hat is worn, still beneath that hat.
    pushGroupRecords(facialHair);
    if (!eyesLayerAboveUnderHoodHat) pushGroupRecords(eyes);
    // Ur-head overlays
    for (const layer of urLayerSource) {
      records.push({ part: 'headOverlay', url: layer.url || null, renderOrder: layer.renderOrder || 'normal', xform: getPortraitXformPreset('B') });
    }
    // Front hairstyle, right side hairstyle
    if (!hatHidesFrontHair(hat, resolvedFighter)) pushGroupRecords(hairFront);
    pushGroupRecords(hairSide);
    // Hat (under hood), hood, pauldron, hat (over hood)
    if (eyesLayerAboveUnderHoodHat) pushGroupRecords(eyes);
    if (hatIsUnderHood) pushGroupRecords(hat);
    pushGroupRecords(mask);
    const hoodFront = resolveOptionLayers(hood, resolvedFighter).filter(layer => layer.pos !== 'back'); // Keep the exact wearer-fit hood sprite and transforms.
    const furPieces = furHoodProfileLayers(profile); // Both front/back-named animal pieces are visible in the hood stack.
    if(profile?.bodyColors?.__hobunjiWovenClothing?.some(item=>item?.slot==='hood' && item?.furHood)){
      const stack=[...hoodFront.map((layer,index)=>({role:furHoodStackRole(layer,index,hoodFront),layer})),
        ...furPieces.map(layer=>({role:layer.role,layer}))]; // Match the rendered front plane's exact layer order.
      for(const entry of window.FurHoodLeatherworking?.orderLayersForView?.(stack,'front')||stack)
        records.push(toRecord('cosmetic',entry.layer,{group:hood?.id||null,pos:'front'}));
    }else for(const layer of hoodFront)records.push(toRecord('cosmetic',layer,{group:hood?.id||null,pos:'front'}));
    if (hoodRedrawsAnatomy(hood, resolvedFighter)) pushGroupRecords(hat, layer => layer.overHoodAnatomy);
    pushGroupRecords(pauldron);
    if (!hatIsUnderHood) pushGroupRecords(hat);
  } else {
    const legacyGroups = [hair, eyes, facialHair, hat];
    for (const group of legacyGroups) {
      if (!group) continue;
      const groupLayers = resolveOptionLayers(group, resolvedFighter);
      if (!groupLayers.length) continue;
      for (const layer of groupLayers) {
        records.push(toRecord('cosmetic', layer, { group: group.id || null, hairSlot: group.hairSlot || null, pos: layer.pos || 'front' }));
      }
    }
    if (headUrl) records.push({ part: 'head', url: headUrl, xform: getPortraitXformPreset('B') });
    for (const layer of urLayerSource) {
      records.push({ part: 'headOverlay', url: layer.url || null, renderOrder: layer.renderOrder || 'normal', xform: getPortraitXformPreset('B') });
    }
  }
  if (opacityMaskLayer?.url) records.push(toRecord('opacityMask', opacityMaskLayer));
  return records;
}

// ── Mouth expression helpers ───────────────────────────────

const _MOUTH_SPECIES_MAP = {
  'mao-ao':   { sprite: 'mao-ao',   gendered: true,  masked: false },
  'mao_ao':   { sprite: 'mao-ao',   gendered: true,  masked: false },
  'engh-sho': { sprite: 'engh',     gendered: true,  masked: false },
  'engh_sho': { sprite: 'engh',     gendered: true,  masked: false },
  'tletingan':{ sprite: 'tletingan',gendered: true,   masked: false },
  'longoran': { sprite: 'tletingan',gendered: true,   masked: false }, // Same expression sprite family, before any runtime alias wraps direct lookups.
  'kenkari':   { sprite: 'kenkari',   gendered: false, masked: true  },
  'rakakoan':  { sprite: 'kenkari',   gendered: false, masked: true  },
  'mammakhbuur': { sprite: 'mashtz', gendered: true, masked: true },
  'mashtzarr': { sprite: 'mashtz',    gendered: true,  masked: true  },
};

const _BEARD_BELOW_HEAD_SPECIES = new Set(['mashtzarr', 'mammakhbuur']);

/**
 * Returns the relative path to the mouth expression sprite, or null.
 * All known species have a neutral sprite and it is always returned so the
 * default resting mouth renders consistently for every portrait.
 * Kenkari (masked) additionally uses the neutral sprite as a punch-out mask.
 */
function _getMouthSpriteUrl(expression, speciesId, gender) {
  const sid = String(speciesId || '').toLowerCase().replace(/_/g, '-');
  const mapping = _MOUTH_SPECIES_MAP[sid] || _MOUTH_SPECIES_MAP[String(speciesId || '').toLowerCase()];
  if (!mapping) return null;
  const expr = String(expression || 'neutral');
  const suffix = mapping.gendered
    ? '_' + (String(gender || '').toLowerCase() === 'female' ? 'f' : 'm')
    : '';
  if (mapping.sprite === 'mashtz' && suffix === '_f') return null; // Female Mashtzarr and Mammakhbuur use the mouth drawn on their head sprite.
  const url = `portraitsprites/expressions/mouth/${expr}_${mapping.sprite}${suffix}.png`;
  return _knownMissingPortraitAsset(url) ? null : url; // e.g. mashtz male yap: do not generate a path known to 404.
}

function _isMouthMask(speciesId) {
  const sid = String(speciesId || '').toLowerCase().replace(/_/g, '-');
  return !!(_MOUTH_SPECIES_MAP[sid] || _MOUTH_SPECIES_MAP[String(speciesId || '').toLowerCase()])?.masked;
}

function _getMouthExpressionOpacity(expression, speciesId) {
  const opacityByExpression = window.SCRATCHBONES_CONFIG?.game?.portrait?.mouthExpressions?.opacityByExpressionAndSpecies;
  const bySpecies = opacityByExpression?.[String(expression || 'neutral').toLowerCase()];
  if (!bySpecies || typeof bySpecies !== 'object') return 1;
  const rawSpeciesId = String(speciesId || '').toLowerCase();
  const normalizedSpeciesId = rawSpeciesId.replace(/_/g, '-');
  const opacity = bySpecies[normalizedSpeciesId] ?? bySpecies[rawSpeciesId];
  const numericOpacity = Number(opacity);
  return Number.isFinite(numericOpacity) ? Math.max(0, Math.min(1, numericOpacity)) : 1;
}


function _pngPlaneBehindViewConfig() {
  return window.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar?.behindView || {};
}

function _portraitGenderKey(gender) {
  const raw = String(gender || '').toLowerCase();
  if (raw === 'm') return 'male';
  if (raw === 'f') return 'female';
  return raw;
}

function _getBehindHeadUrl(speciesId, gender) {
  const headUrls = _pngPlaneBehindViewConfig().headUrls || {};
  const normalizedSpeciesId = String(speciesId || '').toLowerCase().replace(/_/g, '-');
  const speciesMap = headUrls[normalizedSpeciesId] || headUrls[String(speciesId || '').toLowerCase()];
  if (!speciesMap) return null;
  const genderKey = _portraitGenderKey(gender);
  return speciesMap[genderKey] || speciesMap[genderKey?.[0]] || null;
}

function _textMatchesAny(text, needles) {
  const value = String(text || '').toLowerCase().replace(/_/g, '-');
  return (needles || []).some(needle => value.includes(String(needle || '').toLowerCase().replace(/_/g, '-')));
}

function _getBehindLayerUrl(layer, group, gender) {
  if (typeof layer?.behindUrl === 'string') return layer.behindUrl; // Explicit rear art wins over shared per-species replacement rules.
  const rules = _pngPlaneBehindViewConfig().layerReplacements || [];
  if (!layer || !Array.isArray(rules)) return layer?.url || null;
  const idText = [group?.id, group?.originalId].filter(Boolean).join(' ');
  for (const rule of rules) {
    if (rule.hairSlot && group?.hairSlot !== rule.hairSlot) continue;
    if (rule.idIncludes && !_textMatchesAny(idText, rule.idIncludes)) continue;
    if (rule.urlIncludes && !_textMatchesAny(layer.url, rule.urlIncludes)) continue;
    // A matched rule with no replacement URL (hide: true) means this layer has
    // no behind-view equivalent at all (e.g. a hood's face-opening trim, or a
    // facial-feature overlay that isn't visible from the back of the head) and
    // should simply not be drawn, rather than falling back to its front-view art.
    if (rule.hide) return null;
    if (rule.genderUrls) {
      const genderKey = _portraitGenderKey(gender);
      return rule.genderUrls[genderKey] || rule.genderUrls[genderKey?.[0]] || layer.url;
    }
    return rule.url || layer.url;
  }
  return layer.url;
}

// Every layer drawn into the behind canvas gets mirrored a second time when
// the whole canvas is flipped afterwards (buildTextureSet's flipX in
// png-plane-avatar.js) to build the back-facing plane texture. Left
// uncompensated that flip mirrors each layer's own silhouette relative to how
// it looks on the front -- an asymmetric hair tuft curls the wrong way, a
// knot points the wrong way, a head's own asymmetric features face the wrong
// way -- whether or not the layer got dedicated back-view art. Negating sx
// pre-flips the sprite content. Its horizontal centre (ay) must also be
// reflected about the logical canvas centre before the full-canvas mirror so
// both the pixels and their placement cancel out and
// front/back silhouettes match. This has to apply uniformly to every layer
// drawn behind -- cosmetics AND the base head/arms/torso -- or the ones that
// get it end up consistent with the front while the ones that don't (the
// head, previously) stick out as the one thing still mirrored.
// Cosmetic and body layers alike carry a fixed xformPreset:'B' (see
// _extractLayersFromParts) that resolveXform reads *instead of* the layer's
// own ax/ay/sx/sy whenever it's set, so the negated sx and ay must be baked into
// explicit ax/ay/sx/sy fields with xformPreset cleared, or it's ignored.
function _behindPortraitXform(xform) {
  // Reflect the complete horizontal transform into rear-view canvas coordinates.
  return { ...xform, ay: -xform.ay, sx: -xform.sx, rearMirrored: true };
}

function _behindFlippedLayer(layer) {
  const preset = layer.xformPreset ? getPortraitXformPreset(layer.xformPreset) : {
    ax: layer.ax ?? 0, ay: layer.ay ?? 0, sx: layer.sx ?? 1, sy: layer.sy ?? 1,
  };
  return { ...layer, xformPreset: null, ..._behindPortraitXform(preset) };
}

// The `article`'s wornOverrides rules set off by the other worn pieces. Each rule names the slot and/or id fragments
// that trigger it (minus excludeIdIncludes) and what changes: hideMaterialKind drops the article's layers of that
// material, hoodLayering:'under' tucks the rest beneath the hood, e.g. Bzabag's helm under a hood.
function _triggeredWornOverrides(article, wornBySlot) {
  return (article?.wornOverrides || []).filter(rule => Object.entries(wornBySlot).some(([slot, piece]) => {
    const ids = [piece?.id, piece?.originalId].filter(Boolean).join(' ');
    if (!piece || piece === article || !ids || piece.id === 'none') return false;
    if (rule.slot && rule.slot !== slot) return false;
    if (rule.idIncludes && !_textMatchesAny(ids, rule.idIncludes)) return false;
    return !_textMatchesAny(ids, rule.excludeIdIncludes);
  }));
}

function _hiddenMaterialKinds(article, wornBySlot) {
  return new Set(_triggeredWornOverrides(article, wornBySlot).map(rule => rule.hideMaterialKind).filter(Boolean));
}

function _isFurLinedHood(hood) {
  const hoodIds = [hood?.id, hood?.originalId].filter(Boolean).join(' '); // Includes custom loom-made instance IDs.
  return _textMatchesAny(hoodIds, ['fur-lined-hood']);
}

function _placeFurLinedTrimBehindRearHood(layers, hood) {
  if (!_isFurLinedHood(hood)) return;
  const trimIndex = layers.findIndex(({ layer }) => layer?.paletteColorKey === 'B'); // Finds fur trim in the resolved hood stack.
  if (trimIndex < 1) return;
  const [trim] = layers.splice(trimIndex, 1); // Put fur under the opaque finehood-back without changing other hood styles.
  layers.unshift(trim);
}

function _cloneBehindLayer(layer, group, gender) {
  if (!layer) return layer;
  const url = _getBehindLayerUrl(layer, group, gender);
  if (!url) return { ...layer, url };
  // A padded PNG's frame belongs to that PNG: explicit rear art carries its own, replacement art has none.
  const frame = typeof layer.behindUrl === 'string' && url === layer.behindUrl
    ? (layer.behindFrame || (url === layer.url ? layer.frame : null) || null)
    : url === layer.url ? (layer.frame || null) : null;
  return _behindFlippedLayer({ ...layer, url, frame });
}

// A layer's paletteColorKey normally selects a sub-slot of its OWN group's
// dye (e.g. a hood's "trim" role -> `${group.tintSlot}_B`). Two reserved keys
// opt out of that entirely instead of naming a sub-slot:
//  - "BODY" routes to the character's own literal body/skin tint slot 'A' --
//    used by exposed-skin overlays (a hood's cutout showing bare ear/trunk)
//    that must always match the wearer's skin regardless of the hood's dye.
//  - "NONE" routes to no tint slot at all (always mode:'none', raw art) --
//    used by overlays that must NEVER be recolored (a tusk poking through a
//    hood's cutout keeps its own painted color). This has to be a real
//    bypass rather than just "leave paletteColorKey unset": randomProfileSeeded's
//    usedPaletteKeys() (further down this file) generates a random color for
//    every distinct non-'A' paletteColorKey it finds across a hood's layers,
//    so an ordinary/undeclared key would still pick up a random dye.
function resolveLayerTintSlot(key, baseTintSlot) {
  if (key === 'BODY') return 'A';
  if (key === 'NONE') return null;
  return (!key || key === 'A') ? baseTintSlot : (baseTintSlot ? `${baseTintSlot}_${key}` : null);
}

// ── Rendering ──────────────────────────────────────────────

async function renderProfile(canvas, profile, renderOptions = {}) {
  const { fighter, hair, hairFront, hairBack, hairSide, hairSideL, hood, eyes, upperFace, facialHair, pauldron, hat, torsoCosmetic, armCosmetic } = profile;
  const faceplate = portraitFaceplateFor(profile);
  const mask = faceplate ? null : profile.mask;
  const bodyColors = profile.bodyColors || {};
  const layerImageOverrides=renderOptions?.layerImageOverrides instanceof Map?renderOptions.layerImageOverrides:null; // Per-render fitting images never enter the shared portrait image cache.
  const imageForTint = typeof renderOptions?.imageForTint === 'function' ? renderOptions.imageForTint
    :layerImageOverrides ?(image,key,tint)=>_imageForTint(image,layerImageOverrides.has(key)?`${key}|fit-preview:${renderOptions.layerImageOverrideVersion||0}`:key,tint)
    :_imageForTint; // Keep the canonical tint resolver for gameplay and preserve the weaving system's per-render override.
  const omitHeadSpriteAndCosmetics = renderOptions?.omitHeadSpriteAndCosmetics === true;
  const headCosmeticsOnly = renderOptions?.headCosmeticsOnly === true; // Front-view alpha source for the 'mask' head gate: the head sprite plus every head-slot cosmetic, without arms, torso, clothing or pauldrons.
  const skipHeadSprite = renderOptions?.skipHeadSprite === true; // Headless characters (Imlao): the head sprite is simply not drawn, so everything it would have hidden shows through.
  const onlyOverwear = renderOptions?.onlyOverwear === true; // Actual fitted overwear alpha for owner-local wing occlusion, not a color-difference approximation.
  const onlyTorsoSprite = renderOptions?.onlyTorsoSprite === true; // Unoccluded base torso art, before arms, clothing, skull or hair layers.
  const onlyHeadSprite = renderOptions?.onlyHeadSprite === true; // Used below to render an alpha mask from the fighter's undecorated base head only.
  const renderBehindView = renderOptions?.portraitView === 'behind' || renderOptions?.view === 'behind';
  // Hat overflow bake (js/hat-overflow-plane.js): only the hat's own layers, drawn into a canvas padded by
  // hatOverflowPad logical px on every side so pixels past the 200x200 portrait square survive at the same scale.
  const hatOverflowPad = Math.max(0, Number(renderOptions?.hatOverflowPad) || 0);
  const hatOnly = hatOverflowPad > 0 || renderOptions?.hatOnly === true;
  const breathingComposer   = renderOptions?.breathingComposer ?? window.portraitBreathingComposer ?? null;
  const breathingPhaseOffset = Number(renderOptions?.breathingPhaseOffsetMs) || 0;
  const seatId = renderOptions?.seatId ?? null;
  // Permanent quad deform: array of 24 [dx,dy] offsets, applied additively with breathing.
  const staticDeform = (Array.isArray(profile.bodyDeform) && profile.bodyDeform.length > 0)
    ? profile.bodyDeform
    : (renderOptions?.staticDeform ?? null);
  const renderHeadSprite = !omitHeadSpriteAndCosmetics;
  const renderHeadCosmetics = !omitHeadSpriteAndCosmetics;
  const resolvedFighter = resolvePortraitFighter(fighter) || fighter;
  const metalStateForGroup = (group) => window.MetalArmorSystem?.portraitStateForGroup?.(group, bodyColors) || null; // Material state is resolved from the literal equipped article/base cosmetic, never from the clothing slot.
  const opacityMaskLayer = resolvedFighter?.opacityMaskLayer || fighter?.opacityMaskLayer || null;
  const fixedPortraitSlots = resolvedFighter?.fixedPortraitSlots || fighter?.fixedPortraitSlots || null; // Always-on structural art such as Harlyao Skeleton female hair, rendered in an existing slot without becoming a selectable cosmetic.
  const baseBodyTintEnabled = resolvedFighter?.baseBodyTint !== false && fighter?.baseBodyTint !== false; // Species with authored final-color body art can still supply bodyColors solely to procedural hands/feet.
  let headUrl = renderHeadSprite ? (resolvedFighter?.headUrl || fighter?.headUrl) : null;
  const bodyLayerSource = resolvedFighter?.bodyLayers || fighter?.bodyLayers || [];
  const urLayerSource = renderHeadSprite ? (resolvedFighter?.urLayers || fighter?.urLayers || []) : [];
  // Back-view anatomical overlays are species-authored, independent of front.
  // Omgurku reverses the horn depth order and reserves an optional rear skull
  // layer that is simply skipped until its PNG has been authored.
  const behindUrLayers = renderBehindView && renderHeadSprite
    ? (resolvedFighter?.behindUrLayers || fighter?.behindUrLayers || [])
      .filter(layer => !_knownMissingPortraitAsset(layer?.url) || layerImageOverrides?.has(layer.url)) // e.g. ur-head-behind_omgurku: reserved, unauthored, never probed (fitting overrides still draw).
    : [];
  const blinkOverlayUrlsByBase = new Map();
  for (const layer of urLayerSource) {
    const blinkUrl = blinkUrlFor(layer?.url);
    if (blinkUrl) blinkOverlayUrlsByBase.set(layer.url, blinkUrl);
  }
  let ctx = canvas.getContext('2d', { willReadFrequently: true }); // Usually this canvas's first context: portraits are scanned for bounds, masks and rig rows many times.
  // Scale the context when the canvas pixel dimensions differ from the logical render
  // size (e.g. 220×220 cinematic canvases vs the 200×200 logical coordinate space).
  // This keeps all drawing helpers working in the same PORTRAIT_CW×PORTRAIT_CH space
  // while the portrait fills and is centered within any canvas size.
  const _scaleX = canvas.width / (PORTRAIT_CW + 2 * hatOverflowPad);
  const _scaleY = canvas.height / (PORTRAIT_CH + 2 * hatOverflowPad);
  const _needsScale = (_scaleX !== 1 || _scaleY !== 1 || hatOverflowPad > 0);
  if (_needsScale) { ctx.save(); ctx.scale(_scaleX, _scaleY); ctx.translate(hatOverflowPad, hatOverflowPad); }
  ctx.clearRect(-hatOverflowPad, -hatOverflowPad, PORTRAIT_CW + 2 * hatOverflowPad, PORTRAIT_CH + 2 * hatOverflowPad);
  canvas.hobunjiPortraitGlow = null; // Rebuild/removal must clear stale mask lighting.
  canvas.hobunjiPortraitGlows = null;
  canvas.hobunjiPortraitRuns = null;
  canvas.hobunjiBeardHoodCutout = null; // Mobile/debug snapshot, reset so changing to an unmasked beard cannot report stale holes.
  canvas.hobunjiBreathingRects = renderOptions?.recordBreathingRects === true ? [] : null; // GPU breathing (js/portrait-gpu-breathing.js) maps the warp grid from these canvas-pixel layer rects.

  const _tintSpeciesId = resolvedFighter?.speciesId || fighter?.speciesId || '';
  const tintFor = (slot) => {
    if (!slot) return { mode: 'none' };
    const isBodySlot = slot === 'A' || slot === 'B' || slot === 'C';
    if (isBodySlot) return bodySpriteTintForColor(bodyColors[slot], _tintSpeciesId, slot);
    const referenceHex = _dyeReferenceHexForSlot(slot, _tintSpeciesId);
    return shadeFillTintForBodyColor(bodyColors[slot], referenceHex);
  };
  const baseBodyTintFor = slot => { // Restrict mint-keying to Omgurku anatomy, not its dyed clothing or other species.
    const tint = tintFor(slot);
    if (_normalizeSpeciesKey(_tintSpeciesId) === 'omgurku' && tint.mode === 'shadeFill') {
      tint.options = { ...tint.options, omgurkuMintOnly: true };
    }
    return tint;
  };
  const tintA = baseBodyTintEnabled ? baseBodyTintFor('A') : { mode: 'none' };

  const baseLeftArmLayers = [];
  const baseTorsoLayers = [];
  const baseRightArmLayers = [];
  const torsoClothingLayers = [];
  const overwearLayers = [];
  for (const layer of bodyLayerSource) {
    const normalizedId = String(layer.id || '').toLowerCase();
    const target = normalizedId.includes('arml') ? baseLeftArmLayers
      : normalizedId.includes('armr') ? baseRightArmLayers
      : normalizedId.includes('torso') ? baseTorsoLayers
      : baseTorsoLayers;
    const layerTint = baseBodyTintEnabled ? baseBodyTintFor(layer.tintSlot || 'A') : { mode: 'none' }; // Authored-color species bypass base-body recoloring while clothing and procedural extremities retain their normal tint paths.
    if (target === baseTorsoLayers && layerTint?.mode !== 'none') {
      layerTint.options = {
        ...(layerTint.options || getPortraitTintingConfig()),
        preserveZeroSaturation: true,
      };
    }
    target.push({ layer, tint: layerTint });
  }
  for (const group of [torsoCosmetic, armCosmetic]) {
    if (!group) continue;
    const groupLayers = resolveOptionLayers(group, resolvedFighter);
    if (!groupLayers.length) continue;
    for (const layer of groupLayers) {
      const target = group?.slot === 'torso' ? torsoClothingLayers : overwearLayers;
      const key = layer.paletteColorKey;
      const layerTintSlot = resolveLayerTintSlot(key, group.tintSlot);
      target.push({ layer, tint: tintFor(layerTintSlot || 'A'), group, metalState: metalStateForGroup(group) });
    }
  }

  // Support both three-slot (hairBack/hairSide/hairFront) and legacy single-slot (hair).
  const hatIsUnderHood = hatLayersUnderHood(hat, hood);
  const eyesLayerAboveUnderHoodHat = eyeAccessoryLayersAboveUnderHoodHat(eyes, hat, hood);
  const hoodHideFrontAndSideHair = Boolean(resolveOptionLayers(hood, resolvedFighter).length);
  const { hoodShowsFrontHairTag } = getPortraitLayeringConfig();
  const hoodShowsFrontHair = hasPortraitTag(hood, hoodShowsFrontHairTag);
  const hiddenCosmeticGroups = new Set([
    ...(hatHidesFrontHair(hat, resolvedFighter) ? [hairFront] : []),
    // A faceplate that still shows its cap (nothing replaces the cloth) covers the fringe like a hat.
    ...(faceplate && !_hiddenMaterialKinds(faceplate, { hat, hood }).has('cloth') && hatHidesFrontHair(faceplate, resolvedFighter) ? [hairFront] : []),
    ...(hoodHideFrontAndSideHair ? [...(hoodShowsFrontHair ? [] : [hairFront]), hairSide, hairSideL] : []),
    ...((hoodHidesFacialHair(hood) || hoodHidesFacialHair(mask)) ? [facialHair] : []),
  ].filter(Boolean));

  const preBackLayers    = [];  // back hairstyle + hat-back, drawn before arms
  const sideLeftLayers   = [];  // left side hairstyle, drawn before head
  const facialHairLayers = [];  // facial hair, drawn after head
  const eyesLayers       = [];  // eyes, drawn after facial hair
  const upperFaceLayers  = [];  // upper-face accessories, drawn above expression layers
  const frontHairLayers   = [];  // front fringe hair, drawn after facial hair and ur-head overlays
  const rightSideHairLayers = [];  // right-side hairstyle, drawn between head and facial hair
  const hatUnderLayers   = [];  // hat front when configured to render under hoods
  const elevatedEyeAccessoryLayers = []; // tagged eye accessories that render above the head overlays, under hats
  const hoodBackLayers = []; // authored hood rear pieces — breathing-warped behind the skull instead of repainting over it.
  const maskLayers = []; // Face masks share the head rig but equip independently from hoods.
  const faceplateLayers = []; // Helm worn as a mask: over headbands, circlets and crowns; under hoods and over-hood hats (kasas).
  const hoodLayers    = [];  // hood front/opening pieces — breathing-warped above the skull.
  const pauldronLayers = []; // pauldron — static draw order
  const hatOverLayers    = [];  // hat front when hoodLayering=over (default)

  const tangLayers = []; // headwear tangs repeated over the trunk a hood redraws (see hoodRedrawsAnatomy)
  const drawTangs = !renderBehindView && hoodRedrawsAnatomy(hood, resolvedFighter);

  const pushToTarget = (group, target) => {
    if (!group || hiddenCosmeticGroups?.has(group)) return;
    const groupLayers = resolveOptionLayers(group, resolvedFighter);
    const metalState = metalStateForGroup(group); // Resolved once so diagnostics can report a zero-layer metal cosmetic instead of silently disappearing.
    window.MetalArmorSystem?.reportResolvedPortraitGroup?.(group, metalState, groupLayers.length);
    if (!groupLayers.length) return;
    for (const layer of groupLayers) {
      const key = layer.paletteColorKey;
      const layerTintSlot = resolveLayerTintSlot(key, group.tintSlot);
      if (layer.overHoodAnatomy && !drawTangs) continue;
      (layer.overHoodAnatomy ? tangLayers : target).push({ layer, tint: tintFor(layerTintSlot), group, metalState });
    }
  };

  if (renderHeadCosmetics && hairFront !== undefined) {
    // Front canvas: hat rear art covers back hair. Rear canvas reverses
    // that overlap so the hairstyle covers the hat's rear silhouette.
    for (const group of (renderBehindView ? [hat, hairBack] : [hairBack, hat])) {
      if (!group) continue;
      const groupLayers = resolveOptionLayers(group, resolvedFighter);
      for (const layer of groupLayers) {
        if (layer.pos === 'back') {
          const key = layer.paletteColorKey;
          const layerTintSlot = resolveLayerTintSlot(key, group.tintSlot);
          preBackLayers.push({ layer, tint: tintFor(layerTintSlot), group, metalState: metalStateForGroup(group) });
        }
      }
    }
    pushToTarget(hairSideL, sideLeftLayers);
    pushToTarget(facialHair, facialHairLayers);
    pushToTarget(eyes, eyesLayerAboveUnderHoodHat ? elevatedEyeAccessoryLayers : eyesLayers);
    pushToTarget(upperFace, upperFaceLayers);
    pushToTarget(hairFront, frontHairLayers);
    pushToTarget(hairSide, rightSideHairLayers);
    if (hat) {
      const groupLayers = resolveOptionLayers(hat, resolvedFighter);
      for (const layer of groupLayers) {
        if (layer.pos !== 'back') {
          const key = layer.paletteColorKey;
          const layerTintSlot = resolveLayerTintSlot(key, hat.tintSlot);
          if (layer.overHoodAnatomy && !drawTangs) continue;
          (layer.overHoodAnatomy ? tangLayers : hatIsUnderHood ? hatUnderLayers : hatOverLayers).push({ layer, tint: tintFor(layerTintSlot), group: hat, metalState: metalStateForGroup(hat) });
        }
      }
    }
    if (hood) {
      const animalParts = furHoodProfileLayers(profile); // Render-local physical hide parts never alter the reusable fur-hood cosmetic definition.
      const groupLayers = resolveOptionLayers(hood, resolvedFighter); // Split authored back/front hood art so rear cloth cannot cover the face opening.
      const metalState = metalStateForGroup(hood); // Shared material state retained for both halves of the same hood.
      window.MetalArmorSystem?.reportResolvedPortraitGroup?.(hood, metalState, groupLayers.length);
      const furData=profile?.bodyColors?.__hobunjiWovenClothing?.find(item=>item?.slot==='hood' && item?.furHood)?.furHood; // Each portrait's specific inherited hide, never a global tint choice.
      const tintForAnimalPart=part=>{
        const naturalHex=window.FurHoodLeatherworking?.colorForRole?.(furData,part.role);
        return naturalHex ? shadeFillTintForBodyColor({hex:naturalHex},_dyeReferenceHexForSlot(hood.tintSlot,_tintSpeciesId))
          : tintFor(resolveLayerTintSlot(part.paletteColorKey,hood.tintSlot)); // Drenkirra front and all other parts tint independently of trim.
      };
      const isFurHood=[hood?.id,hood?.originalId].includes('fur_hood'); // A plain (uncrafted) Fur Hood still needs the crafted stack's rear order: trim under the rear shell.
      if(furData||isFurHood){
        const frontHoodLayers=groupLayers.filter(layer=>layer.pos!=='back');
        const stack=[...frontHoodLayers.map((layer,index)=>({
          role:furHoodStackRole(layer,index,frontHoodLayers),
          layer,tint:tintFor(resolveLayerTintSlot(layer.paletteColorKey,hood.tintSlot)),group:hood,metalState,
        })),...animalParts.map(part=>({role:part.role,layer:part,tint:tintForAnimalPart(part),group:hood,metalState:null}))];
        // Front: animal back, base, animal front, trim. Rear: trim, animal front, furhood-behind, animal back.
        hoodLayers.push(...(window.FurHoodLeatherworking?.orderLayersForView?.(stack,renderBehindView?'behind':'front')||stack));
        for(const layer of groupLayers.filter(layer=>layer.pos==='back'))
          hoodBackLayers.push({layer,tint:tintFor(resolveLayerTintSlot(layer.paletteColorKey,hood.tintSlot)),group:hood,metalState});
      }else{
        for(const layer of groupLayers){
          const layerTintSlot=resolveLayerTintSlot(layer.paletteColorKey,hood.tintSlot);
          (layer.pos==='back'?hoodBackLayers:hoodLayers).push({layer,tint:tintFor(layerTintSlot),group:hood,metalState});
        }
      }
    }
    pushToTarget(pauldron, pauldronLayers);
  } else if (renderHeadCosmetics) {
    // Legacy single-slot hair
    const legacyGroups = [hair, eyes, facialHair, hat];
    for (const group of legacyGroups) {
      if (!group) continue;
      const groupLayers = resolveOptionLayers(group, resolvedFighter);
      if (!groupLayers.length) continue;
      for (const layer of groupLayers) {
        const key = layer.paletteColorKey;
        const layerTintSlot = resolveLayerTintSlot(key, group.tintSlot);
        (layer.pos === 'back' ? preBackLayers : frontHairLayers).push({ layer, tint: tintFor(layerTintSlot), group, metalState: metalStateForGroup(group) });
      }
    }
  }
  if (renderHeadCosmetics) {
    pushToTarget(mask, maskLayers);
    if (faceplate) {
      const hidden = _hiddenMaterialKinds(faceplate, { hat, hood });
      const metalState = metalStateForGroup(faceplate);
      for (const layer of resolveOptionLayers(faceplate, resolvedFighter)) {
        if (hidden.has(layer.materialKind) || (layer.overHoodAnatomy && !drawTangs)) continue;
        (layer.overHoodAnatomy ? tangLayers : layer.pos === 'back' ? preBackLayers : faceplateLayers)
          .push({ layer, tint: tintFor(resolveLayerTintSlot(layer.paletteColorKey, faceplate.tintSlot)), group: faceplate, metalState });
      }
    }
    const hoodIsWorn = !!hood && String(hood.id || '').toLowerCase() !== 'none'; // A selected hood/facewrap counts as occupied even if the structural layer itself is not a selectable hairstyle.
    for (const fixedLayer of (fixedPortraitSlots?.pauldron || [])) { // Structural pauldron-slot layers append after equipped pauldron art unless their own visibility rule suppresses them.
      if (fixedLayer?.hideWhenHood === true && hoodIsWorn) continue; // Generic fixed-layer rule used by Harlyao Skeleton female default hair so it never clips through a hood.
      pauldronLayers.push({ layer: normalizePortraitLayerXform(fixedLayer), tint: { mode: 'none' }, group: null });
    }
  }

  const hiddenHatKinds = _hiddenMaterialKinds(hat, { hat, hood, mask: faceplate || mask, upperFace });
  if (hiddenHatKinds.size) {
    for (const list of [preBackLayers, frontHairLayers, hatUnderLayers, tangLayers, hatOverLayers]) {
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].group === hat && hiddenHatKinds.has(list[i].layer.materialKind)) list.splice(i, 1);
      }
    }
  }

  // Resolve species/gender and mouth expression before building neededUrls so the
  // mouth sprite URL is included in the prefetch batch.
  const speciesId = resolvedFighter?.speciesId || fighter?.speciesId || '';
  const gender    = resolvedFighter?.gender    || fighter?.gender    || '';
  const _preloadNowMs   = Date.now();
  const mouthExpression = breathingComposer?.getExpression(seatId, _preloadNowMs) ?? 'neutral';
  const mouthSpriteUrl  = renderBehindView ? null : _getMouthSpriteUrl(mouthExpression, speciesId, gender);
  const mouthOpacity    = renderBehindView ? 0 : _getMouthExpressionOpacity(mouthExpression, speciesId);

  if (renderBehindView) {
    headUrl = _getBehindHeadUrl(speciesId, gender) || headUrl;
    if (!profile?.bodyColors?.__hobunjiWovenClothing?.some(item=>item?.slot==='hood' && item?.furHood)
        && resolveOptionLayers(hood, resolvedFighter).some(layer => layer.pos === 'back')) hoodLayers.length = 0; // Preserve other hoods' rear silhouette logic; fur stacks supply their own explicit rear order.
    _placeFurLinedTrimBehindRearHood(hoodLayers, hood); // The front trim becomes a narrow rear edge behind the Fine Hood shell.
    const useBehindLayers = (layerList) => {
      for (const entry of layerList) {
        entry.layer = _cloneBehindLayer(entry.layer, entry.group, gender);
      }
    };
    [
      preBackLayers, torsoClothingLayers, overwearLayers, sideLeftLayers,
      rightSideHairLayers, facialHairLayers, frontHairLayers, eyesLayers,
      elevatedEyeAccessoryLayers, maskLayers, hoodBackLayers, hoodLayers, pauldronLayers, hatUnderLayers,
      faceplateLayers, hatOverLayers,
    ].forEach(useBehindLayers);
    // The base body (arms/torso) needs the same pre-flip as every cosmetic above. A species
    // layer may name its own back art (behindUrl: female torsos); otherwise the front art is reused.
    const flipBehindLayers = (layerList) => {
      for (const entry of layerList) {
        const layer = entry.layer;
        entry.layer = _behindFlippedLayer(layer?.behindUrl ? { ...layer, url: layer.behindUrl } : layer);
      }
    };
    [baseLeftArmLayers, baseTorsoLayers, baseRightArmLayers].forEach(flipBehindLayers);
  }

  // Apply metal material pixels only after behind-view URL substitution, so a
  // future metal garment with dedicated rear art is treated correctly too.
  if (typeof window.MetalArmorSystem?.preparePortraitLayers === 'function') {
    const cosmeticLayerLists = [
      preBackLayers, torsoClothingLayers, overwearLayers, sideLeftLayers,
      rightSideHairLayers, facialHairLayers, frontHairLayers, eyesLayers,
      elevatedEyeAccessoryLayers, upperFaceLayers, maskLayers, hoodBackLayers, hoodLayers, pauldronLayers,
      hatUnderLayers, faceplateLayers, tangLayers, hatOverLayers,
    ];
    for (const layerList of cosmeticLayerLists) {
      for (const entry of layerList) {
        if (!entry?.metalState || !entry?.layer?.url || window.MetalArmorSystem?.isMetalPortraitLayer?.(entry.layer, entry.metalState) === false) continue; // Dyeable textile panels must never be baked into a metal tint or stripped of their cloth tint.
        try {
          const prepared = await window.MetalArmorSystem.preparePortraitLayers([entry.layer], entry.metalState);
          if (prepared?.[0]) entry.layer = prepared[0];
          entry.tint = { mode: 'none' }; // ToolMetalRecolor already baked alloy color, patina, plating, and authored removal into the pixels.
        } catch (error) {
          console.warn('[portrait] metal armor preparation failed; using ordinary cosmetic tint fallback', error);
        }
      }
    }
  }
  const isSnowgogglesLayer = ({ group }) => _textMatchesAny([group?.id, group?.originalId].filter(Boolean).join(' '), ['snowgoggles']);
  const behindSnowgogglesLayers = renderBehindView
    ? [...eyesLayers, ...elevatedEyeAccessoryLayers].filter(isSnowgogglesLayer)
    : [];

  const forceEyesOpen = renderOptions?.forceEyesOpen === true; // Static head/front/back bakes never need speculative blink sprite requests.
  const neededUrls = new Set([
    ...(headUrl ? [headUrl] : []),
    ...(renderBehindView ? behindUrLayers.map(m => m.url) : urLayerSource.map(m => m.url)),
    ...preBackLayers.map(({ layer }) => layer.url),
    ...baseLeftArmLayers.map(({ layer }) => layer.url),
    ...baseTorsoLayers.map(({ layer }) => layer.url),
    ...baseRightArmLayers.map(({ layer }) => layer.url),
    ...torsoClothingLayers.map(({ layer }) => layer.url),
    ...overwearLayers.map(({ layer }) => layer.url),
    ...sideLeftLayers.map(({ layer }) => layer.url),
    ...rightSideHairLayers.map(({ layer }) => layer.url),
    ...facialHairLayers.map(({ layer }) => layer.url),
    ...(renderBehindView ? behindSnowgogglesLayers : eyesLayers).map(({ layer }) => layer.url),
    ...(renderBehindView ? [] : upperFaceLayers.map(({ layer }) => layer.url)),
    ...frontHairLayers.map(({ layer }) => layer.url),
    ...hatUnderLayers.map(({ layer }) => layer.url),
    ...faceplateLayers.map(({ layer }) => layer.url),
    ...(renderBehindView ? [] : elevatedEyeAccessoryLayers.map(({ layer }) => layer.url)),
    ...maskLayers.map(({ layer }) => layer.url),
    ...hoodBackLayers.map(({ layer }) => layer.url),
    ...hoodLayers.map(({ layer }) => layer.url),
    ...tangLayers.map(({ layer }) => layer.url),
    ...pauldronLayers.map(({ layer }) => layer.url),
    ...hatOverLayers.map(({ layer }) => layer.url),
    ...((renderBehindView || forceEyesOpen || onlyHeadSprite) ? [] : blinkOverlayUrlsByBase.values()),
  ].filter(Boolean));

  const optionalBehindUrls = new Set(behindUrLayers.filter(layer => layer.optional).map(layer => layer.url));
  const blinkUrls = new Set(blinkOverlayUrlsByBase.values()); // Blink overlays are optional: many species have no blink art.
  const headFallbackUrls = resolvedFighter?.headFallbackUrls || fighter?.headFallbackUrls || []; // Donor heads for a missing required head.
  const hatOnlyBackLayers = hatOnly ? preBackLayers.filter(entry => entry.group === hat) : null; // Hat rear art shares preBackLayers with back hair.
  if (hatOnly && faceplate) hatOnlyBackLayers.push(...preBackLayers.filter(entry => entry.group === faceplate));
  const hatOnlyUrls = hatOnly ? [...hatOnlyBackLayers, ...hatUnderLayers, ...faceplateLayers, ...hatOverLayers].map(({ layer }) => layer.url).filter(Boolean) : null;
  let imgMap;
  // Fast synchronous path: all images already resolved in cache — avoid async overhead.
  const _allUrls = onlyOverwear ? [...new Set(overwearLayers.map(({layer})=>layer.url).filter(Boolean))] : onlyTorsoSprite ? [...new Set(baseTorsoLayers.map(({layer})=>layer.url).filter(Boolean))] : onlyHeadSprite ? (headUrl ? [headUrl] : []) : hatOnly ? [...new Set(hatOnlyUrls)] : [...neededUrls]; // Alpha-only neck rig masks require the head PNG, not every outfit layer.
  const overwearExtras = new Set(onlyOverwear && Array.isArray(renderOptions?.overwearExtras) ? renderOptions.overwearExtras : []); // Opt-in coverage additions (currently 'pauldron'); the game's wing stencil passes none.
  if (overwearExtras.has('pauldron')) for (const { layer } of pauldronLayers) if (layer.url && !_allUrls.includes(layer.url)) _allUrls.push(layer.url);
  // Drop known-missing art entirely, except a head with donors: its instant
  // rejection is what routes into the donor fallback below (no probing).
  for (let i = _allUrls.length - 1; i >= 0; i--) {
    const url = _allUrls[i];
    if (_knownMissingPortraitAsset(url) && !layerImageOverrides?.has(url)
        && !(url === headUrl && headFallbackUrls.length > 0)) _allUrls.splice(i, 1);
  }
  const _allResolved = _allUrls.every(url => {
    if (layerImageOverrides?.has(url)) return true;
    const cached = IMG_CACHE.get(url);
    if (cached instanceof Image) return true;
    // Optional art known absent for now counts as resolved, keeping the sync
    // path; expired cooldowns fall through so this render triggers the next
    // capped attempt.
    return _portraitOptionalNegatives.has(url)
      || !!(cached && cached.portraitOptional && !cached.portraitRequired && cached.portraitRetryAtMs > Date.now());
  });
  if (_allResolved) {
    imgMap = new Map();
    for (const url of _allUrls) {
      const image = layerImageOverrides?.get(url) || IMG_CACHE.get(url);
      if (image instanceof Image || layerImageOverrides?.has(url)) imgMap.set(url, image);
    }
  } else {
    // Load every layer independently — a missing/404ing sprite (e.g. a
    // species/gender combo whose art isn't drawn yet) should just omit that
    // one layer, not blank the whole portrait. Once the file shows up at its
    // expected path, this starts drawing it with no further code changes.
    const settled = await Promise.allSettled(
      _allUrls.map(async (url) => {
        const optional = optionalBehindUrls.has(url) || blinkUrls.has(url); // Thread optional only from genuinely optional callers.
        try { return [url, layerImageOverrides?.get(url) || await loadImg(url, optional ? PORTRAIT_OPTIONAL_LOAD : undefined)]; }
        catch (error) {
          if (url === headUrl) {
            for (const fallbackUrl of headFallbackUrls) {
              try {
                const image = await loadImg(fallbackUrl); // Cache the temporary donor under the requested head for this page session.
                IMG_CACHE.set(url, image);
                return [url, image];
              } catch (_) {}
            }
          }
          throw error;
        }
      })
    );
    imgMap = new Map();
    for (const result of settled) {
      if (result.status === 'fulfilled') {
        imgMap.set(result.value[0], result.value[1]);
      } else {
        const err = result.reason;
        if (err?.knownMissingPortraitAsset || optionalBehindUrls.has(err?.relPath) || blinkUrls.has(err?.relPath) ||
          (Array.isArray(err?.attemptedUrls) && err.attemptedUrls.some(url =>
            [...optionalBehindUrls].some(optional => String(url).includes(optional))))) continue;
        if (err?.portraitWarned) continue; // One warning per failed attempt, not one per render during cooldown.
        if (err && typeof err === 'object') err.portraitWarned = true;
        console.warn('[portrait] image load error — omitting layer', {
          message: err?.message || String(err),
          name: err?.name || 'Error',
          relPath: err?.relPath || null,
          attemptedUrls: Array.isArray(err?.attemptedUrls) ? err.attemptedUrls : [],
        });
      }
    }
  }
  // Mouth expression sprite is optional and may not exist for all
  // species/gender combos: never await it. Use the cached image, or skip it
  // this frame and trigger the capped optional load for later frames.
  let mouthImg = null;
  let mouthPending = false;
  if (!onlyOverwear && !onlyHeadSprite && !hatOnly && mouthSpriteUrl && renderHeadSprite) { // Head masks have no separate expression mouth.
    const _mouthCached = IMG_CACHE.get(mouthSpriteUrl);
    if (_mouthCached instanceof Image) {
      mouthImg = _mouthCached;
    } else if (!_knownMissingPortraitAsset(mouthSpriteUrl) && !_portraitOptionalNegatives.has(mouthSpriteUrl)) {
      mouthPending = true; // Kept composites redraw later (see hobunjiPortraitIncomplete) once it arrives or caps out.
      if (!_mouthCached || (_mouthCached.portraitRetryAtMs && Date.now() >= _mouthCached.portraitRetryAtMs)) {
        loadImg(mouthSpriteUrl, PORTRAIT_OPTIONAL_LOAD).catch(() => {}); // Trigger only; pending/cooldown frames allocate nothing here.
      }
    }
  }
  // Custom neutral eyes: sprites baked once per look (js/custom-eyes.js) stand in
  // for the authored head overlay or goggle art, including the blink frame.
  if (profile.eyeLook && window.HobunjiCustomEyes && !onlyOverwear && !onlyTorsoSprite && !onlyHeadSprite && !hatOnly) {
    const eyeSprites = await window.HobunjiCustomEyes.bake({
      speciesId: resolvedFighter?.speciesId || fighter?.speciesId, gender: resolvedFighter?.gender || fighter?.gender,
      look: profile.eyeLook, urls: _allUrls, loadImage: loadImg,
    });
    if (eyeSprites) for (const [url, sprite] of eyeSprites) {
      if (_allUrls.includes(url) && !layerImageOverrides?.has(url)) imgMap.set(url, sprite);
    }
  }

  // Capture current time after image loading so blink-state timing is accurate.
  const nowMs = Date.now();
  const headBlinkState = onlyOverwear ? null : getBlinkState(headUrl); // Clothing-only bakes must not change shared head blink capabilities.
  if (headBlinkState) {
    headBlinkState.supported = false;
    for (const blinkUrl of blinkOverlayUrlsByBase.values()) {
      if (imgMap.get(blinkUrl)) {
        headBlinkState.supported = true;
        break;
      }
    }
  }
  // A one-shot bake (a world avatar's static front/back canvas, built once at
  // spawn/gear-change and never re-rendered) has no chance to ever move past
  // whatever frame it's given — advancing shouldRenderBlink's timing state
  // for it risks permanently baking in a closed-eye frame (see
  // forceEyesOpen callers: makeNpcWalker/refreshPlayerAvatar's world avatar
  // builds). A continuously-refreshed canvas (dialogue portraits, cutscenes)
  // doesn't set this and blinks normally.
  // blinkOverride: the caller already asked shouldRenderBlink (js/world-portrait-life.js caches one
  // composite per eyes-open/closed state), so asking again here would advance the shared timing twice.
  const isBlinkFrame = !onlyOverwear && !forceEyesOpen && (typeof renderOptions?.blinkOverride === 'boolean'
    ? renderOptions.blinkOverride && headBlinkState?.supported === true
    : shouldRenderBlink(headUrl, nowMs));
  canvas.hobunjiPortraitIncomplete = mouthPending || _allUrls.some(url => !imgMap.has(url) && !blinkUrls.has(url)
    && !_knownMissingPortraitAsset(url) && !_portraitOptionalNegatives.has(url)); // Kept composites (js/world-portrait-life.js) are redrawn later when a layer image failed to load; permanently absent optional art does not force redraws.
  canvas.hobunjiPortraitDrawnAtMs = nowMs;
  canvas.hobunjiBlinkHeadUrl = onlyOverwear ? null : (headUrl || null); // Key for PortraitBlink.shouldRender without another composite.
  const resolveXform = (layer) => layer.frame
    ? { ...(layer.xformPreset ? getPortraitXformPreset(layer.xformPreset) : { ax: layer.ax ?? 0, ay: layer.ay ?? 0, sx: layer.sx ?? 1, sy: layer.sy ?? 1 }), frame: layer.frame, rearMirrored: layer.rearMirrored === true } // Padded PNG: see _portraitLayerDrawRect.
    : layer.xformPreset
    ? getPortraitXformPreset(layer.xformPreset)
    : {
      ax: layer?.ax ?? 0,
      ay: layer?.ay ?? 0,
      sx: layer?.sx ?? 1,
      sy: layer?.sy ?? 1,
      rearMirrored: layer?.rearMirrored === true, // Reflect rear static/breathing warp in the same frame as the art.
    };

  // Pre-compute emote overlay deformation for this portrait (null when no emote is active).
  const emoteDeformedPts = hatOnly ? null : (breathingComposer?.getOverlayOnlyPoints(nowMs, seatId) ?? null); // Hat overflow stays on the static authored headwear geometry.
  const emoteNeutralPts  = emoteDeformedPts ? _buildNeutralGrid(4, 6) : null;

  // Draws a single image with emote deformation if active, else plain.
  const drawLayerWithEmote = (img, xform, tint, alpha = 1, sourceKey, destination = ctx, tintResolver = imageForTint) => {
    const numericAlpha = Number(alpha);
    const opacity = Number.isFinite(numericAlpha) ? Math.max(0, Math.min(1, numericAlpha)) : 1;
    if (opacity <= 0) return;
    if (emoteDeformedPts) {
      const { sx } = xform;
      const { x: rx, y: ry, w, h } = _portraitLayerDrawRect(img, xform);
      // See drawPortraitLayer's identical pre-flip via _getFlippedImage.
      destination.save();
      destination.globalAlpha = opacity;
      let drawImg = tintResolver(img, sourceKey, tint);
      if (sx < 0) drawImg = _getFlippedImage(drawImg);
      destination.filter = 'none';
      _drawPortraitLayerWarped(destination, drawImg, rx, ry, w, h, emoteNeutralPts, emoteDeformedPts, 4, 6, xform.rearMirrored === true);
      destination.restore();
    } else if (opacity < 1) {
      destination.save();
      destination.globalAlpha = opacity;
      drawPortraitLayer(destination, img, xform, tint, sourceKey, tintResolver);
      destination.restore();
    } else {
      drawPortraitLayer(destination, img, xform, tint, sourceKey, tintResolver);
    }
  };

  // Dye 3 (the luminous pixel dye) may declare a defaultHexPool: unless the wearer applied a dye, the colour is one of the pool's hues,
  // chosen per wearer by a seed kept on the profile (so every render of the same character agrees and never flickers).
  const pixelDyeDefaultRgb = (pixelDye, dyeSlot) => {
    const seed = Array.isArray(pixelDye.defaultHexPool) && pixelDye.defaultHexPool.length
      ? (profile.pixelDyeSeed ||= 'pixel-dye:' + Math.random().toString(36).slice(2)) // No identity supplied: random once per profile.
      : '';
    const c = parseHexColor(pixelDyeDefaultHex(pixelDye, seed, dyeSlot));
    return [c.r, c.g, c.b];
  };

  const withPixelDyeLayer = (entry, draw, destination = ctx) => {
    const { layer, group } = entry;
    let img = imgMap.get(layer.url);
    if (!img) return;
    let tint = entry.tint || entry.filter;
    let sourceKey = layer.url;
    if (layer.pixelDye) {
      const dyeSlot = resolveLayerTintSlot(layer.pixelDye.paletteColorKey || 'C', group?.tintSlot);
      const rgb = _resolveTargetRgbColor(bodyColors[dyeSlot], _dyeReferenceHexForSlot(dyeSlot, speciesId))
        || pixelDyeDefaultRgb(layer.pixelDye, dyeSlot);
      img = pixelDyeLayerImage(img, layer, layer.pixelDyeOnly ? rgb : null);
      sourceKey += '|pixelDye|' + !!layer.pixelDyeOnly + '|' + rgb.join(',');
      if (layer.pixelDyeOnly) {
        tint = { mode: 'none' }; // Literal dye RGB is the luminous core color.
        const glow = layer.pixelDye.glow;
        if (glow && img.pixelDyeCentroids?.length) {
          const color = '#' + rgb.map(c => Math.round(c).toString(16).padStart(2, '0')).join('');
          destination.save();
          destination.shadowColor = color;
          destination.shadowBlur = Number(glow.blur) || 3;
          draw(img, tint, sourceKey);
          destination.restore();
          const xf = resolveXform(layer);
          const h = PORTRAIT_L * xf.sy;
          const w = img.width / img.height * PORTRAIT_L * Math.abs(xf.sx);
          canvas.hobunjiPortraitGlows = img.pixelDyeCentroids.map(center => ({ // One fake light + glow circle per glowing mass (each eye).
            color, radius: glow.radius * center.scale, intensity: glow.intensity * center.scale, orbScale: center.scale,
            x: (PORTRAIT_CW / 2 + xf.ay * PORTRAIT_L + (xf.sx < 0 ? 0.5 - center.x : center.x - 0.5) * w) / PORTRAIT_CW,
            y: (PORTRAIT_CH / 2 - xf.ax * PORTRAIT_L + (center.y - 0.5) * h) / PORTRAIT_CH,
          }));
          canvas.hobunjiPortraitGlow = canvas.hobunjiPortraitGlows[0]; // First mass, kept for older readers.
          return;
        }
      }
    }
    draw(img, tint, sourceKey);
  };

  // Draws a list of layers with emote deformation applied to each (head, hair, eyes, hat, etc.).
  const drawEmoteLayers = (layerList, destination = ctx, prepared = null) => {
    for (const entry of layerList) withPixelDyeLayer(entry, (img, tint, sourceKey) => {
      const ready = prepared?.get(entry);
      drawLayerWithEmote(img, ready?.xform || resolveXform(entry.layer), tint, 1, sourceKey, destination,
        ready ? () => ready.image : imageForTint);
    }, destination);
  };

  // Draws body/cosmetic/hood layers with full breathing + emote deformation.
  const drawBreathingLayers = (layerList, destination = ctx, preparedBreathing = null, prepared = null) => {
    for (const entry of layerList) withPixelDyeLayer(entry, (img, tint, sourceKey) => {
      const ready = prepared?.get(entry);
      const xform = ready?.xform || resolveXform(entry.layer);
      const tintResolver = ready ? () => ready.image : imageForTint;
      const breathingRects = destination === ctx ? ctx.canvas?.hobunjiBreathingRects : null; // ctx.canvas is the render target.
      if (breathingRects) {
        const r = _portraitLayerDrawRect(img, xform), m = ctx.getTransform(); // Canvas pixels, through the bake's scale/padding.
        breathingRects.push({ x: m.a * r.x + m.c * r.y + m.e, y: m.b * r.x + m.d * r.y + m.f, w: m.a * r.w, h: m.d * r.h });
      }
      if (breathingComposer || staticDeform) {
        drawPortraitLayerWarped(destination, img, xform, tint, breathingComposer, speciesId, gender, nowMs, breathingPhaseOffset, seatId, staticDeform, sourceKey, tintResolver, preparedBreathing);
      } else {
        drawPortraitLayer(destination, img, xform, tint, sourceKey, tintResolver);
      }
    }, destination);
  };

  // Neck-rig construction needs the base head's real opaque-pixel centroid,
  // uncontaminated by torso, hair, hats, or other cosmetics. Keep this inside
  // the canonical renderer so it uses the exact same tint and portrait preset
  // as the composite world-avatar canvas.
  if (hatOnly) {
    // Same per-view hat order as the full composite: front draws rear art, then under/over-hood fronts;
    // the behind view follows the configured rear layer order (hat rear art sits in its hairBack slot).
    const hatDraw = { hairBack: hatOnlyBackLayers, hatUnder: [...hatUnderLayers, ...faceplateLayers], hatOver: hatOverLayers };
    const order = renderBehindView
      ? (renderOptions?.behindLayerOrder || DEFAULT_BEHIND_LAYER_ORDER).filter(key => hatDraw[key])
      : ['hairBack', 'hatUnder', 'hatOver'];
    // Overflow reuse is based on the exact resolved draw sequence, not a cosmetic ID.
    // Missing images, mutable authoring overrides and pixel-dye effects remain uncached.
    if (typeof renderOptions.reuseHatOverflow==='function' && !layerImageOverrides && imageForTint===_imageForTint) {
      const entries=order.flatMap(key=>hatDraw[key]).filter(({layer})=>layer.url); // Preserve authored front/rear layer order; skip layers hidden in this view.
      if(entries.every(({layer,tint})=>layer.url && imgMap.get(layer.url) instanceof Image && !layer.pixelDye && tint?.options?.cacheEnabled!==false)){
        const layers=entries.map(({layer,tint,filter})=>({image:imgMap.get(layer.url),url:layer.url,xform:resolveXform(layer),tint:tint||filter}));
        if(renderOptions.reuseHatOverflow(layers)){if(_needsScale)ctx.restore();return;}
      }
    }
    for (const key of order) drawEmoteLayers(hatDraw[key]);
    if (_needsScale) ctx.restore();
    return;
  }

  // One-off hostile face emission bake: identical fitted front cosmetic transforms,
  // with no rear hood, body, skull or other opaque pixels mixed into the mask.
  if (renderOptions?.kanthicFaceMask === 'hood' || renderOptions?.kanthicFaceMask === 'eyes') {
    if(renderOptions.kanthicFaceMask==='hood') drawBreathingLayers(hoodLayers);
    else drawEmoteLayers(eyesLayers.filter(entry=>entry.layer.pixelDyeOnly));
    if (_needsScale) ctx.restore();
    return;
  }

  if (onlyOverwear) {
    if (renderOptions?.overwearSkipBase !== true) drawBreathingLayers(overwearLayers); // Same resolved front/rear, clipping, tint and static-deform path as the composite. (Skipped for the lab's pauldron-only mask.)
    if (overwearExtras.has('pauldron')) drawEmoteLayers(pauldronLayers);
    canvas.hobunjiOverwearOnly = true; // Reject stale renderer versions that would return a full portrait as a mask.
    if (_needsScale) ctx.restore();
    return;
  }

  if (onlyTorsoSprite) {
    drawBreathingLayers(baseTorsoLayers); // Identical rear sprite transform and authored scale; no subtraction of head pixels.
    if (_needsScale) ctx.restore();
    return;
  }

  if (onlyHeadSprite) {
    if (headUrl) {
      const image = imgMap.get(headUrl);
      if (image) {
        const headPreset = getPortraitXformPreset('B'); // Match the behind-view head's mirrored transform when generating rear alpha masks.
        drawLayerWithEmote(image, renderBehindView ? _behindPortraitXform(headPreset) : headPreset, tintA, 1, headUrl);
      }
    }
    if (_needsScale) ctx.restore();
    return;
  }

  // Head resize (js/portrait-head-resize.js): the same draws, also kept as ordered head/body runs so head art can be sized
  // apart from the body. Unmarked profiles never leave the ordinary ctx.
  const layerRecorder = profile.portraitHeadResize === true && !headCosmeticsOnly
    ? window.PortraitHeadResize?.recorder?.(canvas, ctx) || null : null;
  const part = (group, hasArt = true) => { if (layerRecorder && hasArt) ctx = layerRecorder.begin(group); };

  if (renderBehindView) {
    // Rear view: every hood's trim goes behind the whole body (first in the
    // rear order), so the head, torso and the hood shell all cover it. Trim is any hood layer with the 'trim' role (fur-hood stacks also
    // tag their entries); the Fur-lined Hood's reused front trim keeps its crop.
    const furLinedRearTrim = _isFurLinedHood(hood) && hoodLayers[0]?.layer?.paletteColorKey === 'B' ? hoodLayers[0] : null;
    const rearHoodTrim = hoodLayers.filter(entry => entry === furLinedRearTrim || entry.role === 'trim' || entry.layer?.layerRole === 'trim');
    const drawRearHoodTrim = () => {
      for (const entry of rearHoodTrim) {
        if (entry !== furLinedRearTrim) { drawBreathingLayers([entry]); continue; }
        const xf = resolveXform(entry.layer); // Match the rear trim's transformed source rectangle.
        const height = PORTRAIT_L * xf.sy; // Crop the unrelated topmost 20% of the reused front trim without touching its fringe.
        const cropTop = PORTRAIT_CH / 2 - xf.ax * PORTRAIT_L - height * 0.30; // Source pixels at y=35/173 and below remain visible.
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, cropTop, PORTRAIT_CW, PORTRAIT_CH);
        ctx.clip();
        drawBreathingLayers([entry]);
        ctx.restore();
      }
    };
    const _behindDraw = {
      hoodTrim:      () => drawRearHoodTrim(),
      sideLeft:      () => drawEmoteLayers(sideLeftLayers),
      rightSideHair: () => drawEmoteLayers(rightSideHairLayers),
      baseLeftArm:   () => drawBreathingLayers(baseLeftArmLayers),
      baseTorso:     () => drawBreathingLayers(baseTorsoLayers),
      baseRightArm:  () => drawBreathingLayers(baseRightArmLayers),
      // Same pre-flip as every other behind-view layer (see _behindFlippedLayer)
      // -- otherwise the head is the one thing still mirrored relative to the
      // front while hair/hood/cosmetics and the arms/torso are not.
      head:          () => {
        drawEmoteLayers(maskLayers); // The far-side face mask must remain behind the rear skull.
        if (headUrl && !skipHeadSprite) {
          const img = imgMap.get(headUrl);
          if (img) drawLayerWithEmote(img, _behindPortraitXform(getPortraitXformPreset('B')), tintA, 1, headUrl);
        }
        // Back-view layers use the same head preset and pre-flip as the rear
        // skull so the final back-plane texture unflips each asymmetric horn.
        // Each URL is independently optional when its artwork is missing.
        for (const layer of behindUrLayers) {
          const img = imgMap.get(layer.url);
          if (img) drawLayerWithEmote(img,
            _behindPortraitXform(getPortraitXformPreset('B')),
            'none', 1, layer.url);
        }
      },
      torsoClothing: () => drawBreathingLayers(torsoClothingLayers),
      overwear:      () => drawBreathingLayers(overwearLayers),
      hatUnder:      () => { drawEmoteLayers(hatUnderLayers); drawEmoteLayers(faceplateLayers); },
      hood:          () => {
        drawBreathingLayers(hoodBackLayers);
        drawBreathingLayers(hoodLayers.filter(entry => !rearHoodTrim.includes(entry))); // The trim was already drawn first, behind the body.
      },
      pauldron:      () => drawEmoteLayers(pauldronLayers),
      hatOver:       () => drawEmoteLayers(hatOverLayers),
      snowgoggles:   () => drawEmoteLayers(behindSnowgogglesLayers),
      hairBack:      () => drawEmoteLayers(preBackLayers),
      // Front-fringe hairstyles with no authored `pos:'back'` layer (e.g. Long
      // Tufted Hair) have no dedicated back art, so — same fallback as any other
      // undecorated layer — draw the front sprite here and let the behind
      // canvas's whole-image mirror (buildTextureSet's flipX) turn it into a
      // plausible rear silhouette instead of leaving the back of the head bald.
      frontHair:     () => drawEmoteLayers(frontHairLayers),
    };
    const _behindBody = { baseTorso: baseTorsoLayers, torsoClothing: torsoClothingLayers, overwear: overwearLayers, pauldron: pauldronLayers };
    const _behindHead = { baseLeftArm: baseLeftArmLayers, baseRightArm: baseRightArmLayers, hoodTrim: rearHoodTrim, sideLeft: sideLeftLayers, rightSideHair: rightSideHairLayers, hatUnder: hatUnderLayers, hatOver: hatOverLayers, snowgoggles: behindSnowgogglesLayers, hairBack: preBackLayers, frontHair: frontHairLayers };
    for (const key of (renderOptions?.behindLayerOrder || DEFAULT_BEHIND_LAYER_ORDER)) {
      const bodyList = _behindBody[key], headList = _behindHead[key];
      part(bodyList ? 'body' : key === 'baseLeftArm' || key === 'baseRightArm' ? 'arm' : 'head', bodyList ? bodyList.length : headList ? headList.length : key === 'hood' ? hoodLayers.length + hoodBackLayers.length : true);
      _behindDraw[key]?.();
    }
    if (layerRecorder) ctx = layerRecorder.finish();
    if (_needsScale) ctx.restore();
    return;
  }

  part('head', preBackLayers.length);
  drawEmoteLayers(preBackLayers);
  if (!headCosmeticsOnly) {
    part('arm', baseLeftArmLayers.length); // Both arm sprites are sized and placed with the head.
    drawBreathingLayers(baseLeftArmLayers);
    part('body');
    drawBreathingLayers(baseTorsoLayers);
    part('arm', baseRightArmLayers.length);
    drawBreathingLayers(baseRightArmLayers);
    part('body', torsoClothingLayers.length + overwearLayers.length);
    drawBreathingLayers(torsoClothingLayers);
    drawBreathingLayers(overwearLayers);
  }
  part('head');
  drawBreathingLayers(hoodBackLayers); // Rear hood cloth must sit behind the skull/head; front opening is drawn later with ordinary hood layers.
  const cutoutApi = window.PortraitBeardHoodCutout;
  const beardAuthoring = resolveBeardHoodAuthoring(facialHair, resolvedFighter);
  const paintedBeardMask = renderOptions?.beardHoodCutoutMaskOverride || beardAuthoring.mask;
  const whiskerMask = renderOptions?.beardHoodWhiskerMaskOverride || beardAuthoring.whiskers; // Priority beard marks defeat protected hood pixels.
  const tuftRoots = renderOptions?.beardHoodTuftRootsOverride || beardAuthoring.roots;
  let negotiatedBeard = null, negotiatedHood = null, negotiation = null, negotiationError = null; // Prepared before the beard's original stage; errors must not let protected hood pixels be carved.
  if (cutoutApi && facialHairLayers.length && hoodLayers.length
      && !hiddenCosmeticGroups.has(facialHair)
      && (paintedBeardMask?.runs?.length || whiskerMask?.runs?.length
        || beardAuthoring.requestMode==='silhouette')) {
    const hoodPolicy = resolveHoodBeardPolicy(hood, resolvedFighter);
    const canonicalArt = imageForTint === _imageForTint && !layerImageOverrides
      && PORTRAIT_CW === cutoutApi.SIZE && PORTRAIT_CH === cutoutApi.SIZE;
    // Custom preview composers may be stateful: never skip or resample their draws.
    const fixedBreathing = !!window.portraitBreathingComposer && !!breathingComposer && breathingComposer.hobunjiFixedBreathingOf === window.portraitBreathingComposer; // Authored quantized player poses, not arbitrary preview composers.
    const canonicalBreathing = fixedBreathing || !breathingComposer || breathingComposer === window.portraitBreathingComposer
      || (breathingComposer.hobunjiStaticBreathingOf === window.portraitBreathingComposer && !breathingComposer.getInterpolatedPoints()); // GPU-breathing variant: the shared composer with the body warp removed.
    const preparedBreathing = canonicalArt && canonicalBreathing ? (() => {
      const points = breathingComposer?.getInterpolatedPoints(speciesId,gender,nowMs,breathingPhaseOffset,seatId) || null;
      return {points,anim:points ? breathingComposer.getAnimData(speciesId,gender) : null};
    })() : null;
    const preparedBeard = canonicalArt && !emoteDeformedPts ? new Map() : null;
    const beardKey = preparedBeard ? beardHoodLayerKey(facialHairLayers,imgMap,resolveXform,preparedBeard) : null;
    // Editor mask overrides can be mutable/non-JSON. Cache only the authored
    // policy, and keep the pristine beard cache independent of those edits.
    const authoredPolicy = !renderOptions?.beardHoodCutoutMaskOverride && !renderOptions?.beardHoodWhiskerMaskOverride
      && !renderOptions?.beardHoodTuftRootsOverride;
    const validStaticDeform = staticDeform == null || (Array.isArray(staticDeform)
      && staticDeform.every(point => point == null || (Array.isArray(point)
        && point.every(value => value == null || Number.isFinite(value)))));
    // Include the exact warp inputs consumed by drawPortraitLayerWarped.
    // A step number alone is not enough: authored fields may change.
    const points = preparedBreathing?.points; // Current prepared canonical warp, if any.
    const fixedWarp = fixedBreathing && Array.isArray(points) && points.every(point =>
      Array.isArray(point) && point.length === 2 && point.every(Number.isFinite))
      ? [preparedBreathing.anim?.gridCols ?? 4, preparedBreathing.anim?.gridRows ?? 6, points] : null;
    const preparedHood = beardKey && preparedBreathing && (!points || fixedWarp) && authoredPolicy && validStaticDeform ? new Map() : null;
    const hoodKey = preparedHood ? beardHoodLayerKey(hoodLayers,imgMap,resolveXform,preparedHood) : null;
    // Static deformation and every authoring permission value participate.
    // Continuously animated hoods still negotiate their current pixels; the unwarped
    // beard can still reuse its pristine readback independently.
    let resultKey = null; // Unserializable authoring data must not break the original compositor.
    if (hoodKey) {
      try {
        resultKey = JSON.stringify([beardHoodIdentity(cutoutApi),beardKey,hoodKey,staticDeform,fixedWarp,
          paintedBeardMask,whiskerMask,tuftRoots,beardAuthoring.requestMode,
          beardAuthoring.maxStretch,beardAuthoring.subdivision,beardAuthoring.aboveInfluence,
          beardAuthoring.belowInfluence,hoodPolicy]);
      } catch (_) { /* Preserve uncached behavior. */ }
    }
    const cached = resultKey ? _BEARD_HOOD_RESULT_CACHE.get(resultKey) : null;
    if (cached) {
      _beardHoodPerf.hits++;
      negotiatedBeard = cached.beard;
      negotiatedHood = cached.hood;
      negotiation = {...cached.stats}; // Diagnostics cannot mutate the shared result.
    } else {
      if (resultKey) _beardHoodPerf.misses++; else _beardHoodPerf.bypasses++;
      // Cache-owned canvases are immutable after the successful render.
      // Dynamic/editor canvases are per-target scratch and never alias them.
      const beardScratch = resultKey ? document.createElement('canvas')
        : (canvas.hobunjiBeardHoodBeardCanvas || document.createElement('canvas'));
      const hoodScratch = resultKey ? document.createElement('canvas')
        : (canvas.hobunjiBeardHoodTempCanvas || document.createElement('canvas'));
      const beardCtx = beardHoodReadContext(beardScratch);
      const hoodCtx = beardHoodReadContext(hoodScratch);
      beardCtx.clearRect(0,0,PORTRAIT_CW,PORTRAIT_CH);
      hoodCtx.clearRect(0,0,PORTRAIT_CW,PORTRAIT_CH);
      if (!resultKey) {
        canvas.hobunjiBeardHoodBeardCanvas = beardScratch;
        canvas.hobunjiBeardHoodTempCanvas = hoodScratch;
      }
      drawEmoteLayers(facialHairLayers, beardCtx, beardKey ? preparedBeard : null);
      drawBreathingLayers(hoodLayers, hoodCtx, preparedBreathing, hoodKey ? preparedHood : null);
      let beardImageData = beardKey ? _BEARD_HOOD_SOURCE_CACHE.get(beardKey) : null;
      if (beardImageData) _beardHoodPerf.beardReadHits++;
      else if (beardKey) {
        try {
          beardImageData = beardCtx.getImageData(0,0,PORTRAIT_CW,PORTRAIT_CH);
          _BEARD_HOOD_SOURCE_CACHE.set(beardKey,beardImageData);
          _beardHoodPerf.beardReads++;
        } catch (_) { /* Shared negotiation retains its safe error fallback. */ }
      }
      // Reuse only the same canonical, static draw; dynamic hoods and custom
      // preview composers keep their fresh readbacks. Beard-specific policy
      // is deliberately absent from this pristine cloth key.
      const clothKey = resultKey ? JSON.stringify([hoodKey,staticDeform,fixedWarp]) : null;
      let pristineCloth = clothKey ? _BEARD_HOOD_CLOTH_CACHE.get(clothKey) : null;
      if (pristineCloth) _beardHoodPerf.clothReadHits++;
      else if (clothKey) {
        try {
          pristineCloth = hoodCtx.getImageData(0,0,PORTRAIT_CW,PORTRAIT_CH);
          _BEARD_HOOD_CLOTH_CACHE.set(clothKey,pristineCloth);
          _beardHoodPerf.clothReads++;
        } catch (_) { /* Fall through to the normal readback/error handling. */ }
      }
      const stretch = cutoutApi.stretchHoodToRoots(hoodScratch, tuftRoots, {
        maxStretch:beardAuthoring.maxStretch,subdivision:beardAuthoring.subdivision,
        aboveInfluence:beardAuthoring.aboveInfluence,belowInfluence:beardAuthoring.belowInfluence,
        retainUnchangedImageData:true,pristineHoodImageData:pristineCloth
      });
      if (stretch.unchangedImageData) _beardHoodPerf.hoodReadHits++;
      const result = cutoutApi.negotiateBeardHood(beardScratch, hoodScratch, paintedBeardMask, hoodPolicy.mask,
        {hoodMoves:stretch.moves,permissionMode:hoodPolicy.mode,coneSpread:hoodPolicy.coneSpread,
          topConeSpread:hoodPolicy.topConeSpread,topUpConeSpread:hoodPolicy.topUpConeSpread,
          topDownConeLength:hoodPolicy.topDownConeLength,hoodAlphaFloor:hoodPolicy.alphaFloor,whiskerMask,
          requestMode:beardAuthoring.requestMode,beardImageData,unchangedHoodImageData:stretch.unchangedImageData,
          pristineHoodImageData:!stretch.applied && !stretch.error ? pristineCloth : null});
      if (!result.error) {
        negotiatedBeard = beardScratch;
        negotiatedHood = hoodScratch;
        negotiation = { ...result,maskPixels:result.approvedPixels,
          requestedRoots:stretch.requested,stretchedRoots:stretch.stretched,
          limitedRoots:stretch.limited,skippedRoots:stretch.missingRing,
          deformationError:stretch.error||null };
        if (resultKey && !stretch.error) _BEARD_HOOD_RESULT_CACHE.set(resultKey,{
          width:PORTRAIT_CW,height:PORTRAIT_CH*2,beard:beardScratch,hood:hoodScratch,stats:{...negotiation}});
      } else negotiationError=result.error;
    }
  }
  const drawNegotiatedBeard = () => negotiatedBeard
    ? ctx.drawImage(negotiatedBeard,0,0,PORTRAIT_CW,PORTRAIT_CH)
    : drawEmoteLayers(facialHairLayers);
  const _beardBelowHead = _BEARD_BELOW_HEAD_SPECIES.has(String(speciesId || '').toLowerCase().replace(/_/g, '-'));
  drawEmoteLayers(sideLeftLayers);
  if (_beardBelowHead) drawNegotiatedBeard();
  if (headUrl && !skipHeadSprite) { const img = imgMap.get(headUrl); if (img) drawLayerWithEmote(img, getPortraitXformPreset('B'), tintA, 1, headUrl); }
  const _isMaskSpecies = mouthImg && _isMouthMask(speciesId);
  drawEmoteLayers(rightSideHairLayers);
  if (!_beardBelowHead) drawNegotiatedBeard();
  drawEmoteLayers(frontHairLayers);
  drawEmoteLayers(eyesLayers);
  // Species anatomy is universally below hoods. Mashtzarr tusks are the sole
  // authored exception: above a hood, but still below an over-hood hat.
  const aboveHoodBelowHatUrLayers = urLayerSource.filter(l => l?.renderOrder === 'aboveHoodBelowHat');
  const normalUrLayers = urLayerSource.filter(l => l?.renderOrder !== 'aboveHoodBelowHat');
  // Kenkari mask species: draw ur-head layers onto an offscreen canvas then punch out the
  // mouth shape (destination-out) before compositing the result onto the main canvas.
  // All other species draw ur-head directly.
  if (_isMaskSpecies && normalUrLayers.length) {
    const { canvas: urOff, ctx: urCtx } = _getUrMaskCanvas(PORTRAIT_CW, PORTRAIT_CH);
    urCtx.clearRect(0, 0, PORTRAIT_CW, PORTRAIT_CH);
    const urXform = getPortraitXformPreset('B');
    for (const mid of normalUrLayers) {
      const activeUrl = isBlinkFrame ? (blinkOverlayUrlsByBase.get(mid.url) || mid.url) : mid.url;
      const img = imgMap.get(activeUrl) || imgMap.get(mid.url);
      if (!img) continue;
      if (emoteDeformedPts) {
        const { ax, ay, sx, sy } = urXform;
        const h = PORTRAIT_L * sy;
        const w = (img.naturalWidth / img.naturalHeight) * PORTRAIT_L * sx;
        const cx = PORTRAIT_CW / 2 + ay * PORTRAIT_L;
        const cy = PORTRAIT_CH / 2 - ax * PORTRAIT_L;
        _drawPortraitLayerWarped(urCtx, img, cx - w / 2, cy - h / 2, w, h, emoteNeutralPts, emoteDeformedPts, 4, 6);
      } else {
        drawPortraitLayer(urCtx, img, urXform, 'none');
      }
    }
    // Punch mouth shape out of the ur-head layer using destination-out.
    const { ax: _mx, ay: _my, sx: _msx, sy: _msy } = urXform;
    const _mh = PORTRAIT_L * _msy;
    const _mw = (mouthImg.naturalWidth / mouthImg.naturalHeight) * PORTRAIT_L * _msx;
    const _mcx = PORTRAIT_CW / 2 + _my * PORTRAIT_L;
    const _mcy = PORTRAIT_CH / 2 - _mx * PORTRAIT_L;
    urCtx.save();
    urCtx.globalCompositeOperation = 'destination-out';
    if (emoteDeformedPts) {
      _drawPortraitLayerWarped(urCtx, mouthImg, _mcx - _mw / 2, _mcy - _mh / 2, _mw, _mh, emoteNeutralPts, emoteDeformedPts, 4, 6);
    } else {
      urCtx.drawImage(mouthImg, _mcx - _mw / 2, _mcy - _mh / 2, _mw, _mh);
    }
    urCtx.restore();
    ctx.save();
    ctx.drawImage(urOff, 0, 0, PORTRAIT_CW, PORTRAIT_CH);
    ctx.restore();
  } else {
    for (const mid of normalUrLayers) {
      const activeUrl = isBlinkFrame ? (blinkOverlayUrlsByBase.get(mid.url) || mid.url) : mid.url;
      const img = imgMap.get(activeUrl) || imgMap.get(mid.url);
      if (img) drawLayerWithEmote(img, getPortraitXformPreset('B'), 'none', 1, activeUrl);
    }
  }
  // Non-mask species: mouth sprite overlays ur-head (drawn here so it sits above ur-head).
  if (mouthImg && !_isMaskSpecies) drawLayerWithEmote(mouthImg, getPortraitXformPreset('B'), 'none', mouthOpacity, mouthSpriteUrl);
  drawEmoteLayers(upperFaceLayers);
  drawEmoteLayers(elevatedEyeAccessoryLayers); // Above the head overlays, but still under every hat.
  drawEmoteLayers(hatUnderLayers);
  drawEmoteLayers(faceplateLayers);
  // The negotiated beard was drawn in its original location earlier.
  // Only the front hood is composited here; never redraw the beard above eyes,
  // head, cosmetics, or the face mask.
  if (negotiatedHood) {
    ctx.drawImage(negotiatedHood,0,0,PORTRAIT_CW,PORTRAIT_CH);
    canvas.hobunjiBeardHoodCutout = negotiation;
  } else if (negotiationError) {
    drawBreathingLayers(hoodLayers); // Safe fallback: no unapproved hood cuts after failed readback.
    canvas.hobunjiBeardHoodCutout = {applied:false,error:negotiationError};
  } else if (cutoutApi && hoodLayers.length && facialHairLayers.length
      && !hiddenCosmeticGroups.has(facialHair)
      && (paintedBeardMask?.runs?.length || tuftRoots?.length)) {
    // Existing legacy path: no explicit beard/hood arbitration was needed.
    const cloth = canvas.hobunjiBeardHoodTempCanvas || document.createElement('canvas');
    if (cloth.width !== PORTRAIT_CW) cloth.width = PORTRAIT_CW;
    if (cloth.height !== PORTRAIT_CH) cloth.height = PORTRAIT_CH;
    canvas.hobunjiBeardHoodTempCanvas = cloth;
    const clothContext = beardHoodReadContext(cloth);
    clothContext.clearRect(0,0,PORTRAIT_CW,PORTRAIT_CH);
    drawBreathingLayers(hoodLayers, clothContext);
    const stretch = cutoutApi.stretchHoodToRoots(cloth, tuftRoots, {
      maxStretch:beardAuthoring.maxStretch,subdivision:beardAuthoring.subdivision,
      aboveInfluence:beardAuthoring.aboveInfluence,belowInfluence:beardAuthoring.belowInfluence
    });
    const result = cutoutApi.applyToHood(cloth, paintedBeardMask);
    ctx.drawImage(cloth,0,0,PORTRAIT_CW,PORTRAIT_CH);
    canvas.hobunjiBeardHoodCutout = {applied:result.applied,maskPixels:result.cutPixels,
      requestedRoots:stretch.requested,stretchedRoots:stretch.stretched,
      limitedRoots:stretch.limited,skippedRoots:stretch.missingRing,deformationError:stretch.error||null};
  } else {
    drawBreathingLayers(hoodLayers);
  }
  drawEmoteLayers(tangLayers); // Same warp as the band they continue, which sits under the hood.
  if (!hat?.maskOnTop) drawEmoteLayers(maskLayers); // Face masks sit over the hood opening in the front portrait (hood first, mask on top).
  part('body', pauldronLayers.length);
  if (!headCosmeticsOnly) drawEmoteLayers(pauldronLayers);
  part('head', aboveHoodBelowHatUrLayers.length + hatOverLayers.length);
  for (const mid of aboveHoodBelowHatUrLayers) {
    const activeUrl = isBlinkFrame ? (blinkOverlayUrlsByBase.get(mid.url) || mid.url) : mid.url;
    const img = imgMap.get(activeUrl) || imgMap.get(mid.url);
    if (img) drawLayerWithEmote(img, getPortraitXformPreset('B'), 'none', 1, activeUrl);
  }
  drawEmoteLayers(hatOverLayers);
  if (hat?.maskOnTop) drawEmoteLayers(maskLayers);
  if (layerRecorder) ctx = layerRecorder.finish();
  if (_needsScale) ctx.restore();
}

// ── Cosmetic config parsing ────────────────────────────────

function portraitRelPath(url) {
  if (!url) return url;
  if (url.startsWith('./assets/')) return url.slice('./assets/'.length);
  return url;
}

function portraitCategoryForEntry(entry) {
  const path = (entry.path || '').toLowerCase();
  const name = (entry.id.split('::').pop() || '').toLowerCase();
  if (path.includes('/headhair/') || path.includes('headhair/')) return 'hair';
  if (path.includes('/eyes/')     || path.includes('eyes/'))     return 'eyes';
  if (path.includes('/facialhair/') || path.includes('facialhair/')) return 'facialhair';
  if (name.includes('eye')) return 'eyes';
  if (name.includes('beard') || name.includes('stache') || name.includes('whisker') || name.includes('facial')) return 'facialhair';
  return 'hair';
}

/**
 * Extract portrait layer descriptors from a cosmetic JSON `parts` block.
 * paletteLayerMap (optional): maps layerRole names to palette color keys.
 */
function _extractLayersFromParts(partsJson, paletteLayerMap, allowNonPortraitAssets = false) {
  if (!partsJson || typeof partsJson !== 'object') return [];
  const layers = [];
  const head = partsJson.head;
  if (head) {
    if (head.layers) {
      for (const [layerName, layer] of Object.entries(head.layers)) {
        const xf =
          (layer.spriteStyle && layer.spriteStyle.base && layer.spriteStyle.base.xform && layer.spriteStyle.base.xform.head) ||
          (layer.spriteStyle && layer.spriteStyle.xform && layer.spriteStyle.xform.head) || {};
        const imgUrl = layer.image && layer.image.url;
        if (imgUrl) {
          const layerRole = layer.layerRole || null;
          const paletteColorKey = (layerRole && paletteLayerMap) ? (paletteLayerMap[layerRole] || null) : null;
          layers.push({
            url: portraitRelPath(imgUrl),
            ...(layer?.behindImage?.hidden ? { behindUrl: '' } : layer?.behindImage?.url ? { behindUrl: portraitRelPath(layer.behindImage.url) } : {}), // Keep rear-only artwork attached to its matching front layer and material role; hidden drops the layer from behind.
            ...(layer.image?.frame ? { frame: { ...layer.image.frame } } : {}), // Padded PNG (big hats): where the standard layer canvas sits inside it.
            ...(layer?.behindImage?.frame ? { behindFrame: { ...layer.behindImage.frame } } : {}),
            ax:  xf.ax     ?? 0,
            ay:  xf.ay     ?? 0,
            sx:  xf.scaleX ?? 1,
            sy:  xf.scaleY ?? 1,
            pos: layerName === 'back' ? 'back' : 'front',
            paletteColorKey,
            layerRole, // Lets layered renderers (fur-hood stack) keep exposed wearer anatomy in its authored place.
            pixelDye: layer.pixelDye || null,
            materialKind: layer.materialKind || null, // Per-layer hybrid material survives cosmetic portrait layer extraction.
            ...(layer.overHoodAnatomy === true ? { overHoodAnatomy: true } : {}), // See hoodRedrawsAnatomy.
            xformPreset: 'B',
          });
        }
      }
    } else if (head.image) {
      const xf = (head.spriteStyle && head.spriteStyle.xform && head.spriteStyle.xform.head) || {};
      const imgUrl = head.image.url;
      if (imgUrl) {
        layers.push({
          url: portraitRelPath(imgUrl),
          ax:  xf.ax     ?? 0,
          ay:  xf.ay     ?? 0,
          sx:  xf.scaleX ?? 1,
          sy:  xf.scaleY ?? 1,
          pos: 'front',
          xformPreset: 'B',
        });
      }
    }
  }
  // Portrait torso/arm clothing layers are identified by their '/portrait/' asset paths.
  if (!layers.length) {
    for (const [partName, partDef] of Object.entries(partsJson)) {
      const partLayers = partDef && partDef.layers ? partDef.layers : null;
      if (!partLayers || typeof partLayers !== 'object') continue;
      for (const [layerName, layer] of Object.entries(partLayers)) {
        const imgUrl = layer?.image?.url;
        if (!imgUrl || (!allowNonPortraitAssets && !String(imgUrl).toLowerCase().includes('/portrait/'))) continue; // Most clothing keeps portrait art in /portrait/; explicit portraitAssets configs may intentionally use another authored folder.
        const xf =
          layer?.spriteStyle?.base?.xform?.[partName] ||
          layer?.spriteStyle?.base?.xform?.head ||
          layer?.spriteStyle?.xform?.[partName] ||
          layer?.spriteStyle?.xform?.head ||
          {};
        const layerRole = layer.layerRole || null;
        const paletteColorKey = (layerRole && paletteLayerMap) ? (paletteLayerMap[layerRole] || null) : null;
        layers.push({
          url: portraitRelPath(imgUrl),
          ax:  xf.ax     ?? 0,
          ay:  xf.ay     ?? 0,
          sx:  xf.scaleX ?? xf.scaleMulX ?? 1,
          sy:  xf.scaleY ?? xf.scaleMulY ?? 1,
          pos: layerName === 'back' ? 'back' : 'front',
          paletteColorKey,
          materialKind: layer.materialKind || null, // Future torso/arm hybrid articles use the same layer-specific material override.
          xformPreset: 'B',
        });
      }
    }
  }
  return layers.flatMap(layer => layer.pixelDye ? [
    layer,
    { ...layer, pixelDyeOnly: true, paletteColorKey: layer.pixelDye.paletteColorKey || 'C' },
  ] : [layer]);
}

/**
 * Return the correct layer list for an option given the current fighter.
 * Falls back to option.layers when no matching variant exists.
 */
function _speciesIdForms(speciesId) {
  const raw = String(speciesId || '').trim();
  if (!raw) return [];
  const hyphen = raw.replace(/_/g, '-');
  const under = hyphen.replace(/-/g, '_');
  return [...new Set([raw, hyphen, under])];
}

function _speciesParentChain(speciesId) {
  const out = [];
  const seen = new Set();
  let cur = String(speciesId || '').trim();
  while (cur) {
    const key = _normalizeSpeciesKey(cur);
    if (seen.has(key)) break;
    seen.add(key);
    const parent = LAST_SPECIES_DATA_BY_ID[key]?.parentSpecies || LAST_SPECIES_DATA_BY_ID[cur]?.parentSpecies;
    if (!parent) break;
    out.push(parent);
    cur = parent;
  }
  return out;
}

function _fallbackNeighborSpecies(speciesId, gender, kind) {
  const groups = LAST_COSMETIC_FALLBACK_GROUPS;
  if (!groups || typeof groups !== 'object') return [];
  const normalizedSpecies = _normalizeSpeciesKey(speciesId);
  const normalizedGender = String(gender || '').toLowerCase();
  if (kind === 'body') {
    for (const group of (groups.bodyGroups || [])) {
      const members = Array.isArray(group?.members) ? group.members : [];
      const self = members.find(member =>
        _normalizeSpeciesKey(member?.species) === normalizedSpecies &&
        String(member?.gender || '').toLowerCase() === normalizedGender &&
        Number.isFinite(Number(member?.position))
      );
      if (!self) continue;
      const selfPos = Number(self.position);
      return members
        .filter(member => Number.isFinite(Number(member?.position)))
        .sort((a, b) => Math.abs(Number(a.position) - selfPos) - Math.abs(Number(b.position) - selfPos))
        .filter(member => !(
          _normalizeSpeciesKey(member?.species) === normalizedSpecies &&
          String(member?.gender || '').toLowerCase() === normalizedGender
        ))
        .map(member => ({ speciesId: member.species, gender: member.gender }))
        .filter(member => member.speciesId && member.gender);
    }
    return [];
  }

  for (const group of (groups.headGroups || [])) {
    const members = Array.isArray(group?.members) ? group.members : [];
    const self = members.find(member =>
      _normalizeSpeciesKey(member?.species) === normalizedSpecies &&
      Number.isFinite(Number(member?.position))
    );
    if (!self) continue;
    const selfPos = Number(self.position);
    return members
      .filter(member => Number.isFinite(Number(member?.position)))
      .sort((a, b) => Math.abs(Number(a.position) - selfPos) - Math.abs(Number(b.position) - selfPos))
      .filter(member => _normalizeSpeciesKey(member?.species) !== normalizedSpecies)
      .map(member => ({ speciesId: member.species, gender: normalizedGender }))
      .filter(member => member.speciesId && member.gender);
  }
  return [];
}

function portraitVariantKeysForFighter(fighter, option) {
  const speciesId = _normalizeSpeciesKey(fighter?.speciesId);
  const gender = String(fighter?.gender || '').trim().toLowerCase();
  if (!speciesId || !gender) return [];
  const otherGender = gender === 'male' ? 'female' : 'male';
  const kind = (option?.slot === 'torso' || option?.slot === 'overwear' || option?.slot === 'pauldron') ? 'body' : 'head';
  const candidates = [];
  const seenSpeciesGender = new Set();
  const pushCandidate = (candidateSpecies, candidateGender) => {
    const speciesForms = _speciesIdForms(candidateSpecies);
    if (!speciesForms.length || !candidateGender) return;
    const speciesKey = _normalizeSpeciesKey(speciesForms[0]);
    const genderKey = String(candidateGender || '').toLowerCase();
    const dedupeKey = `${speciesKey}::${genderKey}`;
    if (seenSpeciesGender.has(dedupeKey)) return;
    seenSpeciesGender.add(dedupeKey);
    candidates.push({ speciesForms, gender: genderKey });
  };

  pushCandidate(speciesId, gender);
  if (option?.fallbackVariantByGender) {
    // Garments explicitly naming a gender fallback choose the wearer's own gender first,
    // then inherited species of that gender, never an unrelated neighbor's opposite gender.
    for (const parentSpeciesId of _speciesParentChain(speciesId)) pushCandidate(parentSpeciesId, gender);
  } else {
    if (kind === 'head') pushCandidate(speciesId, otherGender);
    for (const parentSpeciesId of _speciesParentChain(speciesId)) {
      pushCandidate(parentSpeciesId, gender);
      if (kind === 'head') pushCandidate(parentSpeciesId, otherGender);
    }
    for (const neighbor of _fallbackNeighborSpecies(speciesId, gender, kind)) {
      pushCandidate(neighbor.speciesId, neighbor.gender);
      if (kind === 'head') pushCandidate(neighbor.speciesId, otherGender);
    }
  }

  const keys = [];
  for (const candidate of candidates) {
    for (const speciesForm of candidate.speciesForms) keys.push(`${speciesForm}_${candidate.gender}`);
  }
  const fallbackKey = option?.fallbackVariantByGender?.[gender]; // Used only when no same-gender wearer/parent art was authored.
  if (typeof fallbackKey === 'string' && fallbackKey) keys.push(fallbackKey);
  return [...new Set(keys)];
}

function resolveOptionLayers(option, fighter) {
  if (!option) return [];
  // Prize cosmetics with partial art must never inherit the nearest species' portrait layers.
  if (option.onlyExactSpeciesVariant) return (fighter && option.variantLayers?.[fighter.speciesId + '_' + fighter.gender]) || [];
  const vl = option.variantLayers;
  if (vl && fighter) {
    for (const key of portraitVariantKeysForFighter(fighter, option)) {
      const resolved = vl[key];
      if (resolved && resolved.length) return _withoutBorrowedAnatomy(resolved, key, fighter);
    }
  }
  return option.layers || [];
}

// Exposed/exposedSkin layers (e.g. a mashtzarr hood's ear/tusk/trunk) are the
// owning species' own anatomy. A wearer may inherit them from its own variant
// or its parent species' (mammakhbuur -> mashtzarr), but never from a
// fallback-group neighbour: kenkari borrowing the mashtzarr fur hood must not
// grow a trunk. Filtered arrays are cached so per-render calls never allocate.
const _BORROWED_ANATOMY_CACHE = new WeakMap();
function _withoutBorrowedAnatomy(layers, variantKey, fighter) {
  if (!layers.some(layer => layer?.layerRole === 'exposed' || layer?.layerRole === 'exposedSkin')) return layers;
  const owner = _normalizeSpeciesKey(String(variantKey).replace(/_(male|female)$/i, ''));
  const wearer = _normalizeSpeciesKey(fighter?.speciesId);
  if (owner === wearer || _speciesParentChain(wearer).some(parent => _normalizeSpeciesKey(parent) === owner)) return layers;
  let filtered = _BORROWED_ANATOMY_CACHE.get(layers);
  if (!filtered) {
    filtered = layers.filter(layer => layer?.layerRole !== 'exposed' && layer?.layerRole !== 'exposedSkin');
    _BORROWED_ANATOMY_CACHE.set(layers, filtered);
  }
  return filtered;
}

function resolveBeardHoodAuthoring(option, fighter) {
  if (!option) return {mask:null,whiskers:null,requestMode:null,roots:[],maxStretch:36,subdivision:4,aboveInfluence:100,belowInfluence:100};
  const cutout = window.PortraitBeardHoodCutout;
  if (fighter) {
    const keys=portraitVariantKeysForFighter(fighter, option);
    for (const key of keys) {
      // Prefer variant artwork, but an EXACT species/gender may also author
      // only cutout metadata while reusing a shared beard PNG. Never inherit
      // another species' metadata from a fallback without matching artwork.
      const exactSharedArt=key===keys[0]&&option.layers?.length&&(
        Object.prototype.hasOwnProperty.call(option.variantHoodCutoutMasks||{},key)
        ||Object.prototype.hasOwnProperty.call(option.variantHoodTuftRoots||{},key)
        ||Object.prototype.hasOwnProperty.call(option.variantHoodTuftMaxStretch||{},key)
        ||Object.prototype.hasOwnProperty.call(option.variantHoodTuftSubdivision||{},key)
        ||Object.prototype.hasOwnProperty.call(option.variantHoodWhiskerMasks||{},key)
        ||Object.prototype.hasOwnProperty.call(option.variantHoodCutoutRequestModes||{},key)
      );
      if (!option.variantLayers?.[key]?.length && !exactSharedArt) continue;
      return {
        mask:option.variantHoodCutoutMasks?.[key] ?? option.hoodCutoutMask ?? null,
        whiskers:option.variantHoodWhiskerMasks?.[key] ?? option.hoodWhiskerMask ?? null,
        requestMode:option.variantHoodCutoutRequestModes?.[key] ?? option.hoodCutoutRequestMode ?? null,
        roots:cutout?.normalizeRoots(option.variantHoodTuftRoots?.[key] ?? option.hoodTuftRoots),
        maxStretch:Number.isFinite(option.variantHoodTuftMaxStretch?.[key])
          ? option.variantHoodTuftMaxStretch[key] : option.hoodTuftMaxStretch,
        subdivision:cutout?.normalizeSubdivision(
          option.variantHoodTuftSubdivision?.[key] ?? option.hoodTuftSubdivision),
        aboveInfluence:cutout?.normalizeVerticalInfluence(
          option.variantHoodTuftAboveInfluence?.[key] ?? option.hoodTuftAboveInfluence),
        belowInfluence:cutout?.normalizeVerticalInfluence(
          option.variantHoodTuftBelowInfluence?.[key] ?? option.hoodTuftBelowInfluence),
      };
    }
  }
  return {mask:option.hoodCutoutMask||null,whiskers:option.hoodWhiskerMask||null,
    requestMode:option.hoodCutoutRequestMode||null,
    roots:cutout?.normalizeRoots(option.hoodTuftRoots)||[],
    maxStretch:option.hoodTuftMaxStretch,
    subdivision:cutout?.normalizeSubdivision(option.hoodTuftSubdivision),
    aboveInfluence:cutout?.normalizeVerticalInfluence(option.hoodTuftAboveInfluence),
    belowInfluence:cutout?.normalizeVerticalInfluence(option.hoodTuftBelowInfluence)};
}

function resolveHoodBeardPolicy(option, fighter) {
  const api=window.PortraitBeardHoodCutout;
  if (!option) return {mask:null,mode:'auto',coneSpread:0,
    topConeSpread:null,topUpConeSpread:0,topDownConeLength:200,alphaFloor:242};
  let mask=option.beardCutoutAllowedMask??null;
  let mode=option.beardCutoutPermissionMode;
  let spread=option.beardCutoutConeSpread;
  let topSpread=option.beardCutoutTopConeSpread; // A missing value leaves existing whisker priority unchanged.
  let topUpSpread=option.beardCutoutTopUpConeSpread; // Independent widening above the top inner rim.
  let topDownLength=option.beardCutoutTopDownConeLength; // Per-rim vertical reach of the drooping lower cone.
  let floor=option.beardCutoutPaintAlphaFloor; // 8-bit near-opaque hood paint / automatic ring threshold.
  if (fighter) {
    for(const key of portraitVariantKeysForFighter(fighter,option)){
      const hasMode=Object.prototype.hasOwnProperty.call(option.variantBeardCutoutPermissionMode||{},key);
      const hasMask=Object.prototype.hasOwnProperty.call(option.variantBeardCutoutAllowedMasks||{},key);
      const hasSpread=Object.prototype.hasOwnProperty.call(option.variantBeardCutoutConeSpread||{},key);
      const hasTopSpread=Object.prototype.hasOwnProperty.call(option.variantBeardCutoutTopConeSpread||{},key);
      const hasTopUpSpread=Object.prototype.hasOwnProperty.call(option.variantBeardCutoutTopUpConeSpread||{},key);
      const hasTopDownLength=Object.prototype.hasOwnProperty.call(option.variantBeardCutoutTopDownConeLength||{},key);
      const hasFloor=Object.prototype.hasOwnProperty.call(option.variantBeardCutoutPaintAlphaFloor||{},key);
      if(!hasMode&&!hasMask&&!hasSpread&&!hasTopSpread&&!hasTopUpSpread&&!hasTopDownLength&&!hasFloor)continue;
      if(hasMask)mask=option.variantBeardCutoutAllowedMasks[key];
      if(hasMode)mode=option.variantBeardCutoutPermissionMode[key];
      if(hasSpread)spread=option.variantBeardCutoutConeSpread[key];
      if(hasTopSpread)topSpread=option.variantBeardCutoutTopConeSpread[key];
      if(hasTopUpSpread)topUpSpread=option.variantBeardCutoutTopUpConeSpread[key];
      if(hasTopDownLength)topDownLength=option.variantBeardCutoutTopDownConeLength[key];
      if(hasFloor)floor=option.variantBeardCutoutPaintAlphaFloor[key];
      break;
    }
  }
  const resolvedMode=['auto','painted','all'].includes(mode)
    ? mode : (mask?'painted':'auto'); // Existing authored masks remain painted; absent policies use a generated cone.
  return {mask,mode:resolvedMode,coneSpread:api?.normalizeConeSpread(spread)??0,
    topConeSpread:topSpread==null?null:(api?.normalizeConeSpread(topSpread)??0),
    topUpConeSpread:api?.normalizeConeSpread(topUpSpread)??0,
    topDownConeLength:api?.normalizeCoverLength(topDownLength)??200,
    alphaFloor:api?.alphaFloor(floor??242,242)??242};
}

function portraitOptionFromJson(entry, json) {
  const label    = (json.meta && json.meta.name) || entry.id.split('::').pop().replace(MAO_AO_SHORT_ID_PREFIX_RE, '').replace(/_/g, ' ');
  const tintSlot = (json.appearance && json.appearance.bodyColors && json.appearance.bodyColors[0]) || null;
  const shortId  = entry.id.split('::').pop().replace(MAO_AO_SHORT_ID_PREFIX_RE, '');

  const paletteLayerMap = (json.palette && json.palette.layers) ? json.palette.layers : null;

  // Extract default layers from the top-level parts block.
  const allowNonPortraitAssets = json.portraitAssets === true; // Explicit opt-in for cosmetics whose authored portrait PNGs live outside a literal /portrait/ folder.
  const layers = _extractLayersFromParts(json.parts, paletteLayerMap, allowNonPortraitAssets);

  // Extract per-species-gender variant layers from the speciesVariants block.
  // Keys are "{speciesId}_{genderKey}" (e.g. "mao-ao_male", "kenkari_female").
  const variantLayers = {};
  if (json.speciesVariants && typeof json.speciesVariants === 'object') {
    for (const [variantKey, variantData] of Object.entries(json.speciesVariants)) {
      const vLayers = _extractLayersFromParts(variantData && variantData.parts, paletteLayerMap, allowNonPortraitAssets);
      if (vLayers.length) variantLayers[variantKey] = vLayers;
    }
  }

  const colorRange = json.colorRange || null;
  const tags = Array.isArray(json.tags) ? json.tags : [];
  const dyeableTintTags = window.SCRATCHBONES_CONFIG?.game?.portrait?.dyeableTintTags || {};
  const taggedTintSlot = Object.entries(dyeableTintTags)
    .find(([, tag]) => typeof tag === 'string' && tags.includes(tag))?.[0] || null;
  const materialTag = (typeof json.material === 'string' && json.material.trim())
    ? json.material.trim().toLowerCase()
    : (tags.find(tag => typeof tag === 'string' && tag.toLowerCase().startsWith('material:')) || '')
      .split(':')[1]
      ?.trim()
      ?.toLowerCase()
      || null;
  const resolvedTintSlot = taggedTintSlot || (
                           json.slot === 'hat' && colorRange ? 'HAT'
                         : json.slot === 'hood' && colorRange ? 'HOOD'
                         : json.slot === 'mask' && colorRange ? 'MASK'
                         : json.slot === 'torso' && colorRange ? 'TORSO'
                         : !json.appearance && colorRange ? 'CLOTH'
                         : json.slot === 'hood' && !json.appearance ? (json.tintSlot ?? 'HOOD')
                         : !json.appearance && json.tintSlot != null ? json.tintSlot
                         : json.slot === 'torso' && !json.appearance ? 'TORSO'
                         : tintSlot);
  const hairSlot = json.hairSlot || null; // 'front' | 'back' | 'side' | 'side-L'
  const portraitSlot = json.portraitSlot || null; // 'eyes' | 'upperFace' | 'facialHair' | 'hairFront' | 'hairBack' | 'hairSide' | 'hairSideL'
  const fallbackVariantByGender = json.fallbackVariantByGender || null; // Shared with clothing previews.
  const onlyExactSpeciesVariant = json.onlyExactSpeciesVariant === true; // Used by incomplete-variant equipment such as Bzabag's prize helm.
  const rewardOnly = json.rewardOnly === true; // Authored quest prizes may be equipped explicitly but must not be randomly assigned.
  const hoodLayering = json.hoodLayering || null; // 'under' means hat renders under hood; default is over
  const specialHeadwearRules = json.specialHeadwearRules !== false; // False makes low-profile pieces behave like ordinary baked head cosmetics.
  const wornOverrides = Array.isArray(json.wornOverrides) ? json.wornOverrides : null; // Parts of this article that other worn clothing replaces (see _hiddenMaterialKinds).
  const maskOnTop = json.maskOnTop === true; // A worn face mask draws over this hat instead of under it.
  const originalId = (json.appearance && json.appearance.originalId) || null;
  const alternateSlots = json.alternateSlots || null; // Other slots this article can be worn in, each with its own wornOverrides.
  const maskApi = window.PortraitBeardHoodCutout;
  const hoodCutoutMask = maskApi?.normalizeMask?.(json.hoodCutoutMask) || null;
  const hoodWhiskerMask = maskApi?.normalizeMask?.(json.hoodWhiskerMask) || null;
  const hoodCutoutRequestMode = ['silhouette','painted'].includes(json.hoodCutoutRequestMode)
    ? json.hoodCutoutRequestMode : null; // Each beard's own art supplies the automatic request. // Priority whisker pixels belong to beard cosmetic.
  const variantHoodCutoutRequestModes = {}; // Variant metadata can switch request shape without copying another beard mask.
  const variantHoodWhiskerMasks = {}; // Shared/variant whisker paint is independent from normal requests. // Authored in front-portrait coordinates, independent of beard art tint.
  const hoodTuftRoots = maskApi?.normalizeRoots?.(json.hoodTuftRoots) || []; // Optional inner-ring stretch targets, not extra beard geometry.
  const hoodTuftMaxStretch = json.hoodTuftMaxStretch != null && Number.isFinite(Number(json.hoodTuftMaxStretch))
    ? Math.max(0,Math.min(64,Number(json.hoodTuftMaxStretch))) : 36; // Fractional displacement budget: 0 disables, no sudden all-or-nothing threshold.
  const hoodTuftSubdivision = maskApi?.normalizeSubdivision?.(json.hoodTuftSubdivision) ?? 4; // 1 broad to 16 local; 4 matches earlier deformation.
  const hoodTuftAboveInfluence = maskApi?.normalizeVerticalInfluence?.(json.hoodTuftAboveInfluence) ?? 100; // Above the marker; defaults to full legacy deformation.
  const hoodTuftBelowInfluence = maskApi?.normalizeVerticalInfluence?.(json.hoodTuftBelowInfluence) ?? 100; // Below the marker; independently controlled.
  const variantHoodTuftAboveInfluence = {}; // Optional per-variant upper falloff strength.
  const variantHoodTuftBelowInfluence = {}; // Optional per-variant lower falloff strength.
  const variantHoodTuftSubdivision = {}; // Individual variant beard art can set its own influence locality.
  const variantHoodTuftMaxStretch = {}; // Species-specific settings, when explicitly authored.
  const variantHoodTuftRoots = {}; // Species-specific tuft positions match the same resolved beard artwork.
  const beardCutoutAllowedMask = maskApi?.normalizeMask?.(json.beardCutoutAllowedMask) || null;
  const beardCutoutPermissionMode = ['auto','painted','all'].includes(json.beardCutoutPermissionMode)
    ? json.beardCutoutPermissionMode : null; // Missing field selects painted if an authored mask exists, otherwise auto.
  const beardCutoutConeSpread = maskApi?.normalizeConeSpread?.(json.beardCutoutConeSpread) ?? 0; // Cone expansion below detected inner ring.
  const beardCutoutTopConeSpread = json.beardCutoutTopConeSpread == null ? null
    : (maskApi?.normalizeConeSpread?.(json.beardCutoutTopConeSpread)??0); // Optional upper cover cone; legacy hoods have none.
  const beardCutoutTopUpConeSpread = maskApi?.normalizeConeSpread?.(json.beardCutoutTopUpConeSpread)??0; // Independent cone widening ABOVE the overhang.
  const beardCutoutTopDownConeLength = maskApi?.normalizeCoverLength?.(json.beardCutoutTopDownConeLength)??200; // Maximum downward droop before lower rim.
  const beardCutoutPaintAlphaFloor = maskApi?.alphaFloor?.(json.beardCutoutPaintAlphaFloor??242,242) ?? 242; // Hood painting and automatic ring share an 8-bit opacity floor.
  const variantBeardCutoutPermissionMode = {}; // Explicit variant choice of auto/painted/allow-all.
  const variantBeardCutoutConeSpread = {}; // Per-variant expansion rate.
  const variantBeardCutoutTopConeSpread = {}; // Species-specific downward upper-rim cone widening.
  const variantBeardCutoutTopUpConeSpread = {}; // Species-specific upward widening.
  const variantBeardCutoutTopDownConeLength = {}; // Species-specific downward length cap.
  const variantBeardCutoutPaintAlphaFloor = {}; // Per-species hood opacity threshold. // A hood-owned removal permission mask; null is legacy fully-removable.
  const variantBeardCutoutAllowedMasks = {}; // Explicit empty masks mean this hood variant forbids all beard penetration.
  const variantHoodCutoutMasks = {}; // Stored per species/gender when the cosmetic supplies variant artwork.
  for (const [key, value] of Object.entries(json.speciesVariants || {})) {
    const mask = maskApi?.normalizeMask?.(value?.hoodCutoutMask);
    const whiskers = maskApi?.normalizeMask?.(value?.hoodWhiskerMask);
    if (whiskers) variantHoodWhiskerMasks[key]=whiskers;
    if (['silhouette','painted'].includes(value?.hoodCutoutRequestMode))
      variantHoodCutoutRequestModes[key]=value.hoodCutoutRequestMode;
    if (mask) variantHoodCutoutMasks[key] = mask; // An explicitly empty variant mask clears the shared cutout.
    const allowed = maskApi?.normalizeMask?.(value?.beardCutoutAllowedMask);
    if (allowed) variantBeardCutoutAllowedMasks[key] = allowed;
    if (['auto','painted','all'].includes(value?.beardCutoutPermissionMode))
      variantBeardCutoutPermissionMode[key]=value.beardCutoutPermissionMode;
    if (value?.beardCutoutConeSpread != null)
      variantBeardCutoutConeSpread[key]=maskApi?.normalizeConeSpread?.(value.beardCutoutConeSpread)??0;
    if (Object.prototype.hasOwnProperty.call(value||{},'beardCutoutTopConeSpread'))
      variantBeardCutoutTopConeSpread[key]=value.beardCutoutTopConeSpread==null
        ? null : (maskApi?.normalizeConeSpread?.(value.beardCutoutTopConeSpread)??0); // null explicitly disables shared upper cover.
    if (value?.beardCutoutTopUpConeSpread != null)
      variantBeardCutoutTopUpConeSpread[key]=maskApi?.normalizeConeSpread?.(value.beardCutoutTopUpConeSpread)??0;
    if (value?.beardCutoutTopDownConeLength != null)
      variantBeardCutoutTopDownConeLength[key]=maskApi?.normalizeCoverLength?.(value.beardCutoutTopDownConeLength)??200;
    if (value?.beardCutoutPaintAlphaFloor != null)
      variantBeardCutoutPaintAlphaFloor[key]=maskApi?.alphaFloor?.(value.beardCutoutPaintAlphaFloor,242)??242;
    if (Array.isArray(value?.hoodTuftRoots))
      variantHoodTuftRoots[key] = maskApi?.normalizeRoots?.(value.hoodTuftRoots) || []; // [] explicitly disables inherited shared corners.
    if (Number.isFinite(Number(value?.hoodTuftMaxStretch)) && value?.hoodTuftMaxStretch != null)
      variantHoodTuftMaxStretch[key] = Math.max(0,Math.min(64,Number(value.hoodTuftMaxStretch)));
    if (value?.hoodTuftSubdivision != null)
      variantHoodTuftSubdivision[key] = maskApi?.normalizeSubdivision?.(value.hoodTuftSubdivision) ?? 4;
    if (value?.hoodTuftAboveInfluence != null)
      variantHoodTuftAboveInfluence[key] = maskApi?.normalizeVerticalInfluence?.(value.hoodTuftAboveInfluence) ?? 100;
    if (value?.hoodTuftBelowInfluence != null)
      variantHoodTuftBelowInfluence[key] = maskApi?.normalizeVerticalInfluence?.(value.hoodTuftBelowInfluence) ?? 100;
  }
  const result = { id: shortId, label, alternateSlots, tintSlot: resolvedTintSlot, layers, variantLayers, fallbackVariantByGender, slot: json.slot || null, portraitSlot, colorRange, hairSlot, tags, materialTag, hoodLayering, specialHeadwearRules, wornOverrides, maskOnTop, originalId, onlyExactSpeciesVariant, rewardOnly, hoodCutoutMask, variantHoodCutoutMasks, hoodTuftRoots, variantHoodTuftRoots, hoodTuftMaxStretch, variantHoodTuftMaxStretch, hoodTuftSubdivision, variantHoodTuftSubdivision,
    hoodTuftAboveInfluence, hoodTuftBelowInfluence,
    variantHoodTuftAboveInfluence, variantHoodTuftBelowInfluence,
    beardCutoutAllowedMask, variantBeardCutoutAllowedMasks,
    beardCutoutPermissionMode,variantBeardCutoutPermissionMode,
    beardCutoutConeSpread,variantBeardCutoutConeSpread,
    beardCutoutTopConeSpread,variantBeardCutoutTopConeSpread,
    beardCutoutTopUpConeSpread,variantBeardCutoutTopUpConeSpread,
    beardCutoutTopDownConeLength,variantBeardCutoutTopDownConeLength,
    beardCutoutPaintAlphaFloor,variantBeardCutoutPaintAlphaFloor,
    hoodWhiskerMask,variantHoodWhiskerMasks,
    hoodCutoutRequestMode,variantHoodCutoutRequestModes };
  if (alternateSlots) portraitAlternateSlotOptions.set(shortId, result);
  return result;
}

const portraitSpeciesLoadStatus = { phase: 'idle', loaded: 0, retryCount: 0, lastError: null }; // Copied by Pixel Probe; species failures must not be cached as a complete portrait registry.
async function loadPortraitSpeciesJson(url) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await fetchPortraitJson(url, attempt ? { cache: 'reload' } : undefined);
    } catch (error) {
      if (attempt) throw error;
      portraitSpeciesLoadStatus.retryCount++;
    }
  }
}
window.portraitSpeciesLoadSnapshot = () => ({ ...portraitSpeciesLoadStatus, fighters: FIGHTERS.map(fighter => `${fighter.speciesId}:${fighter.gender}`), latestChange: 'Species data retries transient failures; incomplete registries are rejected instead of silently turning a saved character into Mao’ao.' });

/**
 * Fetch cosmetics index and all appearance entries.
 * Returns { hairOptions, eyesOptions, facialHairOptions, indexEntries, optionCache }.
 * Throws on unrecoverable failure.
 */
async function loadPortraitCosmetics(configBase) {
  const indexBaseUrl = new URL(configBase + 'cosmetics/index.json', window.location.href).toString();
  const data = await fetchPortraitJson(indexBaseUrl);

  const allEntries = (data.entries || []).filter(e => e.id && (e.id.startsWith('appearance::') || !e.id.includes('::')));
  const pathToEntries = new Map();
  for (const entry of allEntries) {
    if (!pathToEntries.has(entry.path)) pathToEntries.set(entry.path, []);
    pathToEntries.get(entry.path).push(entry);
  }

  const optionCache  = new Map();
  const indexEntries = [];

  await Promise.all([...pathToEntries.entries()].map(async ([path, entries]) => {
    const jsonUrl = new URL(path, indexBaseUrl).toString();
    let json;
    try {
      json = await fetchPortraitJson(jsonUrl);
    } catch (e) {
      console.warn('[portrait] Could not load cosmetic JSON:', path, e);
      return;
    }
    for (const entry of entries) {
      const opt = portraitOptionFromJson(entry, json);
      if (opt.layers.length || Object.keys(opt.variantLayers).length) {
        optionCache.set(entry.id, opt);
        if (!entry.legacyOnly) indexEntries.push(entry); // Old save IDs resolve through optionCache without becoming duplicate selectable hats.
      }
    }
  }));

  // Build categorised option arrays (unfiltered — callers may apply species filtering)
  const hairFrontOptions  = [{ id: 'none', label: 'No Front Hair',  tintSlot: null, layers: [] }];
  const hairBackOptions   = [{ id: 'none', label: 'No Back Hair',   tintSlot: null, layers: [] }];
  const hairSideOptions   = [{ id: 'none', label: 'No Side Hair (R)',  tintSlot: null, layers: [] }];
  const hairSideLOptions  = [{ id: 'none', label: 'No Side Hair (L)',  tintSlot: null, layers: [] }];
  const eyesOptions       = [{ id: 'none', label: 'No Eye Mark',    tintSlot: null, layers: [] }];
  const facialHairOptions = [{ id: 'none', label: 'No Facial Hair', tintSlot: null, layers: [] }];
  const upperFaceOptions = [{ id: 'none', label: 'No Upper Face', tintSlot: null, layers: [] }];
  const hatOptions        = [{ id: 'none', label: 'No Hat',         tintSlot: null, layers: [] }];
  const maskOptions = [{ id: 'none', label: 'No Mask', tintSlot: null, layers: [] }];
  const hoodOptions       = [{ id: 'none', label: 'No Hood',        tintSlot: null, layers: [] }];
  const torsoPortraitOptions = [{ id: 'none', label: 'No Torso Clothing', tintSlot: null, layers: [] }];
  const armPortraitOptions = [{ id: 'none', label: 'No Arm Clothing', tintSlot: null, layers: [] }];
  const seenIds = new Set();

  for (const entry of indexEntries) {
    const opt = optionCache.get(entry.id);
    const optHasLayers = opt && (opt.layers.length > 0 || Object.keys(opt.variantLayers || {}).length > 0);
    if (!optHasLayers) continue;
    if (seenIds.has(opt.id)) continue;
    seenIds.add(opt.id);
    const cat = opt.portraitSlot === 'eyes'       ? 'eyes'
              : opt.portraitSlot === 'facialHair' ? 'facialhair'
              : opt.portraitSlot === 'hairFront'  ? 'hairFront'
              : opt.portraitSlot === 'hairBack'   ? 'hairBack'
              : opt.portraitSlot === 'hairSide'   ? 'hairSide'
              : opt.portraitSlot === 'hairSideL'  ? 'hairSideL'
              : opt.portraitSlot === 'upperFace'  ? 'upperFace'
              : opt.slot === 'hat'        ? 'hat'
              : opt.slot === 'hood'       ? 'hood'
              : opt.slot === 'mask'       ? 'mask'
              : opt.hairSlot === 'front'  ? 'hairFront'
              : opt.hairSlot === 'back'   ? 'hairBack'
              : opt.hairSlot === 'side'   ? 'hairSide'
              : opt.hairSlot === 'side-L' ? 'hairSideL'
              : portraitCategoryForEntry(entry);
    if      (cat === 'hat')        hatOptions.push(opt);
    else if (cat === 'hood')       hoodOptions.push(opt);
    else if (cat === 'mask') { maskOptions.push(opt); portraitMaskIds.add(opt.id); }
    else if (cat === 'hairFront')  hairFrontOptions.push(opt);
    else if (cat === 'hairBack')   hairBackOptions.push(opt);
    else if (cat === 'hairSide')   hairSideOptions.push(opt);
    else if (cat === 'hairSideL')  hairSideLOptions.push(opt);
    else if (cat === 'eyes')       eyesOptions.push(opt);
    else if (cat === 'upperFace')  upperFaceOptions.push(opt);
    else if (cat === 'facialhair') facialHairOptions.push(opt);

    if (!entry.id.startsWith('appearance::')) {
      const allOptLayers = [...opt.layers, ...Object.values(opt.variantLayers || {}).flat()];
      const lowerLayers = allOptLayers.map(l => (l.url || '').toLowerCase());
      if (lowerLayers.some(u => u.includes('/torso/portrait/'))) torsoPortraitOptions.push(opt);
      if (lowerLayers.some(u => u.includes('/arms/portrait/') || u.includes('/overwear/portrait/'))) armPortraitOptions.push(opt);
    }
  }

  // Load species body color ranges, allowed cosmetics, and cosmetic weights, keyed by fighter ID
  const bodyColorRangesByGender = {};
  const allowedCosmeticsByFighter = {};
  const cosmeticWeightsByFighter = {};
  const fighterPortraitOverrides = {};
  const forcedCosmeticsByFighter = {};
  const conditionalCosmeticsByFighter = {};
  const randomizationRulesByFighter = {};
  const mandatoryCosmeticSlotsByFighter = {};
  const exclusiveCosmeticsByFighter = {};
  try {
    const speciesIdxUrl = new URL(configBase + 'species/index.json', window.location.href).toString();
    portraitSpeciesLoadStatus.phase = 'loading';
    portraitSpeciesLoadStatus.loaded = 0;
    portraitSpeciesLoadStatus.lastError = null;
    {
      const speciesIdx = await loadPortraitSpeciesJson(speciesIdxUrl);
      const speciesEntries = speciesIdx.entries || [];
      const speciesDataById = {};
      await Promise.all(speciesEntries.map(async entry => {
        const sUrl = new URL(entry.path, speciesIdxUrl).toString();
        const sData = await loadPortraitSpeciesJson(sUrl);
        if (!sData?.speciesId) throw new Error(`Missing speciesId in ${sUrl}`);
        speciesDataById[_normalizeSpeciesKey(sData.speciesId)] = sData;
        portraitSpeciesLoadStatus.loaded++;
      }));
      LAST_SPECIES_DATA_BY_ID = speciesDataById;
      try {
        LAST_COSMETIC_FALLBACK_GROUPS = await fetchPortraitJson(new URL('./cosmetic-fallback-groups.json', speciesIdxUrl).toString());
      } catch (e) {
        LAST_COSMETIC_FALLBACK_GROUPS = null;
      }

      const mergeUnique = (baseArr, extraArr) => {
        const out = [];
        for (const value of [...(baseArr || []), ...(extraArr || [])]) {
          if (value == null) continue;
          if (!out.includes(value)) out.push(value);
        }
        return out;
      };
      const mergeWeightMap = (baseMap, extraMap) => {
        const out = { ...(baseMap || {}) };
        for (const [slot, slotMap] of Object.entries(extraMap || {})) {
          out[slot] = { ...(out[slot] || {}), ...(slotMap || {}) };
        }
        return out;
      };
      const mergeExclusiveMap = (baseMap, extraMap) => {
        const out = { ...(baseMap || {}) };
        for (const [slot, ids] of Object.entries(extraMap || {})) {
          out[slot] = mergeUnique(out[slot], ids);
        }
        return out;
      };
      const resolveSpeciesGenderData = (speciesId, genderKey, stack = new Set()) => {
        const normalizedSpeciesId = _normalizeSpeciesKey(speciesId);
        const speciesData = speciesDataById[normalizedSpeciesId];
        if (!speciesData) return null;
        const cycleKey = `${normalizedSpeciesId}:${genderKey}`;
        if (stack.has(cycleKey)) return null;
        stack.add(cycleKey);
        const parentSpeciesId = speciesData.parentSpecies || null;
        const parentData = parentSpeciesId ? resolveSpeciesGenderData(parentSpeciesId, genderKey, stack) : null;
        const ownGenderData = speciesData?.[genderKey];
        const mergedGenderData = {
          ...(parentData || {}),
          ...(ownGenderData || {}),
          allowedCosmetics: mergeUnique(parentData?.allowedCosmetics, ownGenderData?.allowedCosmetics),
          disallowedCosmeticCombos: [...(parentData?.disallowedCosmeticCombos || []), ...(ownGenderData?.disallowedCosmeticCombos || [])],
          cosmeticWeights: mergeWeightMap(parentData?.cosmeticWeights, ownGenderData?.cosmeticWeights),
          forcedCosmetics: { ...(parentData?.forcedCosmetics || {}), ...(ownGenderData?.forcedCosmetics || {}) },
          conditionalCosmetics: [...(parentData?.conditionalCosmetics || []), ...(ownGenderData?.conditionalCosmetics || [])],
          randomizationRules: { ...(parentData?.randomizationRules || {}), ...(ownGenderData?.randomizationRules || {}) },
          mandatorySlots: mergeUnique(
            mergeUnique(parentData?.mandatorySlots, ownGenderData?.mandatorySlots),
            speciesData?.subspeciesDelta?.mandatorySlots
          ),
          exclusiveSlotCosmetics: mergeExclusiveMap(
            mergeExclusiveMap(parentData?.exclusiveSlotCosmetics, ownGenderData?.exclusiveSlotCosmetics),
            speciesData?.subspeciesDelta?.exclusiveSlotCosmetics
          ),
        };
        return mergedGenderData;
      };

      for (const entry of speciesEntries) {
        const speciesId = entry?.speciesId;
        if (!speciesId) continue;
        const sourceData = speciesDataById[_normalizeSpeciesKey(speciesId)];
        if (!sourceData) continue;
        const configuredGenders = Array.isArray(sourceData?.genders)
          ? sourceData.genders
          : ['male', 'female'];
        for (const genderKeyRaw of configuredGenders) {
          const genderKey = String(genderKeyRaw || '').toLowerCase();
          const genderData = resolveSpeciesGenderData(speciesId, genderKey);
          if (!genderData || typeof genderData !== 'object' || !genderData.bodyColorRanges) continue;
          if (!_isRandomizableSpeciesGender(speciesId, genderKey)) continue;
          let fighter = FIGHTERS.find(f => genderData.headSprite && f.headUrl === genderData.headSprite && _normalizeSpeciesKey(f.speciesId) === _normalizeSpeciesKey(speciesId));
          if (!fighter && genderData.headSprite && Array.isArray(genderData.portraitBodyLayers)) {
            fighter = normalizedFighterPortrait({
              id: `${speciesId}_${genderKey}`,
              speciesId,
              gender: genderKey,
              armLength: Number.isFinite(Number(genderData.armLength)) ? Number(genderData.armLength) : null, // Legacy species-file reach fallback; PNGPlaneAvatar replaces this with attachment-rig-derived anatomy when that shared rig is available.
              label: `${sourceData.label || entry.label} (${genderKey === 'male' ? 'M' : 'F'})`,
              headUrl: genderData.headSprite,
              headFallbackUrls: genderData.headFallbackUrls || [],
              bodyLayers: genderData.portraitBodyLayers.map(l => ({ ...normalizePortraitLayerXform(l), xformPreset: 'B' })),
              urLayers: (genderData.headUrLayers || []).map(l => ({ url: l.url, renderOrder: l.renderOrder })),
              behindUrLayers: (genderData.behindHeadUrLayers || []).map(l => ({ url: l.url, optional: l.optional === true })),
              headXform: genderData.headXform ? normalizePortraitLayerXform(genderData.headXform) : null,
              opacityMaskLayer: genderData.portraitOpacityMaskLayer ? normalizePortraitMaskLayer(genderData.portraitOpacityMaskLayer) : null,
              baseBodyTint: genderData.baseBodyTint,
              fixedPortraitSlots: genderData.fixedPortraitSlots || null,
            });
            FIGHTERS.push(fighter);
          }
          if (fighter) {
            // Keep full NPC ranges so wild-animal body and pattern layers
            // retain their intended natural variation. Player palettes are
            // representative choices derived from these authored ranges.
            bodyColorRangesByGender[fighter.id] = genderData.bodyColorRanges;
            fighterPortraitOverrides[fighter.id] = {
              ...(fighterPortraitOverrides[fighter.id] || {}),
              gender: genderKey,
              speciesId,
              headFallbackUrls: genderData.headFallbackUrls || [],
              ...(Number.isFinite(Number(genderData.armLength)) ? { armLength: Number(genderData.armLength) } : {}), // Preserve the legacy fallback on pre-existing fighters; runtime avatar anatomy still prefers the attachment-rig-derived reach.
              ...(genderData.headXform ? { headXform: genderData.headXform } : {}),
              ...(Array.isArray(genderData.behindHeadUrLayers) ? {
                behindUrLayers: genderData.behindHeadUrLayers.map(l => ({ url: l.url, optional: l.optional === true }))
              } : {}),
              ...(Array.isArray(genderData.portraitBodyLayers) ? {
                bodyLayers: genderData.portraitBodyLayers.map(l => ({ ...normalizePortraitLayerXform(l), xformPreset: 'B' }))
              } : {}),
              ...(genderData.portraitOpacityMaskLayer ? {
                opacityMaskLayer: normalizePortraitMaskLayer(genderData.portraitOpacityMaskLayer)
              } : {}),
              ...(genderData.baseBodyTint != null ? { baseBodyTint: genderData.baseBodyTint !== false } : {}),
              ...(genderData.fixedPortraitSlots && typeof genderData.fixedPortraitSlots === 'object'
                ? { fixedPortraitSlots: genderData.fixedPortraitSlots }
                : {})
            };
            if (genderData.allowedCosmetics) {
              allowedCosmeticsByFighter[fighter.id] = {
                set: new Set(
                  genderData.allowedCosmetics.map(id => id.split('::').pop().replace(MAO_AO_SHORT_ID_PREFIX_RE, ''))
                ),
                disallowedCombos: (genderData.disallowedCosmeticCombos || []).map(rule => ({
                  conditions: rule.conditions || {},
                  repairSlots: rule.repairSlots || []
                }))
              };
            }
            if (genderData.cosmeticWeights) {
              cosmeticWeightsByFighter[fighter.id] = genderData.cosmeticWeights;
            }
            if (genderData.forcedCosmetics && typeof genderData.forcedCosmetics === 'object') {
              forcedCosmeticsByFighter[fighter.id] = genderData.forcedCosmetics;
            }
            if (Array.isArray(genderData.conditionalCosmetics)) {
              conditionalCosmeticsByFighter[fighter.id] = genderData.conditionalCosmetics;
            }
            if (genderData.randomizationRules && typeof genderData.randomizationRules === 'object') {
              randomizationRulesByFighter[fighter.id] = genderData.randomizationRules;
            }
            if (Array.isArray(genderData.mandatorySlots) && genderData.mandatorySlots.length) {
              mandatoryCosmeticSlotsByFighter[fighter.id] = [...new Set(genderData.mandatorySlots)];
            }
            if (genderData.exclusiveSlotCosmetics && typeof genderData.exclusiveSlotCosmetics === 'object') {
              const exclusiveBySlot = {};
              for (const [slot, ids] of Object.entries(genderData.exclusiveSlotCosmetics)) {
                // Cosmetic ids are normalized to the same short-id shape used by
                // optionCache and allowedCosmetics filtering.
                const normalizedIds = mergeUnique([], ids).map(id => String(id).split('::').pop().replace(MAO_AO_SHORT_ID_PREFIX_RE, ''));
                if (normalizedIds.length) exclusiveBySlot[slot] = normalizedIds;
              }
              if (Object.keys(exclusiveBySlot).length) exclusiveCosmeticsByFighter[fighter.id] = exclusiveBySlot;
            }
          }
        }
      }
    }
  } catch (e) {
    portraitSpeciesLoadStatus.phase = 'failed';
    portraitSpeciesLoadStatus.lastError = String(e?.message || e);
    console.warn('[portrait] Could not load species data', e);
    throw e; // ensurePortraitCosmetics releases its promise, allowing the next request to retry.
  }

  if (Object.keys(fighterPortraitOverrides).length) {
    FIGHTERS = FIGHTERS.map(fighter => {
      const override = fighterPortraitOverrides[fighter.id];
      if (!override) return fighter;
      return normalizedFighterPortrait({
        ...fighter,
        ...(override.gender    != null ? { gender:    override.gender    } : {}),
        ...(override.speciesId != null ? { speciesId: override.speciesId } : {}),
        ...(override.armLength != null ? { armLength: override.armLength } : {}),
        ...(override.headXform ? { headXform: override.headXform } : {}),
        ...(override.behindUrLayers ? { behindUrLayers: override.behindUrLayers } : {}),
        ...(override.bodyLayers ? { bodyLayers: override.bodyLayers } : {}),
        ...(override.opacityMaskLayer ? { opacityMaskLayer: override.opacityMaskLayer } : {}),
        ...(override.baseBodyTint != null ? { baseBodyTint: override.baseBodyTint } : {}),
        ...(override.fixedPortraitSlots ? { fixedPortraitSlots: override.fixedPortraitSlots } : {})
      });
    });
  }

  portraitSpeciesLoadStatus.phase = 'ready';
  LAST_RANDOMIZATION_RULES_BY_FIGHTER = randomizationRulesByFighter;

  return { hairFrontOptions, hairBackOptions, hairSideOptions, hairSideLOptions, eyesOptions, upperFaceOptions, facialHairOptions, hatOptions, hoodOptions, maskOptions, torsoPortraitOptions, armPortraitOptions, indexEntries, optionCache, bodyColorRangesByGender, allowedCosmeticsByFighter, cosmeticWeightsByFighter, forcedCosmeticsByFighter, conditionalCosmeticsByFighter, randomizationRulesByFighter, mandatoryCosmeticSlotsByFighter, exclusiveCosmeticsByFighter };
}

// ── Seeded randomisation ───────────────────────────────────

function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }

/**
 * Random color from a bodyColorRange stop table, driven by a provided rng().
 */
function randomColorFromRangeSeeded(range, rng) {
  if (!range) return { h: 0, s: 0, v: 0 };
  if (Array.isArray(range.choices) && range.choices.length) {
    const choices = range.choices
      .map((choice) => ({ range: choice?.range || choice, weight: Math.max(0, Number(choice?.weight ?? 1) || 0) }))
      .filter((choice) => choice.range && choice.weight > 0);
    const totalWeight = choices.reduce((sum, choice) => sum + choice.weight, 0);
    if (totalWeight > 0) {
      let roll = rng() * totalWeight;
      for (const choice of choices) {
        roll -= choice.weight;
        if (roll <= 0) return randomColorFromRangeSeeded(choice.range, rng);
      }
      return randomColorFromRangeSeeded(choices[choices.length - 1].range, rng);
    }
  }
  if (!range.stops || range.stops.length < 2) return { h: 0, s: 0, v: 0 };
  const h = range.minH + rng() * (range.maxH - range.minH);
  const stops = range.stops;
  let i = 0;
  while (i < stops.length - 2 && stops[i + 1].h <= h) i++;
  const s0 = stops[i], s1 = stops[i + 1];
  const t = s1.h === s0.h ? 0 : clamp((h - s0.h) / (s1.h - s0.h), 0, 1);
  const sMin = s0.sMin + t * (s1.sMin - s0.sMin);
  const sMax = s0.sMax + t * (s1.sMax - s0.sMax);
  const vMin = s0.vMin + t * (s1.vMin - s0.vMin);
  const vMax = s0.vMax + t * (s1.vMax - s0.vMax);
  return { h, s: sMin + rng() * (sMax - sMin), v: vMin + rng() * (vMax - vMin) };
}

/**
 * Generate random body colors driven by a provided rng().
 * bodyColorRanges is optional (from species data); falls back to BODYCOLOR_LIMITS.
 */
function randomBodyColorsSeeded(rng, bodyColorRanges) {
  const fixedHex = typeof bodyColorRanges?.fixedHex === 'string' ? bodyColorRanges.fixedHex.trim() : ''; // Fixed species colors feed procedural extremities without exposing a randomized body palette.
  if (/^#[0-9a-f]{6}$/i.test(fixedHex)) {
    return { A: { hex: fixedHex }, B: { hex: fixedHex }, C: { hex: fixedHex } };
  }
  const rh = (lo, hi) => lo + rng() * (hi - lo);
  function fallback(slot) {
    const lim = BODYCOLOR_LIMITS[slot];
    return { h: rh(lim.hMin, lim.hMax), s: rh(lim.sMin, lim.sMax), v: rh(lim.vMin, lim.vMax) };
  }
  const colorA = bodyColorRanges?.A ? randomColorFromRangeSeeded(bodyColorRanges.A, rng) : fallback('A');
  const colorB = bodyColorRanges?.deriveBFromA
    ? { h: colorA.h, s: colorA.s, v: colorA.v }
    : (bodyColorRanges?.B ? randomColorFromRangeSeeded(bodyColorRanges.B, rng) : fallback('B'));
  const colorC = bodyColorRanges?.deriveCFromA
    ? { h: colorA.h, s: Math.max(-1, Math.min(1, colorA.s + 0.05)), v: Math.max(-1, Math.min(1, colorA.v + 0.18)) }
    : (bodyColorRanges?.C ? randomColorFromRangeSeeded(bodyColorRanges.C, rng) : fallback('C'));
  return { A: colorA, B: colorB, C: colorC };
}

function randomInRange(rng, lo, hi) {
  return lo + rng() * (hi - lo);
}

function materialColorRangeFor(option) {
  const materialTag = option?.materialTag;
  if (!materialTag) return null;
  const materialPalettes = window.SCRATCHBONES_CONFIG?.cosmeticMaterialPalettes
    || window.CONFIG?.cosmeticMaterialPalettes;
  if (!materialPalettes || typeof materialPalettes !== 'object') return null;
  return materialPalettes[materialTag] || null;
}

function isMaterialTag(option, expectedTag) {
  if (!expectedTag || typeof expectedTag !== 'string') return false;
  return String(option?.materialTag || '').trim().toLowerCase() === expectedTag.trim().toLowerCase();
}

function portraitRandomizationConfig() {
  return window.SCRATCHBONES_CONFIG?.game?.portrait?.randomization
    || window.CONFIG?.portraitRandomization
    || {};
}

function portraitRandomizationMaterialTags() {
  return portraitRandomizationConfig().materialTags || {};
}

function configuredMaterialTag(name, fallback) {
  const configured = portraitRandomizationMaterialTags()?.[name];
  return (typeof configured === 'string' && configured.trim()) ? configured.trim().toLowerCase() : fallback;
}

function isClothPortraitOption(option, clothMaterialTag) {
  if (!option || option.id === 'none') return false;
  if (isMaterialTag(option, clothMaterialTag)) return true;
  // Older cloth cosmetics predate explicit material tags. Treat untyped
  // portrait clothing as cloth while preserving tagged non-cloth items such as
  // leather bandoliers and rigid-fiber hats.
  return !option.materialTag && (option.slot === 'hood' || option.slot === 'mask' || option.slot === 'torso' || option.slot === 'overwear');
}


function requiredNpcClothingPaletteKeys() {
  return Array.isArray(portraitRandomizationConfig().npcRequiredClothingPaletteKeys)
    ? portraitRandomizationConfig().npcRequiredClothingPaletteKeys
        .map(key => String(key || '').trim())
        .filter(key => key && key !== 'A')
    : [];
}

function clothingFallbackTintSlotsBySlot() {
  const fallbackSlots = portraitRandomizationConfig().clothingFallbackTintSlotsBySlot;
  return fallbackSlots && typeof fallbackSlots === 'object' ? fallbackSlots : {};
}

function cloneColor(color) {
  return color && typeof color === 'object' ? { ...color } : null;
}

function colorForMissingClothingPaletteSlot({ baseColor, sourceRange, paletteRange, rng }) {
  const range = paletteRange || sourceRange;
  if (range && typeof rng === 'function') return randomColorFromRangeSeeded(range, rng);
  return cloneColor(baseColor) || { h: 0, s: 0, v: 0 };
}

function ensurePortraitClothingPaletteColors(profile, rng, options = {}) {
  if (!profile) return profile;
  const randomizationConfig = portraitRandomizationConfig();
  const clothingSlots = Array.isArray(randomizationConfig.clothingSlots) ? randomizationConfig.clothingSlots : [];
  const requiredKeys = requiredNpcClothingPaletteKeys();
  if (!clothingSlots.length || !requiredKeys.length) return profile;

  const bodyColors = { ...(profile.bodyColors || {}) };
  const fallbackTintSlots = clothingFallbackTintSlotsBySlot();
  const clothingRule = options.clothingRule || null;
  const ruleRange = clothingRule?.range || null;
  const paletteRanges = clothingRule?.paletteRanges && typeof clothingRule.paletteRanges === 'object'
    ? clothingRule.paletteRanges
    : null;
  const clothingRangeForPalette = (paletteKey) => paletteRanges?.[paletteKey] || ruleRange;

  for (const slot of clothingSlots) {
    const option = profile[slot];
    if (!option || option.id === 'none') continue;
    const layers = resolveOptionLayers(option, profile.fighter);
    if (!layers.length) continue;

    const baseTintSlot = option.tintSlot || fallbackTintSlots[slot] || null;
    if (!baseTintSlot) continue;

    const sourceRange = ruleRange || materialColorRangeFor(option) || option.colorRange || null;
    if (!bodyColors[baseTintSlot]) {
      bodyColors[baseTintSlot] = colorForMissingClothingPaletteSlot({
        baseColor: bodyColors.CLOTH || bodyColors.HOOD || bodyColors.HAT || bodyColors.A,
        sourceRange,
        paletteRange: clothingRangeForPalette('A'),
        rng,
      });
    }

    for (const paletteKey of requiredKeys) {
      const tintKey = `${baseTintSlot}_${paletteKey}`;
      if (bodyColors[tintKey]) continue;
      bodyColors[tintKey] = colorForMissingClothingPaletteSlot({
        baseColor: bodyColors[baseTintSlot],
        sourceRange,
        paletteRange: clothingRangeForPalette(paletteKey),
        rng,
      });
    }
  }

  profile.bodyColors = bodyColors;
  return profile;
}

function applyBodyColorRulesSeeded(bodyColors, rules, rng) {
  if (!bodyColors || !rules || typeof rules !== 'object') return bodyColors;
  const result = {
    ...bodyColors,
    A: bodyColors.A ? { ...bodyColors.A } : bodyColors.A,
    B: bodyColors.B ? { ...bodyColors.B } : bodyColors.B,
    C: bodyColors.C ? { ...bodyColors.C } : bodyColors.C
  };
  const brightnessRule = rules.brightnessContrastAB;
  if (!brightnessRule || !result.A || !result.B) return result;
  const medium = brightnessRule.medium;
  const bright = brightnessRule.bright;
  if (!medium || !bright) return result;
  const flip = rng() < 0.5;
  const slotA = flip ? 'A' : 'B';
  const slotB = flip ? 'B' : 'A';
  result[slotA].v = randomInRange(rng, medium.min, medium.max);
  result[slotB].v = randomInRange(rng, bright.min, bright.max);
  return result;
}

/**
 * Weighted random pick from an array, driven by rng().
 * weights: object mapping item.id to a numeric weight (items absent from the map default to 1).
 * Falls back to uniform pick when weights is null/undefined.
 *
 * To tune cosmetic odds, add a "cosmeticWeights" block to the species JSON (e.g. mao-ao.json)
 * under the gender section:
 *   "cosmeticWeights": {
 *     "hat":       { "none": 65, "basic_headband": 28, "riverlandskasa_low": 3.5, ... },
 *     "hairFront": { "none": 5, "smooth_striped": 5, "tuft": 30, ... },
 *     "hairBack":  { "none": 50, "long_ponytail": 25, "splayedknot_medium": 25 },
 *     "hairSide":  { "none": 90, "shoulder_length_drape": 10 }
 *   }
 * Optional per-hat occlusion can be configured under "randomizationRules.hatHideRules":
 *   "hatHideRules": {
 *     "riverlandskasa_low": { "hideSlots": ["hairFront", "hairBack"] },
 *     "basic_headband": { "hideSlots": [] }
 *   }
 * Unspecified categories use uniform random. Cosmetics missing from a weight map default to weight 1.
 * Weight 0 excludes an item from selection entirely.
 */
function weightedPickRng(arr, weights, rng) {
  if (!arr || arr.length === 0) return undefined;
  if (!weights) return arr[Math.floor(rng() * arr.length)];
  const hasWeightKey = (key) => Object.prototype.hasOwnProperty.call(weights, key);
  const resolveWeight = (optionId) => {
    if (hasWeightKey(optionId)) return weights[optionId];
    const underscoreIndex = typeof optionId === 'string' ? optionId.indexOf('_') : -1;
    if (underscoreIndex > 0) {
      const suffixId = optionId.slice(underscoreIndex + 1);
      if (hasWeightKey(suffixId)) return weights[suffixId];
    }
    return 1;
  };
  const w = arr.map(o => resolveWeight(o.id));
  const total = w.reduce((a, b) => a + b, 0);
  if (total <= 0) return arr[Math.floor(rng() * arr.length)];
  let r = rng() * total;
  for (let i = 0; i < arr.length; i++) {
    r -= w[i];
    if (r <= 0) return arr[i];
  }
  return arr[arr.length - 1];
}

function resolvePortraitFighter(fighter) {
  if (!fighter) return fighter;
  const byId = FIGHTERS.find((candidate) => candidate?.id === fighter.id);
  if (byId) return byId;
  const byHead = fighter.headUrl
    ? FIGHTERS.find((candidate) => candidate?.headUrl === fighter.headUrl)
    : null;
  return byHead || fighter;
}

function noneOptionForSlot(options, fallbackLabel) {
  return options.find((option) => option?.id === 'none')
    ?? options[0]
    ?? { id: 'none', label: fallbackLabel, tintSlot: null, layers: [] };
}

function toHiddenSlotSet(rule) {
  if (!rule) return null;
  if (Array.isArray(rule.hideSlots)) {
    return new Set(rule.hideSlots.filter((slot) => typeof slot === 'string'));
  }
  if (Array.isArray(rule)) {
    return new Set(rule.filter((slot) => typeof slot === 'string'));
  }
  return null;
}

function hatHideRuleFor(hatId, randomizationRules) {
  if (!hatId || hatId === 'none') return null;
  const map = randomizationRules?.hatHideRules;
  if (!map || typeof map !== 'object') return null;
  return map[hatId] || null;
}

/**
 * Generate a fully deterministic random profile using a provided rng() function.
 * All option arrays must be supplied by the caller.
 * cosmeticWeightsByFighter (optional): object keyed by fighter.id, each value being a
 *   per-category weights map (see weightedPickRng docs above). When omitted the selection
 *   falls back to the original uniform-random behaviour.
 */
// Body C uses existing material swatches rather than clothing unlock state.
function getRakakoanEyepatchPalette() {
  const catalog = window.SCRATCHBONES_CONFIG?.game?.dyes?.catalog || [];
  const cream = catalog.find(dye => dye.id === 'dye:CLOTH:cream');
  const leather = window.ClothingDyeGroups?.palette?.('leather') || catalog.filter(dye => dye.group === 'leather');
  return [/^#[0-9a-f]{6}$/i.test(cream?.hex || '') ? cream : { hex: '#FFF0CC', label: 'Cream' }, ...leather]
    .filter(dye => /^#[0-9a-f]{6}$/i.test(dye?.hex || ''))
    .map(dye => ({ ...(dye.color || {}), hex: dye.hex, label: dye.label }));
}

function randomProfileSeeded(rng, fighters, hairFrontOptions, hairBackOptions, hairSideOptions, hairSideLOptions, eyesOptions, upperFaceOptions, facialHairOptions, bodyColorRangesByGender, allowedCosmeticsByFighter, hatOptions, hoodOptions, cosmeticWeightsByFighter, torsoPortraitOptions, armPortraitOptions, forcedCosmeticsByFighter, conditionalCosmeticsByFighter, randomizationRulesByFighter, mandatoryCosmeticSlotsByFighter, exclusiveCosmeticsByFighter) {
  const pickRng   = (arr) => arr[Math.floor(rng() * arr.length)];
  const fighterInput = pickRng(fighters);
  const fighter = resolvePortraitFighter(fighterInput);
  if (Array.isArray(upperFaceOptions) && !Array.isArray(facialHairOptions)) {
    randomizationRulesByFighter = conditionalCosmeticsByFighter;
    conditionalCosmeticsByFighter = forcedCosmeticsByFighter;
    forcedCosmeticsByFighter = armPortraitOptions;
    armPortraitOptions = torsoPortraitOptions;
    torsoPortraitOptions = cosmeticWeightsByFighter;
    cosmeticWeightsByFighter = hoodOptions;
    hoodOptions = hatOptions;
    hatOptions = allowedCosmeticsByFighter;
    allowedCosmeticsByFighter = bodyColorRangesByGender;
    bodyColorRangesByGender = facialHairOptions;
    facialHairOptions = upperFaceOptions;
    upperFaceOptions = [{ id: 'none', label: 'No Upper Face', tintSlot: null, layers: [] }];
  }
  const fighterEntry = allowedCosmeticsByFighter?.[fighter.id] ?? allowedCosmeticsByFighter?.[fighterInput?.id];
  const allowed   = fighterEntry instanceof Set ? fighterEntry : (fighterEntry?.set ?? null);
  const disallowedCombos = (fighterEntry instanceof Set ? [] : (fighterEntry?.disallowedCombos ?? []));
  const allowedPrefixes = allowed
    ? new Set(
      Array.from(allowed)
        .filter(id => typeof id === 'string' && id.includes('_'))
        .map(id => id.slice(0, id.indexOf('_')))
    )
    : null;
  const isAllowedId = (optionId) => {
    if (!allowed) return true;
    if (allowed.has(optionId)) return true;
    const underscoreIndex = typeof optionId === 'string' ? optionId.indexOf('_') : -1;
    if (underscoreIndex > 0) {
      const prefixId = optionId.slice(0, underscoreIndex);
      if (!allowedPrefixes?.has(prefixId)) return false;
      const suffixId = optionId.slice(underscoreIndex + 1);
      if (allowed.has(suffixId)) return true;
    }
    return false;
  };
  const filterArr = (arr) => arr && allowed ? arr.filter(o => o.id === 'none' || isAllowedId(o.id)) : arr;
  const weights   = cosmeticWeightsByFighter?.[fighter.id] ?? cosmeticWeightsByFighter?.[fighterInput?.id] ?? null;
  const mandatorySlots = new Set(
    (mandatoryCosmeticSlotsByFighter?.[fighter.id] ?? mandatoryCosmeticSlotsByFighter?.[fighterInput?.id] ?? [])
      .map(slot => String(slot || ''))
      .filter(Boolean)
  );
  const exclusiveBySlot = exclusiveCosmeticsByFighter?.[fighter.id] ?? exclusiveCosmeticsByFighter?.[fighterInput?.id] ?? {};
  const applySlotRules = (arr, slot) => {
    if (!Array.isArray(arr)) return arr;
    let out = arr;
    const exclusiveIds = new Set((exclusiveBySlot?.[slot] || []).map(id => String(id || '')));
    if (exclusiveIds.size) out = out.filter(option => option.id === 'none' || exclusiveIds.has(option.id));
    if (mandatorySlots.has(slot)) out = out.filter(option => option.id !== 'none');
    return out;
  };

  const filteredHairFront  = applySlotRules(filterArr(hairFrontOptions), 'hairFront')  ?? [];
  const filteredHairBack   = applySlotRules(filterArr(hairBackOptions), 'hairBack')   ?? [];
  const filteredHairSide   = applySlotRules(filterArr(hairSideOptions), 'hairSide')   ?? [];
  const filteredHairSideL  = applySlotRules(filterArr(hairSideLOptions), 'hairSideL')  ?? [];
  const filteredEyes       = applySlotRules(filterArr(eyesOptions), 'eyes')       ?? [];
  const filteredUpperFace  = applySlotRules(filterArr(upperFaceOptions), 'upperFace')  ?? [];
  const filteredFacialHair = applySlotRules(filterArr(facialHairOptions), 'facialHair') ?? [];
  const filteredHat        = applySlotRules(filterArr(hatOptions?.filter(option => !option.rewardOnly)), 'hat') ?? [{ id: 'none', label: 'No Hat', tintSlot: null, layers: [] }]; // Reward-only hats remain loadable and equippable, never random NPC/character-creation options.
  const filteredHood       = applySlotRules(filterArr(hoodOptions), 'hood') ?? [{ id: 'none', label: 'No Hood', tintSlot: null, layers: [] }];

  let hairFront  = weightedPickRng(filteredHairFront.length  ? filteredHairFront  : [{ id: 'none', label: 'No Front Hair', tintSlot: null, layers: [] }], weights?.hairFront,  rng);
  let hairBack   = weightedPickRng(filteredHairBack.length   ? filteredHairBack   : [{ id: 'none', label: 'No Back Hair',  tintSlot: null, layers: [] }], weights?.hairBack,   rng);
  let hairSide   = weightedPickRng(filteredHairSide.length   ? filteredHairSide   : [{ id: 'none', label: 'No Side Hair (R)',  tintSlot: null, layers: [] }], weights?.hairSide,   rng);
  let hairSideL  = weightedPickRng(filteredHairSideL.length  ? filteredHairSideL  : [{ id: 'none', label: 'No Side Hair (L)',  tintSlot: null, layers: [] }], weights?.hairSideL,  rng);
  let eyes         = weightedPickRng(filteredEyes.length       ? filteredEyes       : [{ id: 'none', label: 'No Eye Mark',   tintSlot: null, layers: [] }], weights?.eyes,       rng);
  let upperFace    = weightedPickRng(filteredUpperFace.length  ? filteredUpperFace  : [{ id: 'none', label: 'No Upper Face', tintSlot: null, layers: [] }], weights?.upperFace, rng);
  const noFacialHair = filteredFacialHair.find(o => o.id === 'none') ?? filteredFacialHair[0] ?? { id: 'none', label: 'No Facial Hair', tintSlot: null, layers: [] };
  let facialHair = weights?.facialHair
    ? weightedPickRng(filteredFacialHair.length ? filteredFacialHair : [noFacialHair], weights.facialHair, rng)
    : (rng() < 0.35 ? pickRng(filteredFacialHair.length ? filteredFacialHair : [noFacialHair]) : noFacialHair);
  const noHat      = filteredHat.find(o => o.id === 'none') ?? filteredHat[0];
  // When hat weights are configured, use a single weighted pick (weights include 'none').
  // Otherwise fall back to the original 50%-skip + uniform-pick behaviour.
  let hat = weights?.hat
    ? weightedPickRng(filteredHat.length ? filteredHat : [noHat], weights.hat, rng)
    : (rng() < 0.5 ? pickRng(filteredHat) : noHat);
  const noHood     = filteredHood.find(o => o.id === 'none') ?? filteredHood[0];
  const mask = {id:'none',label:'No Mask',tintSlot:null,layers:[]};
  let hood = weights?.hood
    ? weightedPickRng(filteredHood.length ? filteredHood : [noHood], weights.hood, rng)
    : noHood;

  // Enforce disallowed cosmetic combination rules.
  // Each rule specifies conditions (slot-value pairs that must all match) and
  // repairSlots (slots to try forcing to a non-none option, tried in random order).
  if (disallowedCombos.length) {
    const filteredBySlot = { hairFront: filteredHairFront, hairBack: filteredHairBack, hairSide: filteredHairSide, hairSideL: filteredHairSideL };
    let maxIter = disallowedCombos.length * 2 + 1;
    let violated = true;
    while (violated && maxIter-- > 0) {
      violated = false;
      for (const rule of disallowedCombos) {
        const cur = { hairFront, hairBack, hairSide, hairSideL };
        const matches = Object.entries(rule.conditions).every(([slot, val]) => cur[slot]?.id === val);
        if (!matches || !rule.repairSlots.length) continue;
        violated = true;
        const slots = rule.repairSlots.slice();
        if (slots.length >= 2 && rng() < 0.5) slots.reverse();
        for (const slot of slots) {
          const nonNone = (filteredBySlot[slot] || []).filter(o => o.id !== 'none');
          if (nonNone.length) {
            if      (slot === 'hairFront')  hairFront  = pickRng(nonNone);
            else if (slot === 'hairBack')   hairBack   = pickRng(nonNone);
            else if (slot === 'hairSide')   hairSide   = pickRng(nonNone);
            else if (slot === 'hairSideL')  hairSideL  = pickRng(nonNone);
            break;
          }
        }
        break; // restart rule checking after each repair
      }
    }
  }

  const hasAllowedClothingVariant = (o) => (o.id === 'none' || isAllowedId(o.id))
    && (o.id === 'none' || resolveOptionLayers(o, fighter).length > 0);
  const filteredTorso = (torsoPortraitOptions ?? []).filter(hasAllowedClothingVariant);
  const filteredArm   = (armPortraitOptions   ?? []).filter(hasAllowedClothingVariant);
  const torsoCosmetic = weightedPickRng(filteredTorso.length ? filteredTorso : [{ id: 'none', label: 'No Torso Clothing', tintSlot: null, layers: [] }], weights?.torso, rng);
  const armCosmetic   = weightedPickRng(filteredArm.length   ? filteredArm   : [{ id: 'none', label: 'No Arm Clothing',   tintSlot: null, layers: [] }], weights?.overwear, rng);

  // Apply forced cosmetics — species-level slots that always override random selection.
  const forced = forcedCosmeticsByFighter?.[fighter.id] ?? forcedCosmeticsByFighter?.[fighterInput?.id];
  if (forced) {
    const filteredBySlot = { eyes: filteredEyes, upperFace: filteredUpperFace, facialHair: filteredFacialHair, hairFront: filteredHairFront, hairBack: filteredHairBack, hairSide: filteredHairSide, hairSideL: filteredHairSideL, hat: filteredHat, hood: filteredHood };
    for (const [slot, id] of Object.entries(forced)) {
      const opt = filteredBySlot[slot]?.find(o => o.id === id);
      if (!opt) continue;
      if      (slot === 'eyes')       eyes      = opt;
      else if (slot === 'upperFace')  upperFace = opt;
      else if (slot === 'facialHair') facialHair = opt;
      else if (slot === 'hairFront')  hairFront  = opt;
      else if (slot === 'hairBack')   hairBack   = opt;
      else if (slot === 'hairSide')   hairSide   = opt;
      else if (slot === 'hairSideL')  hairSideL  = opt;
      else if (slot === 'hat')        hat        = opt;
      else if (slot === 'hood')       hood       = opt;
    }
  }

  // Apply conditional cosmetics — rules that fire based on current slot state and clothing tags.
  const conditionals = conditionalCosmeticsByFighter?.[fighter.id] ?? conditionalCosmeticsByFighter?.[fighterInput?.id];
  if (conditionals) {
    const curSlots = { hairFront, hairBack, hairSide, hairSideL, eyes, upperFace, facialHair, hat, hood };
    const filteredBySlot = { eyes: filteredEyes, upperFace: filteredUpperFace, facialHair: filteredFacialHair, hairFront: filteredHairFront, hairBack: filteredHairBack, hairSide: filteredHairSide, hairSideL: filteredHairSideL, hat: filteredHat, hood: filteredHood };
    for (const rule of conditionals) {
      const met = Object.entries(rule.conditions).every(([key, val]) => {
        if (key === 'anyClothingTag') return [torsoCosmetic, armCosmetic].some(c => c?.tags?.includes(val));
        return curSlots[key]?.id === val;
      });
      if (!met) continue;
      const opt = (filteredBySlot[rule.slot] || []).find(o => o.id === rule.cosmeticId);
      if (!opt) continue;
      if      (rule.slot === 'eyes')       eyes      = opt;
      else if (rule.slot === 'facialHair') facialHair = opt;
      else if (rule.slot === 'hairFront')  hairFront  = opt;
      else if (rule.slot === 'hairBack')   hairBack   = opt;
      else if (rule.slot === 'hairSide')   hairSide   = opt;
      else if (rule.slot === 'hairSideL')  hairSideL  = opt;
      else if (rule.slot === 'hat')        hat        = opt;
      else if (rule.slot === 'hood')       hood       = opt;
    }
  }

  const ruleMap = randomizationRulesByFighter || LAST_RANDOMIZATION_RULES_BY_FIGHTER || null;
  const randomizationRules = ruleMap?.[fighter.id] ?? ruleMap?.[fighterInput?.id] ?? null;
  const hatHideSlots = toHiddenSlotSet(hatHideRuleFor(hat?.id, randomizationRules));
  if (hatHideSlots?.size) {
    if (hatHideSlots.has('hairFront')) {
      hairFront = noneOptionForSlot(filteredHairFront, 'No Front Hair');
    }
    if (hatHideSlots.has('hairBack')) {
      hairBack = noneOptionForSlot(filteredHairBack, 'No Back Hair');
    }
    if (hatHideSlots.has('hairSide')) {
      hairSide = noneOptionForSlot(filteredHairSide, 'No Side Hair (R)');
    }
    if (hatHideSlots.has('hairSideL')) {
      hairSideL = noneOptionForSlot(filteredHairSideL, 'No Side Hair (L)');
    }
    if (hatHideSlots.has('facialHair')) {
      facialHair = noneOptionForSlot(filteredFacialHair, 'No Facial Hair');
    }
  }

  let bodyColors = randomBodyColorsSeeded(rng, bodyColorRangesByGender?.[fighter.id] ?? bodyColorRangesByGender?.[fighterInput?.id]);
  bodyColors = applyBodyColorRulesSeeded(bodyColors, randomizationRules, rng);

  const randomizationConfig = portraitRandomizationConfig();
  const clothingRule = randomizationRules?.clothingColors;
  const torsoLayers = resolveOptionLayers(torsoCosmetic, fighter);
  const armLayers = resolveOptionLayers(armCosmetic, fighter);
  const hoodLayers = resolveOptionLayers(hood, fighter);
  const hasClothPiece = Boolean(torsoLayers.length || armLayers.length);
  const hasHoodPiece = Boolean(hoodLayers.length);
  const syncAcrossPieces = clothingRule?.syncAcrossPieces === true;
  const ruleRange = clothingRule?.range || null;
  const paletteRanges = clothingRule?.paletteRanges && typeof clothingRule.paletteRanges === 'object'
    ? clothingRule.paletteRanges
    : null;
  const clothingRangeForPalette = (paletteKey) => paletteRanges?.[paletteKey] || ruleRange;
  const useSharedClothingRuleRange = syncAcrossPieces && Boolean(ruleRange || paletteRanges);
  const clothMaterialTag = configuredMaterialTag('cloth', 'cloth');
  const clothHoodColorSourceSlots = Array.isArray(randomizationConfig.clothHoodColorSourceSlots)
    ? randomizationConfig.clothHoodColorSourceSlots
    : [];
  const clothingBySlot = { armCosmetic, torsoCosmetic };
  const clothHoodColorSource = clothHoodColorSourceSlots
    .map(slot => clothingBySlot[slot])
    .find(option => isClothPortraitOption(option, clothMaterialTag) && resolveOptionLayers(option, fighter).length)
    || null;
  const clothSourceOption = clothHoodColorSource
    || (isClothPortraitOption(armCosmetic, clothMaterialTag) ? armCosmetic : null)
    || (isClothPortraitOption(torsoCosmetic, clothMaterialTag) ? torsoCosmetic : null);
  const clothSourceRange = ruleRange || clothSourceOption?.colorRange || null;
  const hoodMaterialRange = materialColorRangeFor(hood);
  const hoodSourceRange = ruleRange || hoodMaterialRange || hood?.colorRange || null;
  const hoodUsesClothMaterial = isClothPortraitOption(hood, clothMaterialTag);
  const hatUsesClothMaterial = isMaterialTag(hat, clothMaterialTag);
  const hatMaterialRange = materialColorRangeFor(hat);
  const hatSourceRange = hatMaterialRange
    || (hatUsesClothMaterial ? (ruleRange || hat?.colorRange || null) : (hat?.colorRange || null));
  // 'BODY' and 'NONE' are resolveLayerTintSlot's reserved bypass keys (see
  // that function) -- neither is ever actually read as a `${group.tintSlot}_*`
  // color, so generating a random one for them here would be pure clutter
  // (and, before this exclusion existed, was exactly why an "always
  // untinted" overlay like a tusk still ended up with a random dye color).
  const usedPaletteKeys = (layers) => new Set((layers || [])
    .map(layer => layer?.paletteColorKey)
    .filter(key => typeof key === 'string' && key && key !== 'A' && key !== 'BODY' && key !== 'NONE'));

  if ((hasClothPiece || (useSharedClothingRuleRange && hasHoodPiece)) && clothSourceRange) {
    bodyColors.CLOTH = randomColorFromRangeSeeded(clothingRangeForPalette('A') || clothSourceRange, rng);
    const clothPaletteKeys = usedPaletteKeys([...torsoLayers, ...armLayers]);
    if (useSharedClothingRuleRange) {
      for (const paletteKey of Object.keys(paletteRanges || {})) {
        if (paletteKey === 'A') continue;
        bodyColors[`CLOTH_${paletteKey}`] = randomColorFromRangeSeeded(clothingRangeForPalette(paletteKey) || clothSourceRange, rng);
      }
    }
    for (const paletteKey of clothPaletteKeys) {
      bodyColors[`CLOTH_${paletteKey}`] = randomColorFromRangeSeeded(clothingRangeForPalette(paletteKey) || clothSourceRange, rng);
    }
  }
  if (hasHoodPiece && hoodSourceRange) {
    if (useSharedClothingRuleRange && bodyColors.CLOTH) {
      bodyColors.HOOD = bodyColors.CLOTH;
      for (const paletteKey of usedPaletteKeys(hoodLayers)) {
        bodyColors[`HOOD_${paletteKey}`] = bodyColors[`CLOTH_${paletteKey}`] || bodyColors.CLOTH;
      }
    } else {
      bodyColors.HOOD = randomColorFromRangeSeeded(clothingRangeForPalette('A') || hoodSourceRange, rng);
      for (const paletteKey of usedPaletteKeys(hoodLayers)) {
        bodyColors[`HOOD_${paletteKey}`] = randomColorFromRangeSeeded(clothingRangeForPalette(paletteKey) || hoodSourceRange, rng);
      }
    }
  }
  if (!useSharedClothingRuleRange && hasHoodPiece && hoodUsesClothMaterial && clothHoodColorSource && bodyColors.CLOTH) {
    bodyColors.HOOD = bodyColors.CLOTH;
    for (const paletteKey of usedPaletteKeys(hoodLayers)) {
      bodyColors[`HOOD_${paletteKey}`] = bodyColors[`CLOTH_${paletteKey}`] || bodyColors.CLOTH;
    }
  }
  if (hatSourceRange) {
    bodyColors.HAT = (syncAcrossPieces && hatUsesClothMaterial && bodyColors.CLOTH)
      ? bodyColors.CLOTH
      : randomColorFromRangeSeeded(hatSourceRange, rng);
  }
  if (_normalizeSpeciesKey(fighter.speciesId) === 'rakakoan') {
    const palette = getRakakoanEyepatchPalette(); // Seeded NPC eyepatches use the same swatches as the creator.
    if (palette.length) bodyColors.C = { ...palette[Math.min(palette.length - 1, Math.floor(rng() * palette.length))] };
  }
  return ensurePortraitClothingPaletteColors(
    { fighter, hairFront, hairBack, hairSide, hairSideL, hood, mask, eyes, upperFace, facialHair, hat, torsoCosmetic, armCosmetic, bodyColors },
    rng,
    { clothingRule }
  );
}


async function preloadAllPortraitSprites(cosmeticsData) {
  const relPaths = new Set(); // Required art: recovery backoff applies.
  const optionalRelPaths = new Set(); // Blink/mouth art: capped optional attempts apply.
  const EXPRESSIONS = ['neutral', 'smile', 'frown', 'laugh'];
  const seenFighters = new Set();
  for (const fighter of FIGHTERS) {
    if (fighter.headUrl) relPaths.add(fighter.headUrl);
    for (const layer of fighter.bodyLayers || []) { if (layer.url) relPaths.add(layer.url); if (layer.behindUrl) relPaths.add(layer.behindUrl); }
    for (const layer of fighter.urLayers || []) {
      if (layer.url) {
        relPaths.add(layer.url);
        const blinkUrl = blinkUrlFor(layer.url); // Warm the same overlays the portrait renderer requests.
        if (blinkUrl) optionalRelPaths.add(blinkUrl);
      }
    }
    // Mouth expression sprites are dynamically computed, not in optionCache
    const fKey = `${fighter.speciesId}_${fighter.gender}`;
    if (!seenFighters.has(fKey)) {
      seenFighters.add(fKey);
      for (const expr of EXPRESSIONS) {
        const url = _getMouthSpriteUrl(expr, fighter.speciesId, fighter.gender);
        if (url) optionalRelPaths.add(url);
      }
    }
  }
  if (cosmeticsData?.optionCache) {
    for (const opt of cosmeticsData.optionCache.values()) {
      for (const layer of opt.layers || []) { if (layer.url) relPaths.add(layer.url); }
      for (const layers of Object.values(opt.variantLayers || {})) {
        for (const layer of layers || []) { if (layer.url) relPaths.add(layer.url); }
      }
    }
  }
  await Promise.all([
    ...[...relPaths].map(url => loadImg(url).catch(() => null)), // Known-missing paths reject instantly with no probing.
    ...[...optionalRelPaths].filter(url => !relPaths.has(url)) // Required use of the same path wins over optional.
      .map(url => loadImg(url, PORTRAIT_OPTIONAL_LOAD).catch(() => null)),
  ]);
}

window.setPortraitConfig = setPortraitConfig;
window.resolvePortraitAssetUrl = resolvePortraitAssetUrl; // Shared by material processors that must resolve source art through the same asset root as portrait rendering.
window.getPortraitFighters = () => FIGHTERS;
window.getPortraitSpeciesParents = speciesId => _speciesParentChain(speciesId); // Nearest first, from the species files' parentSpecies.
window.preloadAllPortraitSprites = preloadAllPortraitSprites;
window.preloadPortraitAsset = loadImg; // Startup full preload uses the same authored source cache as profile rendering.
window.getPortraitXformPreset = getPortraitXformPreset;

// Kept as a real constant (not just a property on renderProfile) because
// external modules (named-animal-npc.js, character-studio-animal-*.js)
// monkey-patch `window.renderProfile` with a wrapper function. Since this
// file declares renderProfile as a bare top-level `function` rather than
// inside an IIFE, that reassignment overwrites the same global binding this
// file's own code reads by bare name — so a `renderProfile.foo` lookup from
// inside renderProfile's own body would silently start reading off the
// wrapper (which has no such property) instead of the original function.
renderProfile.defaultBehindLayerOrder = DEFAULT_BEHIND_LAYER_ORDER;

window.loadPortraitCosmetics = loadPortraitCosmetics;
window.renderPortraitProfile = renderProfile;
window.getPortraitCanvasLogicalSize = () => ({ width: PORTRAIT_CW, height: PORTRAIT_CH }); // Logical portrait square, for overflow bakes that pad around it.
// renderProfile is also exported as window.renderProfile for consumers that check that name
// (bootstrap.js, scratchbones-lobby.js).
window.renderProfile = renderProfile;
window.PortraitBlink = Object.freeze({ shouldRender: shouldRenderBlink }); // Same shared per-head timing a render consults; see blinkOverride.
window.randomPortraitProfileSeeded = randomProfileSeeded;
window.getRakakoanEyepatchPalette = getRakakoanEyepatchPalette;
window.randomColorFromRangeSeeded = randomColorFromRangeSeeded;
window.ensurePortraitClothingPaletteColors = ensurePortraitClothingPaletteColors;
window.drawPortraitLayerWarped = drawPortraitLayerWarped;
