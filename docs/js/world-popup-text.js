// World-space combat and reward text, adapted from HobunjiAmbientDialoguePreviewV2.
// Float+ is used for damage/healing; the centered five-row list is used for
// progression, favor, currency, and loot. Chathead Yap remains in the stored
// reference prototype for a later ambient-dialogue integration.
(() => {
  'use strict';

  const STORAGE_KEY = 'hobunjiWorldPopupSettings.v1';
  const POPUP_FONT_FAMILY = "'KhymeryyanRomanLetters+Numbers', 'DM Mono', monospace"; // Used for popup measurement and canvas rendering.
  const TANKAN_FONT_FAMILY = "'TankanScript', 'KhymeryyanRomanLetters+Numbers', 'DM Mono', monospace"; // Used by the persistent Quick Attack condition callout.
  const TANKAN_FONT_URL = 'assets/hud/tankanscript_rotated_flipped_horiz.otf'; // Fallback path for the gameplay page and headless tests.
  const tankanScriptSrc = typeof document !== 'undefined' ? document.currentScript?.src : ''; // Resolves the same font in nested authoring pages.
  const COMBAT_FLOAT_TEXT_SCALE = 0.65; // Used for damage/healing Float+ text, including the larger impact callout.
  const COMBAT_FLOAT_RADIUS_SCALE = 0.8; // Used for combat placement radius and spacing, independently of glyph size.
  const CENTERED_LIST_SCALE = 0.25; // Interaction, reward, and progression lists render at one quarter of their former world-space size.
  const INTERACTION_LIST_SCALE = 0.25; // Keeps connector words at the former physical prompt size while segment fonts add emphasis selectively.
  const INTERACTION_VERB_COLOR = '#FFFFFF'; // Used for the enlarged, deliberately uncoded verb in every interaction row.
  const INTERACTION_OBJECT_COLOR = '#FFB86C'; // Used for object/context words so the target is distinct from the verb and input hint.
  const INTERACTION_CONNECTOR_COLOR = '#B8C5C0'; // Used for grammatical glue such as “to,” “the,” and “of.”
  const INTERACTION_INPUT_FALLBACK_COLOR = '#B8C5C0'; // Used only for inputs that have no authored action-arch color.
  const INTERACTION_CLEAR_GRACE_MS = 120; // Used by syncInteractionPrompts so one transient empty action-bar refresh cannot destroy and recreate every world prompt.
  const INTERACTION_CONNECTORS = new Set(['to', 'or', 'at', 'on', 'in', 'for', 'of', 'the', 'a', 'an']); // Used to keep grammatical glue visibly subordinate to the actionable words.
  const DEFAULTS = {
    assignments: {
      damage: 'floatPlus', healing: 'floatPlus', skillXp: 'centeredFiveRow', usefulnessXp: 'floatPlus',
      masteryXp: 'centeredFiveRow', favor: 'centeredFiveRow', rapport: 'centeredFiveRow', romance: 'centeredFiveRow', festivalFun: 'centeredFiveRow', livestockFavor: 'centeredFiveRow',
      currency: 'centeredFiveRow', loot: 'centeredFiveRow', interaction: 'centeredFiveRow',
    },
    floatPlus: { worldHeight: 0.36, xOffsetPercent: 10, yOffsetPercent: 13, lifetimeMs: 1150 },
    centeredFiveRow: { worldHeight: 0.32, xOffsetPercent: 40, yOffsetPercent: -4, lifetimeMs: 3200, rowSpacing: 1.08, maxRows: 5, textAlign: 'left' },
    colors: {
      damage: '#fff4e2', healing: '#71f59a', skillXp: '#9de7ff', usefulnessXp: '#9de7ff',
      masteryXp: '#78cfff', favor: '#ff9fd7', rapport: '#ffd84d', romance: '#ff3d73', festivalFun: '#b8f080', livestockFavor: '#ffb8d8', currency: '#ffe181', loot: '#ffffff', interaction: '#ffffff', conditionReady: '#fff4e2',
    },
  };
  const PRIORITY = { skillXp: 0, masteryXp: 1, favor: 2, rapport: 2, romance: 2, festivalFun: 2, livestockFavor: 2, currency: 3, loot: 4 };
  const state = {
    deps: null, settings: DEFAULTS, active: [], sequence: 0, pending: [], flushQueued: false,
    interactionSignature: '', interactionClearTimer: null, conditionCallout: null, aimLabel: null,
    levelUpQueue: [], levelUpActive: null, levelUpTimer: null, // Serializes player progression announcements so simultaneous Skill/Mastery gains never overlap above the avatar.
    infoLists: new Map(), // key -> persistent info list (Perception Mode) drawn in the loot-list style on the opposite side of its root.
  };
  const INFO_LABEL_COLOR = '#B8C5C0'; // Used for the small label words ("Growth", "Moisture") so values read first.
  const POPUP_RENDER_ORDER = 1200; // Routes canvas meshes through the final world-popup overlay pass.
  const MAX_ICON_EFFECTS = 20; // Bounds live and loading icon effects in crowded scenes.
  let tankanFontPromise = null; // Used to load the existing Tankan OTF once before redrawing any persistent callout canvas.
  let tankanFontState = 'idle'; // Used by the reward flush and mobile diagnostics to avoid baking a temporary fallback glyph.

  const clone = value => JSON.parse(JSON.stringify(value));
  const merge = (base, extra) => {
    const out = clone(base);
    for (const [key, value] of Object.entries(extra || {})) {
      out[key] = value && typeof value === 'object' && !Array.isArray(value)
        ? { ...(out[key] || {}), ...value }
        : value;
    }
    return out;
  };

  function normalizeSettings(value) {
    const normalized = merge(DEFAULTS, value);
    if (value?.placement) {
      normalized.floatPlus.worldHeight = value.placement.worldHeight ?? normalized.floatPlus.worldHeight;
      normalized.floatPlus.yOffsetPercent = value.placement.yOffsetPercent ?? normalized.floatPlus.yOffsetPercent;
      normalized.centeredFiveRow.worldHeight = value.placement.worldHeight ?? normalized.centeredFiveRow.worldHeight;
      normalized.centeredFiveRow.xOffsetPercent = value.placement.xOffsetPercent ?? normalized.centeredFiveRow.xOffsetPercent;
      normalized.centeredFiveRow.yOffsetPercent = value.placement.yOffsetPercent ?? normalized.centeredFiveRow.yOffsetPercent;
      delete normalized.placement;
    }
    return normalized;
  }

  async function loadSettings() {
    let authored = {};
    try {
      const response = await fetch('config/ui/world-popup-settings.json');
      if (response.ok) authored = await response.json();
    } catch (_) {}
    let local = {};
    try { local = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') || {}; } catch (_) {}
    state.settings = normalizeSettings(merge(authored, local));
    return state.settings;
  }

  function ensureTankanFont() {
    if (tankanFontPromise) return tankanFontPromise;
    if (typeof FontFace !== 'function' || !document.fonts) {
      tankanFontState = 'unsupported';
      return (tankanFontPromise = Promise.resolve(false));
    }
    tankanFontState = 'loading';
    const fontUrl = tankanScriptSrc && typeof URL === 'function'
      ? new URL('../' + TANKAN_FONT_URL, tankanScriptSrc).href : TANKAN_FONT_URL; // Same authored font regardless of page depth.
    tankanFontPromise = Promise.resolve()
      .then(() => new FontFace('TankanScript', `url('${fontUrl}')`, { weight: 'normal', style: 'normal' }).load())
      .then(font => { document.fonts.add(font); tankanFontState = 'loaded'; return true; })
      .catch(() => { tankanFontState = 'error'; return false; });
    return tankanFontPromise;
  }

  const _avatarRootCache = new WeakMap();
  function avatarMetrics(root) {
    const THREE = state.deps?.THREE;
    if (!THREE || !root) return null;
    let avatarRoot = _avatarRootCache.get(root) || null;
    if (avatarRoot && !avatarRoot.parent) avatarRoot = null;
    if (!avatarRoot) {
      root.traverse?.(child => {
        if (!avatarRoot && Number.isFinite(child.userData?.portraitModelHeight)) avatarRoot = child;
      });
      if (avatarRoot) _avatarRootCache.set(root, avatarRoot);
      else _avatarRootCache.delete(root);
    }
    if (avatarRoot) {
      const height = Number(avatarRoot.userData.portraitModelHeight);
      const width = Number(avatarRoot.userData.portraitModelWidth) || height;
      const placementRatio = Number(avatarRoot.userData.portraitVerticalPlacementRatio ?? 0.5);
      const verticalOffset = (placementRatio - 0.5) * height;
      const combinedHeight = height * 0.5 + verticalOffset;
      const center = new THREE.Vector3(0, verticalOffset, 0);
      avatarRoot.updateWorldMatrix(true, false);
      avatarRoot.localToWorld(center);
      return { avatarRoot, center, height, width, combinedHeight };
    }
    const center = new THREE.Vector3();
    root.updateWorldMatrix?.(true, false);
    root.getWorldPosition?.(center);
    return { avatarRoot: root, center, height: 1, width: 1, combinedHeight: 0.5 };
  }

  function avatarCentroidWorld(root) {
    return avatarMetrics(root)?.center || null;
  }

  function popupAnchorWorld(root, mode) {
    const metrics = avatarMetrics(root);
    if (!metrics) return null;
    const placement = state.settings[mode];
    const xOffset = metrics.width * placement.xOffsetPercent / 100;
    const yOffset = metrics.combinedHeight * placement.yOffsetPercent / 100;
    if (metrics.avatarRoot?.localToWorld) {
      const placementRatio = Number(metrics.avatarRoot.userData?.portraitVerticalPlacementRatio ?? 0.5);
      const local = new state.deps.THREE.Vector3(xOffset, (placementRatio - 0.5) * metrics.height + yOffset, 0);
      metrics.avatarRoot.localToWorld(local);
      return local;
    }
    return metrics.center.clone().add(new state.deps.THREE.Vector3(xOffset, yOffset, 0));
  }

  // Popup text materials are pooled, not disposed. Every damage number, label,
  // prompt and stacked row used to create one MeshBasicMaterial and dispose it
  // when it faded; whenever the last live one went, three.js deleted their shared
  // shader program and the next popup compiled and linked it again. In one
  // headless bandit fight that program was rebuilt 35 times (0 while idle): a
  // shader compile per hit, which is slow on ANGLE/D3D11 and shows as stutter.
  // A released material waits here (still holding the program) and only its map
  // and opacity change on reuse; r128 does not rebuild a program for a new map.
  const POPUP_MATERIAL_POOL_MAX = 32;
  const popupMaterialPool = [];
  const popupMaterialStats = { created: 0, reused: 0, disposed: 0 };
  const poolableMaterials = new WeakSet(); // Materials made by popupTextMaterial (the only ones the pool accepts).
  function popupTextMaterial(THREE, texture) {
    const pooled = popupMaterialPool.pop();
    if (pooled) {
      popupMaterialStats.reused++;
      pooled.map = texture;
      pooled.opacity = 1;
      pooled.visible = true;
      return pooled;
    }
    popupMaterialStats.created++;
    const material = new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false, fog: false, side: THREE.DoubleSide });
    poolableMaterials.add(material);
    return material;
  }
  function releasePopupTextMaterial(material) {
    if (!material) return;
    if (poolableMaterials.has(material) && popupMaterialPool.length < POPUP_MATERIAL_POOL_MAX
        && !popupMaterialPool.includes(material)) {
      material.map = null; // The popup's own texture is disposed by its owner; the next popup brings a new one.
      popupMaterialPool.push(material);
      return;
    }
    popupMaterialStats.disposed++;
    material.dispose();
  }

  // Icon materials differ from text materials (authored PNG cutoff and
  // tone mapping); keep their leases separate. Only immutable canvases
  // explicitly supplied by the reaction owner may survive an event.
  const ICON_MATERIAL_POOL_MAX = 32;
  const ICON_GEOMETRY_POOL_MAX = 8;
  const ICON_TEXTURE_CACHE_MAX = 32;
  const iconResourcesByThree = new WeakMap(); // Renderer namespace -> bounded session cache.
  function iconResourcesFor(THREE) {
    let resources = iconResourcesByThree.get(THREE);
    if (!resources) {
      resources = { materials: [], geometries: [], textures: new Map(),
        stats: { materialCreated: 0, materialReused: 0, geometryCreated: 0, geometryReused: 0,
          textureCreated: 0, textureReused: 0, textureDisposed: 0, materialDisposed: 0, geometryDisposed: 0 } };
      iconResourcesByThree.set(THREE, resources);
    }
    return resources;
  }
  function acquireIconTexture(resources, THREE, pngSurface, canvas, name, immutable) {
    const cached = immutable && resources.textures.get(canvas);
    if (cached) {
      cached.refs++;
      resources.stats.textureReused++;
      // Refresh LRU order only at acquisition, never during animation.
      resources.textures.delete(canvas);
      resources.textures.set(canvas, cached);
      return cached;
    }
    if (immutable && resources.textures.size >= ICON_TEXTURE_CACHE_MAX) {
      for (const [key, entry] of resources.textures) {
        if (entry.refs) continue;
        resources.textures.delete(key);
        entry.texture.dispose();
        resources.stats.textureDisposed++;
        break;
      }
    }
    const texture = pngSurface.makeCanvasTexture(THREE, canvas, name);
    const shared = immutable && resources.textures.size < ICON_TEXTURE_CACHE_MAX;
    const entry = { texture, refs: 1, shared }; // One reference per event, not per ray/coin.
    resources.stats.textureCreated++;
    if (shared) resources.textures.set(canvas, entry);
    return entry;
  }
  function releaseIconTexture(resources, entry) {
    if (!entry || entry.refs <= 0) return;
    entry.refs--;
    if (!entry.refs && !entry.shared) {
      entry.texture.dispose();
      resources.stats.textureDisposed++;
    }
  }
  function acquireIconMaterial(resources, THREE, pngSurface, texture, name) {
    const cutoff = pngSurface.alphaTest?.() ?? null; // Match the live authored sprite config.
    const index = resources.materials.findIndex(entry => entry.cutoff === cutoff);
    if (index >= 0) {
      const { material } = resources.materials.splice(index, 1)[0];
      material.map = texture;
      material.name = name;
      material.opacity = 0;
      material.visible = true;
      resources.stats.materialReused++;
      return { material, cutoff };
    }
    const material = pngSurface.makeMaterial(THREE, texture, name, {
      opacity: 0, depthTest: false, depthWrite: false, fog: false, toneMapped: false, side: THREE.DoubleSide,
    });
    resources.stats.materialCreated++;
    return { material, cutoff };
  }
  function releaseIconMaterial(resources, lease) {
    const material = lease.material;
    material.map = null; // A retired material must not pin a unique or evicted texture.
    material.opacity = 0;
    if (resources.materials.length < ICON_MATERIAL_POOL_MAX) resources.materials.push(lease);
    else { material.dispose(); resources.stats.materialDisposed++; }
  }
  function acquireIconGeometry(resources, THREE) {
    if (resources.geometries.length) {
      resources.stats.geometryReused++;
      return resources.geometries.pop();
    }
    resources.stats.geometryCreated++;
    return new THREE.PlaneGeometry(1, 1);
  }
  function releaseIconGeometry(resources, geometry) {
    if (!geometry) return;
    if (resources.geometries.length < ICON_GEOMETRY_POOL_MAX) resources.geometries.push(geometry);
    else { geometry.dispose(); resources.stats.geometryDisposed++; }
  }
  // Track row work without allocations; sampled only by the debug snapshot.
  let rowLayoutBuilds = 0;
  function iconResourceSnapshot() {
    const resources = state.deps?.THREE && iconResourcesByThree.get(state.deps.THREE);
    return resources ? { ...resources.stats, pooledMaterials: resources.materials.length,
      pooledGeometries: resources.geometries.length, cachedTextures: resources.textures.size,
      liveCachedTextures: [...resources.textures.values()].filter(entry => entry.refs > 0).length,
      limits: { materials: ICON_MATERIAL_POOL_MAX, geometries: ICON_GEOMETRY_POOL_MAX, textures: ICON_TEXTURE_CACHE_MAX } } : null;
  }

  function popupCurrencyRuns(value) {
    const text = String(value ?? '');
    if (!/\d[ \t]*g\b/.test(text)) return null;
    if (window.HobunjiCurrencyLore?.glyphRuns) return window.HobunjiCurrencyLore.glyphRuns(text);
    // The standalone popup authoring editor does not initialize the gameplay HUD.
    // Match its run boundaries exactly, including the sign and punctuation.
    let runs = null; // Allocated only for actual currency.
    let offset = 0; // Start of the next Roman-font run.
    for (const match of text.matchAll(/(?<![\w.,])\d[\d,]*(?:\.\d+)?[ \t]*g\b/g)) {
      const glyphIndex = match.index + match[0].length - 1;
      if (!runs) runs = [];
      if (glyphIndex > offset) runs.push({ text: text.slice(offset, glyphIndex), currency: false });
      runs.push({ text: 'g', currency: true });
      offset = glyphIndex + 1;
    }
    if (runs && offset < text.length) runs.push({ text: text.slice(offset), currency: false });
    return runs;
  }

  // A text billboard is one canvas/texture as wide as its string. Past the GPU's
  // texture limit (8192) WebGPU rejects the texture and can lose the device, so
  // cap the characters drawn and report the offending text for tracing.
  const MAX_POPUP_CHARS = 90; // 90 glyphs at the largest (98px) font stays under 8192px.
  let lastClippedText = null; // Also stops a per-frame rebuild from flooding the console.
  function clipPopupText(value, source) {
    const text = String(value ?? '');
    if (text.length <= MAX_POPUP_CHARS) return text;
    if (lastClippedText !== text) {
      lastClippedText = text;
      console.warn(`[WorldPopupText] clipped ${text.length}-char ${source} text: ${text.slice(0, 400)}`);
    }
    return text.slice(0, MAX_POPUP_CHARS - 1) + '…';
  }
  const MAX_POPUP_CANVAS_PX = 8192; // Final guard for rows made of several segments.

  function makePlane(text, kind, layout, color, bonusReward = false) {
    text = clipPopupText(text, kind);
    const THREE = state.deps.THREE;
    const size = layout.worldHeight * (bonusReward ? 116 / 92 : 1); // Preserve glyph size despite the extra halo padding.
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const fontPx = 64;
    const romanFont = `900 ${fontPx}px ${POPUP_FONT_FAMILY}`; // Keeps numbers and words in the original popup font.
    const currencyFont = `${fontPx}px ${TANKAN_FONT_FAMILY}`; // Only the ganang suffix uses TankanScript.
    const runs = popupCurrencyRuns(text); // Mixed-font measurement occurs only on currency-bearing popups.
    ctx.font = romanFont;
    const textWidth = runs ? runs.reduce((total, run) => {
      ctx.font = run.currency ? currencyFont : romanFont;
      run.width = ctx.measureText(run.text).width;
      return total + run.width;
    }, 0) : ctx.measureText(text).width;
    const width = Math.ceil(textWidth + (bonusReward ? 52 : 28)); // Extra transparent padding prevents clipping the baked glow.
    canvas.width = Math.max(64, width);
    canvas.height = bonusReward ? 116 : 92;
    ctx.font = romanFont;
    const leftAligned = layout.textAlign === 'left';
    const textX = leftAligned ? (bonusReward ? 26 : 14) : canvas.width / 2;
    ctx.textAlign = leftAligned || runs ? 'left' : 'center';
    const paint = method => { // Shares the measured positions for both the stroke and fill passes.
      if (!runs) { ctx[method](text, textX, canvas.height / 2); return; }
      let x = leftAligned ? textX : textX - textWidth / 2;
      for (const run of runs) {
        ctx.font = run.currency ? currencyFont : romanFont;
        ctx[method](run.text, x, canvas.height / 2);
        x += run.width;
      }
    };
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 9;
    ctx.strokeStyle = 'rgba(15,10,8,.9)';
    paint('strokeText');
    ctx.fillStyle = color || state.settings.colors[kind] || '#fff';
    if (bonusReward) { ctx.shadowColor = '#ffcf58'; ctx.shadowBlur = 14; } // Baked once into the existing popup canvas; no render pass or animation.
    paint('fillText');
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    const aspect = canvas.width / canvas.height;
    const geometry = new THREE.PlaneGeometry(aspect, 1);
    const material = popupTextMaterial(THREE, texture);
    const plane = new THREE.Mesh(geometry, material);
    plane.scale.setScalar(size);
    plane.renderOrder = POPUP_RENDER_ORDER;
    plane.frustumCulled = false;
    plane.userData.isBillboard = true;
    return { plane, geometry, material, texture, width: aspect * size, height: size };
  }

  // Same canvas metrics/stroke as makePlane (the loot/reward list row), but a
  // row is a sequence of independently colored segments so one line can mix
  // a label with color-coded values. segment: { text, color?, small? }.
  function makeSegmentRowPlane(segments, layout) {
    const THREE = state.deps.THREE;
    const size = layout.worldHeight;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const fontPx = 64; // makePlane's loot-row size.
    const smallFontPx = 50; // Label words stay visibly subordinate to their values.
    const gapPx = 16; // Space between segments unless a segment asks to sit tight against the previous one.
    const parts = segments.filter(segment => segment && String(segment.text ?? '') !== '')
      .map(segment => ({ ...segment, text: clipPopupText(segment.text, 'info row') }));
    const fontFor = segment => `900 ${segment.small ? smallFontPx : fontPx}px ${POPUP_FONT_FAMILY}`;
    let total = 0;
    parts.forEach((segment, index) => {
      ctx.font = fontFor(segment);
      total += ctx.measureText(String(segment.text)).width + (index && !segment.tight ? gapPx : 0);
    });
    canvas.width = Math.min(MAX_POPUP_CANVAS_PX, Math.max(64, Math.ceil(total + 28)));
    canvas.height = 92;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    let x = 14;
    parts.forEach((segment, index) => {
      const text = String(segment.text);
      if (index && !segment.tight) x += gapPx;
      ctx.font = fontFor(segment);
      ctx.lineWidth = 9;
      ctx.strokeStyle = 'rgba(15,10,8,.9)';
      ctx.strokeText(text, x, canvas.height / 2);
      ctx.fillStyle = segment.color || (segment.small ? INFO_LABEL_COLOR : '#fff');
      ctx.fillText(text, x, canvas.height / 2);
      x += ctx.measureText(text).width;
    });
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    const aspect = canvas.width / canvas.height;
    const geometry = new THREE.PlaneGeometry(aspect, 1);
    const material = popupTextMaterial(THREE, texture);
    const plane = new THREE.Mesh(geometry, material);
    plane.scale.setScalar(size);
    plane.renderOrder = 1200;
    plane.frustumCulled = false;
    plane.userData.isBillboard = true;
    return { plane, geometry, material, texture, width: aspect * size, height: size };
  }

  function makeInteractionPlane(prompt, layout) {
    const THREE = state.deps.THREE; // Used to turn the segmented canvas into the normal billboard plane.
    const size = layout.worldHeight; // Used to preserve the authored interaction-list world height.
    const canvas = document.createElement('canvas'); // Used as the texture backing for the mixed-size, mixed-color row.
    const ctx = canvas.getContext('2d'); // Used to measure and paint each independently styled text segment.
    const inputPrefix = String(prompt.inputPrefix || '').trim(); // Hold hints share the bound glyph's existing color and spacing.
    const inputHint = String(prompt.inputHint || '').trim(); // Rendered in the semantic color of its matching arch input.
    const label = clipPopupText(String(prompt.label || prompt.text || '').trim(), 'interaction prompt'); // Split below so only the leading verb receives emphasis.
    const words = label.split(/\s+/).filter(Boolean); // Used to style each label word according to its grammatical role.
    const mainFontPx = 98; // Used for every meaningful word, including the input hint, verb, and object/context words.
    const connectorFontPx = 78; // Used to preserve the former prompt size for grammatical glue such as “to.”
    const gapPx = 34; // Used to leave a clearly visible extra space between the input prompt and its action text.
    const wordGapPx = 22; // Used between label words so zone labels such as “To Town” cannot visually collapse.
    const verbAfterToIndex = words[1]?.toLowerCase() === 'to' ? 2 : -1; // Used for labels such as “Hold to Take Egg,” where Take is the real action verb.
    const textWidth = (text, fontPx) => { // Used to size the canvas tightly enough for long rebound input names.
      if (!text) return 0;
      ctx.font = `900 ${fontPx}px ${POPUP_FONT_FAMILY}`;
      return ctx.measureText(text).width;
    };
    const prefixWidth = textWidth(inputPrefix, mainFontPx);
    const inputWidth = textWidth(inputHint, mainFontPx); // Used in the row's exact texture width.
    const labelWidth = words.reduce((total, word, index) => { // Used to size the canvas for mixed-size label tokens.
      const fontPx = INTERACTION_CONNECTORS.has(word.toLowerCase()) ? connectorFontPx : mainFontPx;
      return total + textWidth(word, fontPx) + (index ? wordGapPx : 0);
    }, 0);
    canvas.width = Math.min(MAX_POPUP_CANVAS_PX, Math.max(64, Math.ceil(28 + prefixWidth + (inputPrefix ? wordGapPx : 0) + inputWidth + (inputHint ? gapPx : 0) + labelWidth)));
    canvas.height = 112;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    let x = 14; // Tracks the next segment's left edge while painting the row.
    const drawSegment = (text, fontPx, color) => { // Used to give every segment the same strong dark readability outline.
      if (!text) return;
      ctx.font = `900 ${fontPx}px ${POPUP_FONT_FAMILY}`;
      ctx.lineWidth = 9;
      ctx.strokeStyle = 'rgba(15,10,8,.94)';
      ctx.strokeText(text, x, canvas.height / 2);
      ctx.fillStyle = color;
      ctx.fillText(text, x, canvas.height / 2);
      x += ctx.measureText(text).width;
    };
    drawSegment(inputPrefix, mainFontPx, INTERACTION_VERB_COLOR);
    if (inputPrefix) x += wordGapPx;
    drawSegment(inputHint, mainFontPx, prompt.inputColor || INTERACTION_INPUT_FALLBACK_COLOR);
    if (inputHint) x += gapPx;
    words.forEach((word, index) => { // Used to keep connector words small while emphasizing each actual action verb.
      if (index) x += wordGapPx;
      const isConnector = INTERACTION_CONNECTORS.has(word.toLowerCase());
      const isVerb = !isConnector && (index === 0 || index === verbAfterToIndex);
      drawSegment(word, isConnector ? connectorFontPx : mainFontPx, isVerb ? INTERACTION_VERB_COLOR : isConnector ? INTERACTION_CONNECTOR_COLOR : INTERACTION_OBJECT_COLOR);
    });
    const texture = new THREE.CanvasTexture(canvas); // Used as the billboard's live sRGB text texture.
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    const aspect = canvas.width / canvas.height; // Used to prevent horizontal stretching of mixed-size text.
    const geometry = new THREE.PlaneGeometry(aspect, 1); // Used as the row's camera-facing surface.
    const material = popupTextMaterial(THREE, texture); // Used to keep prompts readable through their target.
    const plane = new THREE.Mesh(geometry, material); // Added to the active scene by setInteractionPrompts.
    plane.scale.setScalar(size);
    plane.renderOrder = 1200;
    plane.frustumCulled = false;
    plane.userData.isBillboard = true;
    return { plane, geometry, material, texture, width: aspect * size, height: size };
  }

  function drawConditionCallout(parts, text) {
    const chars = Array.from(text || 'Hahai!');
    const ctx = parts.ctx;
    const canvas = parts.canvas;
    const fontPx = 64;
    const row = 66;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = `${fontPx}px ${TANKAN_FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    for (let index = 0; index < chars.length; index++) {
      const y = 20 + row * (index + 0.5);
      ctx.lineWidth = 9;
      ctx.strokeStyle = 'rgba(15,10,8,.92)';
      ctx.strokeText(chars[index], canvas.width / 2, y);
      ctx.fillStyle = state.settings.colors.conditionReady || '#fff4e2';
      ctx.fillText(chars[index], canvas.width / 2, y);
    }
    parts.texture.needsUpdate = true;
  }

  function makeConditionCalloutPlane(text, layout) {
    const THREE = state.deps.THREE;
    const chars = Array.from(text || 'Hahai!');
    const canvas = document.createElement('canvas');
    canvas.width = 112;
    canvas.height = Math.max(112, 40 + chars.length * 66);
    const ctx = canvas.getContext('2d');
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    const aspect = canvas.width / canvas.height;
    const geometry = new THREE.PlaneGeometry(aspect, 1);
    const material = popupTextMaterial(THREE, texture);
    const plane = new THREE.Mesh(geometry, material);
    const totalHeight = layout.worldHeight * Math.max(2.7, chars.length * 0.82); // Each stacked glyph reads at roughly the same scale as one centered reward-list row.
    plane.scale.setScalar(totalHeight);
    plane.renderOrder = 1201;
    plane.frustumCulled = false;
    plane.userData.isBillboard = true;
    const parts = { plane, geometry, material, texture, canvas, ctx, width: aspect * totalHeight, height: totalHeight };
    drawConditionCallout(parts, text);
    ensureTankanFont().then(loaded => {
      if (loaded && parts.plane.parent) drawConditionCallout(parts, text);
    });
    return parts;
  }

  function dispose(event) {
    event.plane.parent?.remove(event.plane);
    if (event.mode === 'iconEffect') {
      if (event.cancelled) return;
      event.cancelled = true; // Delayed loads cannot attach a retired popup or release its leases twice.
      for (const item of event.items) {
        event.plane.remove(item.mesh);
        releaseIconMaterial(event.resources, item.lease);
      }
      for (const entry of event.textures.values()) releaseIconTexture(event.resources, entry);
      releaseIconGeometry(event.resources, event.geometry);
      event.items.length = 0;
      event.textures.clear();
      event.geometry = null;
      event.onDispose?.();
      return;
    }
    event.geometry.dispose();
    releasePopupTextMaterial(event.material);
    event.texture.dispose();
  }

  // A rendered acquisition is handed to the readout after its floating popup finishes,
  // irrespective of the world popup style selected in the authoring tool.
  // RewardReadout excludes damage, non-acquisitions, and negative values.
  function forwardToReadout(event) {
    if (!event || event.kind === 'usefulnessXp' || event.interactionPrompt || !['centeredFiveRow', 'floatPlus'].includes(event.mode)) return; // Family gains never enter the player's acquisition readout.
    window.RewardReadout?.enqueue(event.kind, event.text, { color: state.settings.colors[event.kind], bonusReward: event.bonusReward === true });
  }

  function listFor(root) {
    return state.active
      .filter(event => event.root === root && event.mode === 'centeredFiveRow' && !event.interactionPrompt)
      .sort((a, b) => (PRIORITY[a.kind] ?? 99) - (PRIORITY[b.kind] ?? 99) || a.sequence - b.sequence);
  }

  function interactionListFor(root) {
    return state.active
      .filter(event => event.root === root && event.interactionPrompt)
      .sort((a, b) => a.sequence - b.sequence);
  }

  function claimFloatOffset(root, bounds, scatter = false, emphasis = false, compactCombat = scatter) {
    const worldHeight = state.settings.floatPlus.worldHeight;
    const radiusScale = compactCombat ? COMBAT_FLOAT_RADIUS_SCALE : 1; // Used for candidate offsets and spacing margins.
    const existing = state.active.filter(event => event.root === root && event.mode === 'floatPlus');
    const pathXClearance = worldHeight * radiusScale * (scatter ? 0.7 : 0.24); // Allow scattered numbers to drift outward without crossing nearby text.
    const pathYClearance = scatter ? Math.max(0.075, worldHeight * radiusScale * 0.55) : 0.075;
    // Reserve the full animation envelope (including the first-frame pop),
    // not just the resting text dimensions. Compute existing envelopes once
    // per emitted burst number, never on the frame loop.
    function envelope(x, y, width, height, scattered, peak) {
      const travel = scattered ? 0.22 : 0;
      const halfWidth = width * peak * 0.5, halfHeight = height * peak * 0.5;
      return { left: Math.min(x, x * (1 + travel)) - halfWidth,
        right: Math.max(x, x * (1 + travel)) + halfWidth + height * 0.12,
        bottom: Math.min(y, y * (1 + travel)) - halfHeight,
        top: Math.max(y, y * (1 + travel)) + halfHeight + 0.075 };
    }
    const peak = emphasis ? 1.4 : 1.1; // Same scale peak as the frame updater.
    const reserved = scatter ? existing.map(event => envelope(event.offsetX, event.offsetY, event.width, event.height, event.scatter, event.emphasis ? 1.4 : event.kind === 'damage' ? 1.1 : 1)) : null;
    const isFree = point => {
      if (reserved) {
        const candidate = envelope(point.x, point.y, bounds.width, bounds.height, true, peak);
        return reserved.every(other => candidate.right + worldHeight * radiusScale * 0.1 < other.left || candidate.left > other.right + worldHeight * radiusScale * 0.1 ||
          candidate.top + worldHeight * radiusScale * 0.1 < other.bottom || candidate.bottom > other.top + worldHeight * radiusScale * 0.1);
      }
      return existing.every(event =>
        Math.abs(point.x - event.offsetX) > (bounds.width + event.width) * 0.5 + pathXClearance ||
        Math.abs(point.y - event.offsetY) > (bounds.height + event.height) * 0.5 + pathYClearance);
    };
    const searchCount = Math.max(240, (existing.length + 1) * 240);
    const preferNear = scatter && compactCombat && existing.length > 0; // Preserve the first popup's direction; only tighten subsequent placements.
    let nearest = null, nearestDistanceSq = Infinity; // Best non-overlapping candidate in camera-plane distance.
    for (let index = 0; index < searchCount; index++) {
      const angle = index * 2.399963229728653 + (scatter ? 0.55 : 0);
      const radius = scatter
        ? Math.max(0.18, worldHeight * 1.8) * radiusScale * Math.sqrt(1 + index / 7) // Start off-center and distribute the burst in different directions.
        : Math.max(0.18, worldHeight * 3.2) * radiusScale * Math.sqrt(index / 239);
      if (preferNear && radius * radius * 0.85 * 0.85 >= nearestDistanceSq) break; // All subsequent ellipse samples have a greater minimum distance.
      const point = { x: Math.cos(angle) * radius * (scatter ? 1.35 : 1), y: Math.sin(angle) * radius * (scatter ? 0.85 : 0.62) };
      if (!preferNear) {
        if (isFree(point)) return point;
        continue;
      }
      const distanceSq = point.x * point.x + point.y * point.y; // Actual radius, not the elliptical spiral parameter.
      if (distanceSq >= nearestDistanceSq || !isFree(point)) continue; // Avoid checking envelopes for candidates that cannot improve the result.
      nearest = point;
      nearestDistanceSq = distanceSq;
    }
    if (nearest) return nearest;
    if (reserved) return { x: 0, y: reserved.reduce((top, item) => Math.max(top, item.top), 0) + bounds.height * peak * 0.5 + worldHeight * radiusScale * 0.1 }; // Safe fallback for an unusually crowded burst.
    const topEdge = existing.reduce((top, event) => Math.max(top, event.offsetY + event.height * 0.5), 0);
    return { x: 0, y: topEdge + bounds.height * 0.5 + pathYClearance };
  }

  function spawn(entry) {
    const mode = entry.scatter ? 'floatPlus' : entry.modeOverride || state.settings.assignments[entry.kind]; // Combat bursts never inherit list assignments.
    if (!state.deps || !entry.root || (mode !== 'floatPlus' && mode !== 'centeredFiveRow')) return null;
    const cfg = state.settings[mode];
    const scene = entry.scene || state.deps.getActiveScene?.(); // Resolved scene owner is retained so zone cleanup sees default-scene rewards.
    if (!scene?.add) return null;
    const compactCombat = mode === 'floatPlus' && (entry.kind === 'damage' || entry.kind === 'healing' || entry.scatter === true); // Only combat-style floating text uses compact sizing.
    const sizeMultiplier = (entry.emphasis ? 1.65 : 1) * (compactCombat ? COMBAT_FLOAT_TEXT_SCALE : 1); // Retains impact emphasis and the same scale throughout the animation.
    const planeCfg = mode === 'centeredFiveRow'
      ? { ...cfg, worldHeight: cfg.worldHeight * CENTERED_LIST_SCALE }
      : sizeMultiplier !== 1 ? { ...cfg, worldHeight: cfg.worldHeight * sizeMultiplier } : cfg;
    const parts = makePlane(entry.text, entry.kind, planeCfg, entry.color, entry.bonusReward);
    const event = { ...entry, scene, ...parts, mode, sizeMultiplier: sizeMultiplier * (entry.bonusReward ? 116 / 92 : 1), sequence: state.sequence++, startedAt: performance.now(), lifetimeMs: cfg.lifetimeMs, listSlot: -1, offsetX: 0, offsetY: 0 };
    if (mode === 'centeredFiveRow') {
      if (entry.bonusReward) {
        event.rowHeight = planeCfg.worldHeight; // Original glyph grid, independent of the extra transparent halo.
        event.rowWidth = Math.max(0, event.width - 24 * planeCfg.worldHeight / 92); // Keep the left glyph edge aligned with ordinary loot.
      }
      const list = listFor(entry.root);
      if (list.length >= cfg.maxRows) {
        const oldest = list.reduce((candidate, item) => item.sequence < candidate.sequence ? item : candidate, list[0]);
        forwardToReadout(oldest); // A sixth world reward cannot erase a gain before it reaches the reading queue.
        dispose(oldest);
        state.active.splice(state.active.indexOf(oldest), 1);
      }
      listFor(entry.root).forEach((item, index) => { item.listSlot = index; });
      event.listSlot = listFor(entry.root).length;
    } else {
      const offset = claimFloatOffset(entry.root, parts, entry.scatter, entry.emphasis, compactCombat);
      event.offsetX = offset.x;
      event.offsetY = offset.y;
    }
    scene.add(event.plane);
    state.active.push(event);
    return event.sequence;
  }

  function iconAnchorScene(root) {
    for (let node = root; node && node.visible !== false; node = node.parent) {
      if (node.isScene) return node;
    }
    return null;
  }

  function showIconEffect(root, { kind, duration, height, offsetX = 0, headOffset = null, getSide, size, loadParts, sample, onDispose, immutableCanvases = false }) {
    const THREE = state.deps?.THREE; // Uses the same scene and Three instance as text popups.
    const pngSurface = window.HobunjiSpritePngSurface; // Shared authored-PNG canvas and unlit material factories.
    const scene = iconAnchorScene(root); // Capture the real scene so zone eviction also cancels loading effects.
    if (!THREE || !pngSurface || !scene?.add) return false;
    const previous = state.active.findIndex(event => event.mode === 'iconEffect' && event.kind === kind && event.root === root);
    if (previous >= 0) dispose(state.active.splice(previous, 1)[0]);
    else if (countIconEffects(kind) >= MAX_ICON_EFFECTS) return false;

    const plane = new THREE.Group(); // One world-space billboard for all animated icon parts.
    plane.visible = false;
    const event = { mode: 'iconEffect', kind, root, scene, plane, items: [], textures: new Map(),
      resources: iconResourcesFor(THREE), height, offsetX, headOffset, getSide, size, sample, onDispose, animalSide: -1, lifetimeMs: duration, startedAt: null };
    state.active.push(event);
    Promise.resolve().then(loadParts).then(parts => {
      if (event.cancelled) return;
      if (iconAnchorScene(root) !== scene || !parts.some(part => part.canvas)) throw new Error('Icon popup has no visible anchor or artwork');
      event.geometry = acquireIconGeometry(event.resources, THREE);
      for (const part of parts) {
        if (!part.canvas) continue;
        let entry = event.textures.get(part.canvas); // Coins share one reference/upload per artwork per event.
        if (!entry) {
          entry = acquireIconTexture(event.resources, THREE, pngSurface, part.canvas, part.name, immutableCanvases === true);
          event.textures.set(part.canvas, entry);
        }
        const lease = acquireIconMaterial(event.resources, THREE, pngSurface, entry.texture, part.name);
        let mesh;
        try {
          mesh = new THREE.Mesh(event.geometry, lease.material); // Canvas-backed mesh qualifies for the popup overlay.
        } catch (error) {
          releaseIconMaterial(event.resources, lease);
          throw error;
        }
        event.items.push({ ...part, mesh, lease }); // Register the lease before attaching, even if an add-time hook throws.
        mesh.name = part.name;
        mesh.renderOrder = POPUP_RENDER_ORDER;
        mesh.frustumCulled = false;
        mesh.visible = false;
        plane.add(mesh);
      }
      scene.add(plane);
      event.startedAt = performance.now();
    }).catch(() => {
      if (event.cancelled) return;
      const index = state.active.indexOf(event);
      if (index >= 0) state.active.splice(index, 1);
      dispose(event);
    });
    return true;
  }

  function countIconEffects(kind) {
    return state.active.filter(event => event.mode === 'iconEffect' && event.kind === kind).length;
  }

  function updateIconEffect(event, camera, cameraRight, now) {
    if (iconAnchorScene(event.root) !== event.scene) return false;
    if (event.startedAt === null) return true;
    const progress = Math.max(0, (now - event.startedAt) / event.lifetimeMs);
    if (progress >= 1) return false;
    const { root, plane, size } = event; // Read current actor transform while the separate overlay follows it.
    root.getWorldPosition(plane.position);
    const matrix = root.matrixWorld.elements; // Basis lengths preserve the actor's world scale without inheriting its rotation.
    const scaleX = Math.hypot(matrix[0], matrix[1], matrix[2]);
    const scaleY = Math.hypot(matrix[4], matrix[5], matrix[6]);
    plane.position.y += event.height * scaleY;
    let mirror = event.getSide?.() === -1 ? -1 : 1; // Read the live setting so in-flight reactions move with a portrait flip.
    let sideOffset = event.offsetX * scaleX * mirror; // Default camera-facing displacement works for humanoids and non-animal icons.
    if (event.headOffset) {
      const head = event.headOffset; // Reuses the source-space chathead center and half-width captured when the reaction started.
      const frontPlane = head.avatarRef?.frontPlane; // The actual card can turn separately from the root during the camera deadzone correction.
      frontPlane?.updateWorldMatrix(true, false);
      const card = frontPlane?.matrixWorld.elements; // The back card maps the same source X direction through its mirrored texture.
      if (card) plane.position.y = card[13] + event.height * card[5]; // Anchor to the rendered card's center after its ground-padding adjustment.
      const axisProjection = card
        ? card[0] * cameraRight.x + card[1] * cameraRight.y + card[2] * cameraRight.z
        : -(matrix[8] * cameraRight.x + matrix[9] * cameraRight.y + matrix[10] * cameraRight.z);
      const signedWidth = Number.isFinite(axisProjection) ? axisProjection : 0; // Zero-width cards retain the last side until the other face becomes visible.
      const headCenterScreenX = head.centerX * head.width * signedWidth; // Places the crop center relative to the animal root along the projected sprite width.
      const headHalfScreenWidth = head.halfWidth * head.width * Math.abs(signedWidth); // Head crop always extends equally left and right of its projected center.
      const sourceSide = head.sourceSide === 1 ? 1 : -1; // Source-space head location comes from the authored species crop, not a fixed all-animals-face-left rule.
      if (Math.abs(signedWidth) > 1e-6) event.animalSide = signedWidth * sourceSide < 0 ? -1 : 1; // Mirror the crop's actual outward edge into camera space; edge-on cards retain their last side.
      sideOffset = headCenterScreenX + event.animalSide * (headHalfScreenWidth + head.gap * scaleX);
      mirror = -event.animalSide; // Play emoji motion outward from whichever side holds this species' visible head.
    }
    plane.position.addScaledVector(cameraRight, sideOffset); // Horizontal displacement remains in screen space rather than world X.
    plane.quaternion.copy(camera.quaternion);
    plane.visible = true;
    for (const item of event.items) {
      const pose = event.sample(progress, item.part, item.index); // The reaction owns its source choreography.
      const mesh = item.mesh;
      mesh.visible = pose.alpha > 0.001;
      mesh.position.set(pose.x * size * scaleX * mirror, pose.y * size * scaleY, 0);
      mesh.scale.set(size * scaleX * pose.scale * item.widthScale, size * scaleY * pose.scale * item.heightScale, 1);
      mesh.material.opacity = pose.alpha;
      mesh.rotation.z = pose.rotation * Math.PI / 180 * mirror;
    }
    return true;
  }

  const socialGains = new Map(); // Coalesces frequent social ticks into one readable player popup per kind.
  let socialGainTimer = null; // One short event timer flushes all ongoing social gains together.
  let lastSocialGains = []; // Exposed in debugSnapshot for mobile verification.
  function queueSocialGain(kind, amount, subject = '', recipientId = subject) {
    if (!['favor', 'rapport', 'romance', 'festivalFun', 'livestockFavor'].includes(kind) || !Number.isFinite(amount) || amount <= 0) return false;
    const entry = socialGains.get(kind) || { amount: 0, subjects: new Map() }; // Accumulates actual applied gains, not requested amounts.
    entry.amount += amount;
    if (subject) entry.subjects.set(String(recipientId || subject), String(subject));
    socialGains.set(kind, entry);
    if (socialGainTimer === null) socialGainTimer = setTimeout(() => {
      socialGainTimer = null;
      lastSocialGains = [];
      for (const [type, gain] of socialGains) {
        const label = { favor: 'Favor', rapport: 'Bonding', romance: 'Romance', festivalFun: 'Festival Fun', livestockFavor: 'Livestock Favor' }[type]; // Player-facing labels distinguish the five progress types.
        const value = Math.round(gain.amount * 100) / 100; // Preserve small continuous gains rather than rounding them to zero.
        const subject = gain.subjects.values().next().value || ''; // Display label is independent of the unique recipient id.
        const target = gain.subjects.size === 1 ? (type === 'livestockFavor' ? subject : state.deps?.getNpcName?.(subject) || subject) : gain.subjects.size > 1 ? `${gain.subjects.size} recipients` : ''; // Names a single target or summarizes a group.
        const text = `${target ? target + ': ' : ''}+${value || '<0.01'} ${label}`; // Existing centered reward list supplies placement and fade.
        queueReward(type, text);
        lastSocialGains.push({ kind: type, amount: gain.amount, text, recipients: [...gain.subjects.keys()] });
      }
      socialGains.clear();
    }, 1000);
    return true;
  }

  let bonusRewardDepth = 0; // Synchronous inventory writes mark their own popup, never later unrelated rewards.
  function withBonusReward(grant) {
    bonusRewardDepth++;
    try { return grant(); } finally { bonusRewardDepth--; }
  }
  function flushRewards() {
    // Canvas textures retain whichever font was available at rasterization.
    // Only a batch containing currency waits for the already-started font load.
    if ((tankanFontState === 'idle' || tankanFontState === 'loading') &&
        state.pending.some(entry => popupCurrencyRuns(entry.text))) {
      ensureTankanFont().then(flushRewards);
      return;
    }
    state.flushQueued = false;
    const batch = state.pending.splice(0).sort((a, b) => (PRIORITY[a.kind] ?? 99) - (PRIORITY[b.kind] ?? 99));
    batch.forEach(spawn);
  }

  function queueReward(kind, text, options = {}) {
    const bonusReward = (kind === 'loot' || kind === 'currency') && (options.bonusReward === true || bonusRewardDepth > 0); // Capture the flag before the existing microtask flush.
    state.pending.push({ kind, text: String(text), root: options.root || state.deps?.playerRoot, scene: options.scene || state.deps?.getActiveScene?.(), modeOverride: options.mode, bonusReward });
    if (state.flushQueued) return;
    state.flushQueued = true;
    queueMicrotask(flushRewards);
  }

  function showFamilyUsefulness(root, amount) {
    const camera = state.deps?.camera, scene = state.deps?.getActiveScene?.();
    if (!root || !camera || !scene || iconAnchorScene(root) !== scene || !Number.isFinite(amount) || amount <= 0) return false;
    const point = avatarCentroidWorld(root); // Only project on actual awards, never scan family members each frame.
    if (!point?.project) return false;
    point.project(camera);
    if (![point.x, point.y, point.z].every(Number.isFinite) || Math.abs(point.x) > 1 || Math.abs(point.y) > 1 || Math.abs(point.z) > 1) return false;
    const rounded = Math.round(amount * 100) / 100;
    return spawn({ kind: 'usefulnessXp', text: '+' + (rounded || '<0.01') + ' Usefulness XP', root, scene, modeOverride: 'floatPlus' }) != null;
  }
  function showChange(kind, amount, options = {}) {
    const value = Math.round(Math.abs(Number(amount) || 0) * 10) / 10;
    if (!value) return null;
    const sign = Number(amount) >= 0 ? '+' : '-';
    const text = options.text || `${sign}${value}`;
    if (kind === 'damage' || kind === 'healing') return spawn({ kind, text, root: options.root || state.deps?.playerRoot, scene: options.scene, modeOverride: options.mode, color: options.color, scatter: options.scatter === true, emphasis: options.emphasis === true });
    queueReward(kind, text, options);
    return state.sequence;
  }

  // Resolve ownership at the actual hit, never by proximity.
  function isLocalCombatSource(attacker) {
    const registry = window.ActorRegistry; // Shared player/companion ownership authority.
    return !!attacker && !!registry && (registry.isLocalPlayer(attacker) ||
      registry.isLocalPlayer(registry.ownerPlayerOf(attacker)));
  }

  let lastCombatEffect = null; // Existing debug snapshot exposes the last emitted combat number.
  function showCombatEffect(entity, id, amount, credited, source = 'attack') {
    if (!credited || !(amount > 0) || !Number.isFinite(amount) || window.ActorRegistry?.isPlayer(entity)) return null;
    const root = entity?.avatarRef?.group || entity?.root; // Existing avatar anchor.
    const scene = state.deps?.getActiveScene?.(); // Never draw another area's combat in the local scene.
    if (!root || !scene || iconAnchorScene(root) !== scene) return null;
    const value = Math.round(amount * 10) / 10; // Authored damage-number precision.
    if (!value) return null;
    const label = id === 'health' ? '' : id === 'footing' ? 'Footing' : (window.ResourceSystem?.AFFLICTIONS?.[id]?.name || id).replace(/\s+(Health|Stamina|Footing)$/i, ''); // Short popup labels omit only the trailing resource name.
    const palette = window.HOBUNJI_CONFIG?.resourceRings; // Shared authored resource and affliction colors, resolved only on a real hit.
    const color = id === 'footing' ? palette?.colors?.footing : palette?.afflictionColors?.[id]; // Health retains the popup editor's authored damage color.
    const text = label ? `-${value} ${label}` : undefined;
    const sequence = showChange('damage', -value, { root, scene, text, color, mode: 'floatPlus', scatter: true });
    if (sequence != null) lastCombatEffect = { id, amount: value, sequence, source, color: color || null, at: Date.now() };
    return sequence;
  }

  // One callout per resolved outcome; ordinary miss/evade feedback is
  // deliberately smaller than emphatic impact/headshot feedback.
  function showCombatCallout(entity, text, allowPlayer = false, emphasis = true) {
    const isPlayer = window.ActorRegistry?.isPlayer(entity) === true;
    if (isPlayer && !allowPlayer) return null;
    const root = entity?.avatarRef?.group || entity?.root // Same target anchor as the applied numbers.
      || (isPlayer && window.ActorRegistry?.isLocalPlayer?.(entity) ? state.deps?.playerRoot : null);
    const scene = state.deps?.getActiveScene?.();
    if (!root || !scene || iconAnchorScene(root) !== scene) return null;
    return spawn({ kind: 'damage', text, root, scene, scatter: true, emphasis, color: '#ffe181' });
  }

  function showImpactCallout(entity) { return showCombatCallout(entity, 'IMPACT!!!', true); }
  let lastOutcomeCallout = null; // Mobile-readable latest resolved miss/evade presentation.
  const outcomeCallouts = { miss: 0, evade: 0 }; // Session totals only; no combatant scan or history retention.
  function showOutcomeCallout(entity, key, text) {
    if (!entity || window.Combat?.shouldPresentCombatVfx?.(entity) === false) return null;
    const sequence = showCombatCallout(entity, text, true, false);
    if (sequence != null) {
      outcomeCallouts[key]++;
      lastOutcomeCallout = { text, actor: entity.id ?? entity.creatureKey ?? (window.ActorRegistry?.isLocalPlayer?.(entity) ? 'player' : null), sequence };
    }
    return sequence;
  }
  function showMissCallout(entity) { return showOutcomeCallout(entity, 'miss', 'MISS!'); }
  function showEvadeCallout(entity) { return showOutcomeCallout(entity, 'evade', 'EVADE!'); }
  function showHeadshotCallout(entity, attacker) {
    return isLocalCombatSource(attacker) ? showCombatCallout(entity, 'HEADSHOT!!!') : null;
  }

  function finishLevelUpAnnouncement() {
    if (state.levelUpTimer != null) clearTimeout(state.levelUpTimer);
    state.levelUpTimer = null;
    state.levelUpActive = null;
    drainLevelUpAnnouncements();
  }

  function drainLevelUpAnnouncements() {
    if (state.levelUpActive) return true;
    // An announcement the renderer rejects (no player root / Ambient Dialogue
    // unavailable at that moment) is skipped rather than ending the drain:
    // this also runs from the previous announcement's timer, and returning
    // early there used to leave the rest of the queue stranded until some
    // unrelated future level-up happened to restart it.
    while (state.levelUpQueue.length) {
      const next = state.levelUpQueue.shift(); // Next Skill/Mastery milestone waiting for the shared Ambient Dialogue renderer.
      const root = next.root || state.deps?.playerRoot; // Live player root used to resolve the avatar-only presentation anchor.
      const show = window.AmbientDialogue?.show; // Existing animal/NPC popup dialogue renderer reused verbatim for progression text.
      if (!root || typeof show !== 'function') continue;
      const anchorRoot = avatarMetrics(root)?.avatarRoot || root; // Excludes direct held-item/attachment roots so drawn gear cannot pull the "above head" anchor away from the body.
      const durationMs = Math.max(500, Number(next.durationMs) || 1600); // Matches the short discovery-text lifetime used by animal companion warnings.
      const event = show(anchorRoot, next.text, {
        speakerId: 'player-progression',
        mode: 'overhead',
        tone: 'animal',
        durationMs,
        scene: next.scene,
      }); // Active Ambient Dialogue event whose lifetime gates the next queued progression announcement.
      if (!event) continue;
      state.levelUpActive = { text: next.text, durationMs };
      state.levelUpTimer = setTimeout(finishLevelUpAnnouncement, durationMs + 80);
      return true;
    }
    return false; // Nothing could be shown (queue now empty); queueLevelUp's caller falls back to a toast.
  }

  function queueLevelUp(text, options = {}) {
    const message = String(text || '').trim(); // Final milestone copy shown above the player's head.
    const root = options.root || state.deps?.playerRoot; // Validates that the WorldPopupText bridge has its normal player anchor before accepting the event.
    if (!message || !root || typeof window.AmbientDialogue?.show !== 'function') return false;
    state.levelUpQueue.push({ text: message, root, scene: options.scene, durationMs: options.durationMs });
    if (state.levelUpActive) return true;
    if (drainLevelUpAnnouncements()) return true;
    state.levelUpQueue.length = 0;
    return false;
  }

  function cancelInteractionPromptClear() {
    if (state.interactionClearTimer == null) return;
    clearTimeout(state.interactionClearTimer);
    state.interactionClearTimer = null;
  }

  function clearInteractionPrompts() {
    cancelInteractionPromptClear();
    for (let index = state.active.length - 1; index >= 0; index--) {
      if (!state.active[index].interactionPrompt) continue;
      dispose(state.active[index]);
      state.active.splice(index, 1);
    }
    state.interactionSignature = '';
  }

  function scheduleInteractionPromptClear() {
    if (state.interactionClearTimer != null) return;
    state.interactionClearTimer = setTimeout(() => {
      state.interactionClearTimer = null;
      clearInteractionPrompts();
    }, INTERACTION_CLEAR_GRACE_MS);
  }

  function setInteractionPrompts(root, prompts, options = {}) {
    const entries = (prompts || []).filter(prompt => prompt && (prompt.allowed !== false || prompt.showWhenUnavailable))
      .slice(0, state.settings.centeredFiveRow.maxRows)
      .map(prompt => ({
        text: String(prompt.text || prompt.label || '').trim(),
        label: String(prompt.label || prompt.text || '').trim(),
        action: prompt.action || '',
        inputActionId: prompt.inputActionId || '',
        inputHint: String(prompt.inputHint || '').trim(),
        inputPrefix: String(prompt.inputPrefix || '').trim(),
        inputColor: prompt.inputColor || INTERACTION_INPUT_FALLBACK_COLOR,
      }))
      .filter(prompt => prompt.label);
    if (!root || !entries.length) {
      scheduleInteractionPromptClear();
      return [];
    }
    cancelInteractionPromptClear();
    const signature = `${root.uuid || root.name || 'root'}|${entries.map(entry => `${entry.action}:${entry.inputActionId}:${entry.inputHint}:${entry.inputPrefix}:${entry.inputColor}:${entry.label}`).join('|')}`;
    if (signature === state.interactionSignature) return interactionListFor(root).map(event => event.sequence);
    clearInteractionPrompts();
    state.interactionSignature = signature;
    const cfg = state.settings.centeredFiveRow;
    const interactionCfg = { ...cfg, worldHeight: cfg.worldHeight * INTERACTION_LIST_SCALE };
    const scene = options.scene || state.deps?.getActiveScene?.();
    if (!scene) return [];
    return entries.map((entry, listSlot) => {
      const parts = makeInteractionPlane(entry, interactionCfg);
      const event = {
        ...entry, ...parts, root, scene, kind: 'interaction', mode: 'centeredFiveRow',
        interactionPrompt: true, sequence: state.sequence++, listSlot,
        startedAt: performance.now(), lifetimeMs: Infinity, offsetX: 0, offsetY: 0,
      };
      scene.add(event.plane);
      state.active.push(event);
      return event.sequence;
    });
  }

  function clearConditionCallout() {
    if (!state.conditionCallout) return;
    dispose(state.conditionCallout);
    state.conditionCallout = null;
  }

  function setConditionCallout(root, enabled, options = {}) {
    if (!enabled || !root || !state.deps) {
      clearConditionCallout();
      return null;
    }
    const text = String(options.text || 'Hahai!');
    const scene = options.scene || state.deps.getActiveScene?.();
    if (!scene) {
      clearConditionCallout();
      return null;
    }
    const signature = `${root.uuid || root.name || 'root'}|${text}`;
    const existing = state.conditionCallout;
    if (existing?.signature === signature) {
      if (existing.plane.parent !== scene) {
        existing.plane.parent?.remove(existing.plane);
        scene.add(existing.plane);
      }
      existing.scene = scene;
      return existing.sequence;
    }

    clearConditionCallout();
    const parts = makeConditionCalloutPlane(text, state.settings.centeredFiveRow);
    const event = {
      ...parts, root, scene, text, signature,
      kind: 'conditionReady', conditionCallout: true,
      sequence: state.sequence++, startedAt: performance.now(), lifetimeMs: Infinity,
    };
    scene.add(event.plane);
    state.conditionCallout = event;
    return event.sequence;
  }

  function syncInteractionPrompts(options = {}) {
    const buttons = Array.isArray(options.buttons) ? options.buttons : [];
    const isWorldInteraction = typeof options.isWorldInteraction === 'function'
      ? options.isWorldInteraction
      : button => !!button?.worldInteraction;
    const worldInteractions = buttons.filter(isWorldInteraction);
    // Every interactible world target uses the list presentation, including
    // a single available action. This keeps discovery and input hints
    // consistent instead of silently switching UI modes by option count.
    const show = options.enabled !== false && worldInteractions.length > 0;
    if (!show || !options.root) {
      if (options.enabled === false) clearInteractionPrompts();
      else scheduleInteractionPromptClear();
      return [];
    }
    const promptKeys = options.promptKeys || ['E', 'Q', 'F3', 'F4', 'F5'];
    const promptInputs = Array.isArray(options.promptInputs) ? options.promptInputs : []; // Preferred structured hints carry semantic action IDs and arch-matched colors.
    const prompts = worldInteractions.flatMap(button => {
      const slot = buttons.indexOf(button);
      const promptInput = promptInputs[slot] || null; // Supplies the binding label, semantic action, and matching color for this exact list row.
      const keyHint = options.showInputHints !== false && slot >= 0 // Used as the colored leading segment, including rebound keys/buttons.
        ? String(promptInput ? (promptInput.label || '') : (promptKeys[slot] || `Action ${slot + 1}`)) // A structured but unusable binding must stay blank, not resurrect the obsolete positional E/Q/F3 hint.
        : '';
      const prompt = {
        ...button,
        text: `${keyHint}${keyHint ? '  ' : ''}${button.label}`,
        inputActionId: promptInput?.actionId || '',
        inputHint: keyHint,
        inputColor: promptInput?.color || INTERACTION_INPUT_FALLBACK_COLOR,
      };
      return button.holdLabel && keyHint ? [prompt,{...prompt,action:`${button.action}:hold-hint`,label:button.holdLabel,inputPrefix:'Hold',text:`Hold ${keyHint}  ${button.holdLabel}`}] : [prompt]; // Informational list row only: no duplicate arch button or input dispatch.
    });
    return setInteractionPrompts(options.root, prompts, { scene: options.scene });
  }

  // ── Persistent info lists (Perception Mode) ─────────────────────────
  // Rows render exactly like the loot list (same font, stroke, row scale and
  // spacing) but mirrored to the opposite side of the root and right-aligned
  // against it, so they never collide with a loot/reward list on the same
  // object. entries: [{ key, root, rows: [[segment, ...], ...], lift?,
  // objectAnchor? }]. objectAnchor skips the avatar lookup for plain props
  // (crops), anchoring at root's world position raised by `lift`.
  function disposeInfoList(list) {
    list.rows.forEach(dispose);
    list.rows.length = 0;
  }

  function clearInfoLists() {
    for (const list of state.infoLists.values()) disposeInfoList(list);
    state.infoLists.clear();
  }

  function syncInfoLists(entries, options = {}) {
    if (!state.deps) return 0;
    const scene = options.scene || state.deps.getActiveScene?.();
    if (!scene) { clearInfoLists(); return 0; }
    const cfg = state.settings.centeredFiveRow;
    const layout = { ...cfg, worldHeight: cfg.worldHeight * CENTERED_LIST_SCALE };
    const seen = new Set();
    for (const entry of entries || []) {
      if (!entry?.key || !entry.root || !Array.isArray(entry.rows) || !entry.rows.length) continue;
      seen.add(entry.key);
      const rows = entry.rows.slice(0, cfg.maxRows);
      const signature = JSON.stringify(rows);
      const existing = state.infoLists.get(entry.key);
      if (existing && existing.signature === signature && existing.root === entry.root) {
        existing.lift = Number(entry.lift) || 0;
        existing.objectAnchor = !!entry.objectAnchor;
        for (const row of existing.rows) {
          if (row.plane.parent !== scene) { row.plane.parent?.remove(row.plane); scene.add(row.plane); }
        }
        continue;
      }
      if (existing) disposeInfoList(existing);
      const list = {
        root: entry.root, signature, lift: Number(entry.lift) || 0, objectAnchor: !!entry.objectAnchor,
        rows: rows.map(segments => makeSegmentRowPlane(segments, layout)),
      };
      list.rows.forEach(row => scene.add(row.plane));
      state.infoLists.set(entry.key, list);
    }
    for (const [key, list] of state.infoLists) {
      if (seen.has(key)) continue;
      disposeInfoList(list);
      state.infoLists.delete(key);
    }
    return state.infoLists.size;
  }

  const _infoAnchor = { center: null }; // Scratch Vector3, created once deps.THREE exists.
  function updateInfoLists(camera, cameraRight) {
    if (!state.infoLists.size) return;
    const THREE = state.deps.THREE;
    if (!_infoAnchor.center) _infoAnchor.center = new THREE.Vector3();
    const center = _infoAnchor.center;
    const cfg = state.settings.centeredFiveRow;
    for (const [key, list] of state.infoLists) {
      if (!list.root?.parent) {
        disposeInfoList(list);
        state.infoLists.delete(key);
        continue;
      }
      let width = 1, combinedHeight = 0.5;
      if (list.objectAnchor) {
        list.root.updateWorldMatrix?.(true, false);
        list.root.getWorldPosition(center);
      } else {
        const metrics = avatarMetrics(list.root);
        if (!metrics) continue;
        center.copy(metrics.center);
        width = metrics.width;
        combinedHeight = metrics.combinedHeight;
      }
      center.y += list.lift + combinedHeight * cfg.yOffsetPercent / 100;
      const sideOffset = Math.abs(width * cfg.xOffsetPercent / 100); // The loot list's own offset, mirrored to the other side.
      const centerSlot = (list.rows.length - 1) * 0.5;
      list.rows.forEach((row, slot) => {
        row.plane.position.copy(center);
        row.plane.position.y += (centerSlot - slot) * row.height * cfg.rowSpacing;
        row.plane.position.addScaledVector(cameraRight, -(sideOffset + row.width * 0.5)); // Right edge hugs the object; text grows away from it.
        row.plane.quaternion.copy(camera.quaternion);
        row.material.opacity = 1;
      });
    }
  }

  function clearAimLabel() {
    if (!state.aimLabel) return;
    dispose(state.aimLabel);
    state.aimLabel = null;
  }

  function setAimLabel(root, text, options = {}) {
    const label = String(text || '').trim();
    if (!root || !label || !state.deps) {
      clearAimLabel();
      return null;
    }
    const scene = options.scene || state.deps.getActiveScene?.();
    if (!scene) {
      clearAimLabel();
      return null;
    }
    const signature = (root.uuid || root.name || 'root') + '|' + label;
    if (state.aimLabel?.signature === signature) {
      if (state.aimLabel.plane.parent !== scene) {
        state.aimLabel.plane.parent?.remove(state.aimLabel.plane);
        scene.add(state.aimLabel.plane);
      }
      state.aimLabel.scene = scene;
      return state.aimLabel.sequence;
    }
    clearAimLabel();
    const parts = makePlane(label, 'interaction', { worldHeight: options.worldHeight || 0.22, textAlign: 'center' });
    const event = {
      ...parts, root, scene, text: label, signature,
      kind: 'interaction', aimLabel: true,
      sequence: state.sequence++, startedAt: performance.now(), lifetimeMs: Infinity,
    };
    scene.add(event.plane);
    state.aimLabel = event;
    return event.sequence;
  }

  function updateAimLabel(camera) {
    const event = state.aimLabel;
    if (!event) return;
    const metrics = avatarMetrics(event.root);
    if (!metrics || !event.root?.parent) {
      clearAimLabel();
      return;
    }
    let anchor;
    if (metrics.avatarRoot?.localToWorld) {
      const placementRatio = Number(metrics.avatarRoot.userData?.portraitVerticalPlacementRatio ?? 0.5);
      anchor = new state.deps.THREE.Vector3(0, (placementRatio - 0.5) * metrics.height + metrics.height * 0.68, 0);
      metrics.avatarRoot.localToWorld(anchor);
    } else {
      anchor = metrics.center.clone();
      anchor.y += metrics.height * 0.68;
    }
    event.plane.position.copy(anchor);
    event.plane.quaternion.copy(camera.quaternion);
    event.material.opacity = 1;
  }

  function updateConditionCallout(camera, cameraRight) {
    const event = state.conditionCallout;
    if (!event) return;
    const metrics = avatarMetrics(event.root);
    if (!metrics || !event.root?.parent) {
      clearConditionCallout();
      return;
    }
    const cfg = state.settings.centeredFiveRow;
    const center = metrics.center.clone();
    const mirroredListOffset = Math.abs(metrics.width * cfg.xOffsetPercent / 100) + event.width * 0.5; // Same horizontal list offset, mirrored to the opposite screen side.
    center.addScaledVector(cameraRight, -mirroredListOffset);
    center.y += metrics.combinedHeight * cfg.yOffsetPercent / 100;
    event.plane.position.copy(center);
    event.plane.quaternion.copy(camera.quaternion);
    event.material.opacity = 1;
  }

  // Slide a prompt row sideways (camera-right axis) so it never hangs off the
  // left/right edge of the viewport when its anchor sits near the frame edge.
  function keepPromptRowOnScreen(plane, camera, right, back, halfFovTan) {
    const dx = plane.position.x - camera.position.x, dy = plane.position.y - camera.position.y, dz = plane.position.z - camera.position.z;
    const depth = -(dx * back.x + dy * back.y + dz * back.z);
    if (!(depth > 0.05)) return;
    const halfViewWidth = depth * halfFovTan * (Number(camera.aspect) || 1) * 0.94;
    const halfRow = ((Number(plane.geometry?.parameters?.width) || 1) / 2) * plane.scale.x;
    const lo = -halfViewWidth + halfRow, hi = halfViewWidth - halfRow;
    if (lo > hi) return; // Wider than the view: leave it centred on its anchor.
    const x = dx * right.x + dy * right.y + dz * right.z;
    const clamped = Math.max(lo, Math.min(hi, x));
    if (clamped !== x) plane.position.addScaledVector(right, clamped - x);
  }
  const INTERACTION_MAX_SCREEN_FRACTION = 0.035; // A prompt row never exceeds 3.5% of the viewport height.
  const _updateScratch = { right: null, forward: null, up: null };
  function update(now) {
    const camera = state.deps?.camera;
    if (!camera || (!state.active.length && !state.conditionCallout && !state.aimLabel && !state.infoLists.size)) return;
    camera.updateMatrixWorld?.(); // Apply this frame's camera turn before reading its screen-right axis.
    if (!_updateScratch.right) { _updateScratch.right = new state.deps.THREE.Vector3(); _updateScratch.forward = new state.deps.THREE.Vector3(); }
    const cameraRight = _updateScratch.right.setFromMatrixColumn(camera.matrixWorld, 0).normalize(); // Reused per frame (was a new Vector3 every frame).
    const cameraBack = _updateScratch.forward.setFromMatrixColumn(camera.matrixWorld, 2).normalize(); // Camera looks down -Z, so view depth is minus the dot with this axis.
    const halfFovTan = Math.tan(((Number(camera.fov) || 42) * Math.PI / 180) / 2);
    const finishedRewards = []; // Completed rewards are forwarded in their original event order after the reverse removal pass.
    let rowLayouts = null; // Allocate only if a live row needs layout; damage numbers and emojis do not.
    // Anchor transforms are identical for a root/mode within this update. Keep the cached base
    // separate from the animated offset, and never carry it into the next frame.
    const shareAnchors = state.active.length > 1; // Single popups need no cache.
    let floatAnchors = null, rowAnchors = null; // Lazily allocate one map per text mode, never one map per actor.
    let scatterUp = null; // Camera up is computed once, only on frames with a scattered popup.
    for (let index = state.active.length - 1; index >= 0; index--) {
      const event = state.active[index];
      if (event.mode === 'iconEffect') {
        if (!updateIconEffect(event, camera, cameraRight, now)) {
          state.active.splice(index, 1);
          dispose(event);
        }
        // getSide/sample/onDispose are callbacks; any of them may change an actor's pose.
        floatAnchors?.clear(); rowAnchors?.clear();
        continue;
      }
      const progress = event.interactionPrompt ? 0 : Math.max(0, Math.min(1, (now - event.startedAt) / event.lifetimeMs));
      let center;
      if (progress < 1 && shareAnchors && (event.mode === 'floatPlus' || event.mode === 'centeredFiveRow')) {
        const anchors = event.mode === 'floatPlus' ? (floatAnchors ||= new Map()) : (rowAnchors ||= new Map()); // Mode-specific, current-frame cache.
        if (!anchors.has(event.root)) anchors.set(event.root, popupAnchorWorld(event.root, event.mode));
        const base = anchors.get(event.root);
        if (base) {
          const scratch = _updateScratch.popupCenter ||= new state.deps.THREE.Vector3(); // Mutable per-event offset, not the cached anchor.
          scratch.copy(base);
          center = scratch;
        }
      } else if (progress < 1) center = popupAnchorWorld(event.root, event.mode);
      if (!center || progress >= 1) {
        finishedRewards.push(event); // Also covers a player root lost during a scene change.
        rowLayouts?.delete(event.root); // Remaining rows retain the original same-frame compaction behavior.
        dispose(event);
        state.active.splice(index, 1);
        floatAnchors?.clear(); rowAnchors?.clear(); // Scene removal listeners can move any actor.
        continue;
      }
      // Interaction prompts are world-anchored, so a camera pushed against a
      // wall used to blow the list up to fill the screen. Cap each row's
      // on-screen height (and the list spacing with it) without changing how
      // it looks at ordinary distances.
      let screenClamp = 1;
      if (event.interactionPrompt) {
        const depth = Math.max(0.05, -((center.x - camera.position.x) * cameraBack.x + (center.y - camera.position.y) * cameraBack.y + (center.z - camera.position.z) * cameraBack.z));
        const baseHeight = state.settings[event.mode].worldHeight * (event.mode === 'centeredFiveRow' ? CENTERED_LIST_SCALE : 1);
        const maxHeight = INTERACTION_MAX_SCREEN_FRACTION * 2 * depth * halfFovTan;
        if (baseHeight > maxHeight) screenClamp = maxHeight / baseHeight;
      }
      if (event.mode === 'floatPlus') {
        const drift = event.scatter ? 0.22 * (1 - Math.pow(1 - progress, 2)) : 0; // Each number drifts away along its own chosen scatter direction.
        center.addScaledVector(cameraRight, event.offsetX * (1 + drift) + Math.sin(progress * Math.PI) * event.height * 0.12);
        const verticalOffset = event.offsetY * (1 + drift) + 0.075 * (1 - Math.pow(1 - progress, 2));
        if (event.scatter) {
          if (!scatterUp) {
            if (!_updateScratch.up) _updateScratch.up = new state.deps.THREE.Vector3();
            scatterUp = _updateScratch.up.setFromMatrixColumn(camera.matrixWorld, 1).normalize();
          }
          center.addScaledVector(scatterUp, verticalOffset); // True screen-space spacing survives a steep camera angle.
        } else center.y += verticalOffset;
      } else {
        if (!rowLayouts) rowLayouts = new Map();
        let layouts = rowLayouts.get(event.root);
        if (!layouts) { layouts = {}; rowLayouts.set(event.root, layouts); }
        const key = event.interactionPrompt ? 'interaction' : 'reward';
        let list = layouts[key];
        if (!list) {
          list = layouts[key] = event.interactionPrompt ? interactionListFor(event.root) : listFor(event.root);
          rowLayoutBuilds++;
          for (let slot = 0; slot < list.length; slot++) list[slot].listSlot = slot;
        }
        const centerSlot = event.interactionPrompt
          ? (Math.max(1, list.length) - 1) * 0.5
          : (state.settings.centeredFiveRow.maxRows - 1) * 0.5;
        center.y += (centerSlot - event.listSlot) * (event.rowHeight ?? event.height) * state.settings.centeredFiveRow.rowSpacing * screenClamp;
        if (state.settings.centeredFiveRow.textAlign === 'left') center.addScaledVector(cameraRight, (event.rowWidth ?? event.width) * 0.5 * screenClamp);
      }
      event.plane.position.copy(center);
      event.plane.quaternion.copy(camera.quaternion);
      event.material.opacity = event.interactionPrompt ? 1 : progress < 0.72 ? 1 : (1 - progress) / 0.28;
      const pop = event.emphasis ? 1.4 - 0.4 * Math.min(1, progress / 0.24) : event.kind === 'damage' ? 1.1 - 0.1 * Math.min(1, progress / 0.24) : 1;
      const listScale = event.mode === 'centeredFiveRow' ? CENTERED_LIST_SCALE : 1;
      event.plane.scale.setScalar(state.settings[event.mode].worldHeight * listScale * (event.sizeMultiplier || 1) * pop * screenClamp);
      if (event.interactionPrompt) keepPromptRowOnScreen(event.plane, camera, cameraRight, cameraBack, halfFovTan);
    }
    finishedRewards.sort((a, b) => a.sequence - b.sequence).forEach(forwardToReadout);
    updateConditionCallout(camera, cameraRight);
    updateAimLabel(camera);
    updateInfoLists(camera, cameraRight);
  }

  function init(deps) {
    state.deps = deps;
    loadSettings();
    ensureTankanFont();
    return api;
  }

  function clear() {
    cancelInteractionPromptClear();
    if (socialGainTimer !== null) clearTimeout(socialGainTimer);
    socialGainTimer = null;
    socialGains.clear();
    state.active.splice(0).forEach(dispose);
    state.pending.length = 0;
    state.levelUpQueue.length = 0;
    if (state.levelUpTimer != null) clearTimeout(state.levelUpTimer);
    state.levelUpTimer = null;
    state.levelUpActive = null;
    state.interactionSignature = '';
    clearConditionCallout();
    clearAimLabel();
    clearInfoLists();
  }

  function applySettings(settings) {
    state.settings = normalizeSettings(settings);
    clear();
    return clone(state.settings);
  }

  // The inactive zone cache calls this for a zone whose scene it is discarding. Popups and the aim label are normally
  // gone within seconds, but one still anchored in that scene would keep the whole scene reachable until it expired.
  function releaseScene(scene) {
    if (!scene) return 0;
    let released = 0;
    const finishedRewards = []; // Zone disposal must not silently discard reward rows already displayed in that scene.
    for (let index = state.active.length - 1; index >= 0; index--) {
      if (state.active[index].scene !== scene) continue;
      finishedRewards.push(state.active[index]);
      dispose(state.active[index]);
      state.active.splice(index, 1);
      released++;
    }
    if (typeof forwardToReadout === 'function') finishedRewards.sort((a, b) => a.sequence - b.sequence).forEach(forwardToReadout);
    const before = state.pending.length + state.levelUpQueue.length;
    state.pending = state.pending.filter(item => item.scene !== scene);
    state.levelUpQueue = state.levelUpQueue.filter(item => item.scene !== scene);
    released += before - state.pending.length - state.levelUpQueue.length;
    if (state.aimLabel?.scene === scene) { dispose(state.aimLabel); state.aimLabel = null; released++; }
    return released;
  }

  const api = {
    releaseScene,
    init, update, showChange, isLocalCombatSource, showCombatEffect, showImpactCallout, showMissCallout, showEvadeCallout, showHeadshotCallout, showFamilyUsefulness, queueReward, withBonusReward, queueSocialGain, queueLevelUp,
    showIconEffect, countIconEffects, iconResourceSnapshot,
    setInteractionPrompts, syncInteractionPrompts, clearInteractionPrompts,
    setConditionCallout, clearConditionCallout,
    setAimLabel, clearAimLabel,
    syncInfoLists, clearInfoLists,
    avatarCentroidWorld, loadSettings, applySettings, clear,
    defaults: clone(DEFAULTS), storageKey: STORAGE_KEY,
    debugSnapshot: () => ({
      latestChange: 'Earned chest rewards have a baked gold text halo with the original row spacing; bonus metadata survives the reward readout handoff.',
      currencyFontState: tankanFontState, // Reports unsupported or failed font loads instead of silently hiding fallback use.
      activeBonusRewards: state.active.filter(event => event.bonusReward).map(event => event.text), // Inspect actual glowing world rows from mobile diagnostics.
      combatFloatTextScale: COMBAT_FLOAT_TEXT_SCALE,
      combatFloatRadiusScale: COMBAT_FLOAT_RADIUS_SCALE,
      lastCombatEffect: lastCombatEffect ? { ...lastCombatEffect } : null,
      outcomeCallouts: { ...outcomeCallouts, last: lastOutcomeCallout },
      lastSocialGains: lastSocialGains.map(gain => ({ ...gain, recipients: [...gain.recipients] })),
      pendingSocialGainKinds: [...socialGains.keys()],
      interactionSignature: state.interactionSignature,
      interactionClearPending: state.interactionClearTimer != null,
      interactionClearGraceMs: INTERACTION_CLEAR_GRACE_MS,
      interactionRows: state.active.filter(event => event.interactionPrompt).map(event => ({
        action: event.action, inputActionId: event.inputActionId, inputHint: event.inputHint,
        inputColor: event.inputColor, label: event.label,
      })),
      interactionVerbColor: INTERACTION_VERB_COLOR,
      levelUpQueueLength: state.levelUpQueue.length,
      levelUpActive: state.levelUpActive ? { ...state.levelUpActive } : null,
      infoLists: [...state.infoLists.keys()],
      rewardReadout: window.RewardReadout?.debugSnapshot?.() || null, // Mobile debug surfaces can inspect the five visible and remaining queued gains.
      rowLayoutBuilds, // Actual sorted row groups, not the number of rows drawn.
      iconResources: iconResourceSnapshot(), // Mobile debug: allocation/reuse counters and cache bounds.
      popupMaterials: { ...popupMaterialStats, pooled: popupMaterialPool.length }, // Reuse keeps the shared shader program alive between popups.
    }),
  };
  window.WorldPopupText = api;
})();
