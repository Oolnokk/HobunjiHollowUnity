// Generic runtime renderer for Furniture + Avatar Author decals stored in authored furniture JSON.
(() => {
  'use strict';

  const THREE = window.THREE; // Used to build the runtime decal plane and its surface-local transform.
  const authored = window.AuthoredFurniture; // Wrapped so every authored furniture build can receive its editable decals.
  if (window.FurnitureDecalRuntime?.installed) return; // Loaded by several feature bootstraps; a second install would stack every decal twice.
  if (!THREE || !authored?.buildGroup) {
    window.FurnitureDecalRuntime = { installed: false, reason: 'missing THREE/AuthoredFurniture' };
    return;
  }

  const DEG = Math.PI / 180;
  const TANKAN_SOURCE_TYPE = 'tankanText';
  const TANKAN_SETTINGS_VERSION = 3;
  const TANKAN_NORMALIZED_VERSION = 2;
  const TANKAN_BASELINE_TEXT = 'Hobunji Hollow';
  const TANKAN_PADDING_X_EM = 0.8;
  const TANKAN_PADDING_Y_EM = 0.28;
  const TANKAN_GLYPH_Y_NORMALIZATION = 0.7; // Runtime mirror: authored Y=1.00 uses the visually approved prior Y=0.70 appearance.
  const TANKAN_BASELINE = Object.freeze({
    columnSpacingEm: -0.35,
    glyphAdvanceEm: 0.6,
    glyphScaleX: 1.2,
    glyphScaleY: 1.2,
    color: '#000000',
    offsetU: 0,
    offsetV: -0.055,
    width: 0.96,
    height: 0.96,
    rotationDeg: 0,
    normalOffset: 0.003,
    opacity: 0.5,
  });
  const SCRIPT_SRC = typeof document !== 'undefined' ? (document.currentScript?.src || '') : ''; // Resolves the shared Tankan helper from nested previews.
  const textureCache = new Map(); // Resolved decal source key -> shared THREE.Texture used by all furniture instances.
  let tankanLayoutPromise = null; // Shared async helper load so text decals can appear when this runtime is loaded directly.
  let cachedTankanBaselineLayout = null; // Anchors runtime container pixel density to the same normalized Hobunji Hollow reference as the editor.

  const finiteOr = (value, fallback) => Number.isFinite(Number(value)) ? Number(value) : fallback;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

  function isTankanTextDecal(record) {
    return record?.sourceType === TANKAN_SOURCE_TYPE || (!!record?.tankanText && !record?.imageSource);
  }

  function isTankanRing(record) { return isTankanTextDecal(record) && record.tankanLayoutMode === 'ring'; }

  function tankanRingOptions(record) {
    return {
      canvasSizePx: 512,
      radiusScale: clamp(finiteOr(record?.tankanRingRadius, 0.72), 0.08, 0.9), // Mirrored outer radius from the Furniture Author.
      textScale: clamp(finiteOr(record?.tankanRingTextScale, 0.19), 0.025, 0.42), // Independent glyph size control.
      rotationDeg: finiteOr(record?.tankanRingRotationDeg, 0),
      innerRings: Array.isArray(record?.tankanRingLines) ? record.tankanRingLines.slice(0,7) : [], // Each inner line owns its differential and stagger.
      color: String(record?.tankanColor || TANKAN_BASELINE.color),
    };
  }

  function isNormalizedTankan(record) {
    return isTankanTextDecal(record) && Number(record?.tankanSettingsVersion) >= TANKAN_NORMALIZED_VERSION;
  }

  function normalizedGlyphSize(record, axis) {
    const uniform = Math.max(0.001, finiteOr(record?.tankanGlyphSize, 1)); // Version-2 normalized records used one shared glyph-size value.
    const value = axis === 'x' ? record?.tankanGlyphSizeX : record?.tankanGlyphSizeY;
    return Math.max(0.001, finiteOr(value, uniform));
  }

  function resolvedImageSource(record) {
    const path = resolvedImageSourceRaw(record);
    return window.RuinEmblem?.resolve?.(path) || path; // Ruins swap the generic round emblem for the lich tradition's motif.
  }
  function resolvedImageSourceRaw(record) {
    const raw = String(record?.runtimeImageSource || record?.imageSource || record?.imageName || '').trim();
    if (!raw || /^(?:data|blob):/i.test(raw)) return raw;
    const docsAsset = raw.lastIndexOf('docs/assets/');
    if (docsAsset >= 0) return raw.slice(docsAsset + 5);
    const cleaned = raw.replace(/^(?:\.\.\/)+/, '').replace(/^docs\//, '');
    if (cleaned.startsWith('textures/')) return `assets/${cleaned}`;
    return cleaned;
  }

  function configureTexture(texture) {
    texture.format = THREE.RGBAFormat;
    texture.premultiplyAlpha = false;
    if ('colorSpace' in texture && THREE.SRGBColorSpace) texture.colorSpace = THREE.SRGBColorSpace;
    else if (THREE.sRGBEncoding != null) texture.encoding = THREE.sRGBEncoding;
    texture.needsUpdate = true;
    return texture;
  }

  function ensureTankanLayout() {
    if (window.TankanScriptLayout?.installed) return Promise.resolve(window.TankanScriptLayout);
    if (tankanLayoutPromise) return tankanLayoutPromise;
    if (typeof document === 'undefined') return Promise.resolve(null);
    tankanLayoutPromise = new Promise(resolve => {
      const finish = () => resolve(window.TankanScriptLayout?.installed ? window.TankanScriptLayout : null);
      const existing = document.querySelector?.('script[data-hobunji-tankan-layout]');
      if (existing) {
        existing.addEventListener?.('load', finish, { once: true });
        existing.addEventListener?.('error', () => resolve(null), { once: true });
        if (window.TankanScriptLayout?.installed) finish();
        return;
      }
      const script = document.createElement('script');
      try { script.src = SCRIPT_SRC ? new URL('tankan-script-layout.js?v=20261110ring1', SCRIPT_SRC).href : 'js/tankan-script-layout.js?v=20261110ring1'; }
      catch (_) { script.src = 'js/tankan-script-layout.js?v=20261110ring1'; }
      script.async = false;
      script.dataset.hobunjiTankanLayout = '1';
      script.onload = finish;
      script.onerror = () => resolve(null);
      (document.head || document.documentElement).appendChild(script);
    });
    return tankanLayoutPromise;
  }

  function tankanTextureOptions(record) {
    if (!isNormalizedTankan(record)) {
      return {
        columnSpacingEm: finiteOr(record?.tankanColumnSpacingEm, -0.55),
        glyphAdvanceEm: finiteOr(record?.tankanGlyphAdvanceEm, 0.56),
        glyphScaleX: 1,
        glyphScaleY: 1,
        color: String(record?.tankanColor || TANKAN_BASELINE.color),
      };
    }
    return {
      columnSpacingEm: clamp(TANKAN_BASELINE.columnSpacingEm + finiteOr(record.tankanColumnSpacing, 0), -0.95, 4),
      glyphAdvanceEm: clamp(TANKAN_BASELINE.glyphAdvanceEm * finiteOr(record.tankanGlyphAdvance, 1), 0.1, 4),
      glyphScaleX: clamp(TANKAN_BASELINE.glyphScaleX * normalizedGlyphSize(record, 'x'), 0.25, 2.5),
      glyphScaleY: clamp(TANKAN_BASELINE.glyphScaleY * TANKAN_GLYPH_Y_NORMALIZATION * normalizedGlyphSize(record, 'y'), 0.25, 2.5),
      fitReferenceGlyphScaleX: TANKAN_BASELINE.glyphScaleX,
      fitReferenceGlyphScaleY: TANKAN_BASELINE.glyphScaleY,
      paddingXEm: TANKAN_PADDING_X_EM,
      paddingYEm: TANKAN_PADDING_Y_EM,
      color: String(record.tankanColor || TANKAN_BASELINE.color),
    };
  }

  function measureTankanLayout(text, options = {}) {
    if (window.TankanScriptLayout?.measure) return window.TankanScriptLayout.measure(text, options);
    const columnSpacingEm = clamp(finiteOr(options.columnSpacingEm, TANKAN_BASELINE.columnSpacingEm), -0.95, 4);
    const glyphAdvanceEm = clamp(finiteOr(options.glyphAdvanceEm, TANKAN_BASELINE.glyphAdvanceEm), 0.1, 4);
    const fontSizePx = Math.max(16, finiteOr(options.fontSizePx, 128));
    const paddingEm = Math.max(0, finiteOr(options.paddingEm, 0.28));
    const paddingXEm = Math.max(0, finiteOr(options.paddingXEm, paddingEm));
    const paddingYEm = Math.max(0, finiteOr(options.paddingYEm, paddingEm));
    const words = String(text || '').trim().split(/\s+/).filter(Boolean);
    const columnCount = Math.max(1, words.length);
    const longestWord = Math.max(1, ...words.map(word => Array.from(word).length));
    const glyphAdvancePx = fontSizePx * glyphAdvanceEm;
    const columnAdvancePx = fontSizePx * Math.max(0.05, 1 + columnSpacingEm);
    const paddingXPx = fontSizePx * paddingXEm;
    const paddingYPx = fontSizePx * paddingYEm;
    const contentWidth = fontSizePx + (columnCount - 1) * columnAdvancePx;
    const contentHeight = longestWord * glyphAdvancePx;
    return {
      columnCount,
      longestWord,
      widthPx: Math.max(1, Math.ceil(contentWidth + paddingXPx * 2 - 1e-9)),
      heightPx: Math.max(1, Math.ceil(contentHeight + paddingYPx * 2 - 1e-9)),
    };
  }

  function baselineTankanLayout() {
    if (cachedTankanBaselineLayout) return cachedTankanBaselineLayout;
    cachedTankanBaselineLayout = measureTankanLayout(TANKAN_BASELINE_TEXT, {
      columnSpacingEm: TANKAN_BASELINE.columnSpacingEm,
      glyphAdvanceEm: TANKAN_BASELINE.glyphAdvanceEm,
      glyphScaleX: TANKAN_BASELINE.glyphScaleX,
      glyphScaleY: TANKAN_BASELINE.glyphScaleY,
      paddingXEm: TANKAN_PADDING_X_EM,
      paddingYEm: TANKAN_PADDING_Y_EM,
      color: TANKAN_BASELINE.color,
    });
    return cachedTankanBaselineLayout;
  }

  function tankanNaturalWidthFactor(record, layout) {
    const baseLayout = baselineTankanLayout();
    const liveLayout = layout || measureTankanLayout(record?.tankanText, tankanTextureOptions(record));
    return Math.max(0.001, liveLayout.widthPx / baseLayout.widthPx);
  }

  function tankanNaturalHeightFactor(record, layout) {
    const baseLayout = baselineTankanLayout();
    const liveLayout = layout || measureTankanLayout(record?.tankanText, tankanTextureOptions(record));
    return Math.max(0.001, liveLayout.heightPx / baseLayout.heightPx);
  }

  function tankanContainerPixels(record) {
    const baseLayout = baselineTankanLayout();
    return {
      widthPx: Math.max(1, Math.round(baseLayout.widthPx * Math.max(0.001, finiteOr(record?.width, 1)))),
      heightPx: Math.max(1, Math.round(baseLayout.heightPx * Math.max(0.001, finiteOr(record?.height, 1)))),
    };
  }

  function tankanContainerState(record) {
    if (isTankanRing(record)) {
      const layout = window.TankanScriptLayout?.measureRings?.(record.tankanText, tankanRingOptions(record)) || {ringCount:0};
      return {layout,visualWidthPx:512,visualHeightPx:512,containerWidthPx:512,containerHeightPx:512,fitScale:1};
    }
    const options = tankanTextureOptions(record);
    const layout = measureTankanLayout(record?.tankanText, options);
    const container = tankanContainerPixels(record);
    const fontSizePx = Math.max(16, finiteOr(options.fontSizePx, 128));
    const visualWidthPx = layout.widthPx + Math.max(0, options.glyphScaleX - options.fitReferenceGlyphScaleX) * fontSizePx;
    const visualHeightPx = layout.heightPx + Math.max(0, options.glyphScaleY - options.fitReferenceGlyphScaleY) * fontSizePx;
    const fitScale = Math.min(1, container.widthPx / visualWidthPx, container.heightPx / visualHeightPx);
    return {
      layout,
      visualWidthPx,
      visualHeightPx,
      containerWidthPx: container.widthPx,
      containerHeightPx: container.heightPx,
      fitScale,
      renderedWidthPx: visualWidthPx * fitScale,
      renderedHeightPx: visualHeightPx * fitScale,
    };
  }

  function tankanRenderOptions(record) {
    const options = tankanTextureOptions(record);
    if (!isNormalizedTankan(record)) return options;
    const container = tankanContainerPixels(record);
    return {
      ...options,
      containerWidthPx: container.widthPx,
      containerHeightPx: container.heightPx,
    };
  }

  function tankanTextureKey(record) {
    if (isTankanRing(record)) return 'tankan-ring:' + record.tankanText + ':' + JSON.stringify(tankanRingOptions(record));
    const options = tankanRenderOptions(record);
    return `tankan:${record?.tankanText || ''}\u0000${options.columnSpacingEm}\u0000${options.glyphAdvanceEm}\u0000${options.glyphScaleX}\u0000${options.glyphScaleY}\u0000${options.paddingXEm ?? ''}\u0000${options.paddingYEm ?? ''}\u0000${options.containerWidthPx ?? ''}\u0000${options.containerHeightPx ?? ''}\u0000${options.color}`;
  }

  function tankanTextureFor(record) {
    const key = tankanTextureKey(record);
    if (textureCache.has(key)) return textureCache.get(key);
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const texture = configureTexture(new THREE.CanvasTexture(canvas));
    textureCache.set(key, texture);
    ensureTankanLayout().then(layout => {
      if (!layout?.renderToCanvas) throw new Error('TankanScriptLayout unavailable');
      return Promise.resolve(layout.ensureFontLoaded?.()).then(() => layout);
    }).then(layout => {
      const rendered = isTankanRing(record)
        ? layout.renderRingsToCanvas(canvas, record.tankanText, tankanRingOptions(record))
        : layout.renderToCanvas(canvas, record.tankanText, tankanRenderOptions(record));
      window.HobunjiSpritePngSurface?.carveCanvas?.(canvas); // Same dark inner rim as furniture engravings, retaining the sign's authored opacity.
      texture.userData = { ...(texture.userData || {}), tankanLayout: rendered || null };
      texture.needsUpdate = true;
    }).catch(error => {
      console.warn(`[furniture decal] failed to render Tankan text ${JSON.stringify(record?.tankanText || '')}`, error);
    });
    return texture;
  }

  function imageTextureFor(record) {
    const source = resolvedImageSource(record);
    if (!source) return null;
    const key = `image:${source}`;
    if (textureCache.has(key)) return textureCache.get(key);
    const texture = new THREE.TextureLoader().load(source, loaded => {
      configureTexture(loaded);
    }, undefined, error => {
      console.warn(`[furniture decal] failed to load ${source}`, error);
    });
    configureTexture(texture);
    textureCache.set(key, texture);
    return texture;
  }

  function textureFor(record) {
    return isTankanTextDecal(record) ? tankanTextureFor(record) : imageTextureFor(record);
  }

  function hasVisualSource(record) {
    return isTankanTextDecal(record)
      ? !!String(record?.tankanText || '').trim() || (isTankanRing(record) && (record.tankanRingLines || []).some(line => String(line.text || '').trim()))
      : !!resolvedImageSource(record);
  }

  function vector3(values) {
    return new THREE.Vector3(Number(values?.[0]) || 0, Number(values?.[1]) || 0, Number(values?.[2]) || 0);
  }

  function matchingSurface(data, record) {
    const surfaces = Array.isArray(data?.recognizedSurfaces) ? data.recognizedSurfaces : [];
    const direct = surfaces.find(surface => surface?.id === record?.surfaceId);
    if (direct) return direct;
    const priorFaces = new Set(Array.isArray(record?.surfaceFaces) ? record.surfaceFaces : []);
    let best = null;
    let bestScore = -Infinity;
    for (const surface of surfaces) {
      if (surface?.partId !== record?.surfacePartId) continue;
      let overlap = 0;
      for (const face of surface.faceIndices || []) if (priorFaces.has(face)) overlap++;
      const score = (surface.recognizedType === record?.surfaceType ? 1000 : 0) + overlap * 10;
      if (score > bestScore) { best = surface; bestScore = score; }
    }
    return best;
  }

  function resolvedTransform(record) {
    if (!isNormalizedTankan(record)) {
      return {
        offsetU: finiteOr(record?.offsetU, 0),
        offsetV: finiteOr(record?.offsetV, 0),
        width: Math.max(0.001, finiteOr(record?.width, 0.5)),
        height: Math.max(0.001, finiteOr(record?.height, 0.5)),
        rotationDeg: finiteOr(record?.rotationDeg, 0),
        normalOffset: Math.max(0.0002, finiteOr(record?.normalOffset, 0.003)),
        opacity: clamp(finiteOr(record?.opacity, 1), 0, 1),
      };
    }
    const container = tankanContainerState(record);
    return {
      offsetU: TANKAN_BASELINE.offsetU + finiteOr(record.offsetU, 0),
      offsetV: isTankanRing(record) ? finiteOr(record.offsetV, 0) : TANKAN_BASELINE.offsetV + finiteOr(record.offsetV, 0), // Circular text defaults to exact surface center; preserve legacy vertical text calibration.
      width: TANKAN_BASELINE.width * Math.max(0.001, finiteOr(record.width, 1)),
      height: TANKAN_BASELINE.height * Math.max(0.001, finiteOr(record.height, 1)),
      rotationDeg: TANKAN_BASELINE.rotationDeg + finiteOr(record.rotationDeg, 0),
      normalOffset: Math.max(0.0002, TANKAN_BASELINE.normalOffset + finiteOr(record.normalOffset, 0)),
      opacity: clamp(finiteOr(record.opacity, TANKAN_BASELINE.opacity), 0, 1),
      tankanLayout: container.layout,
      tankanFitScale: container.fitScale,
    };
  }

  // Optional state glow on any decal: { off:[hex…], on:[hex…], cycleSeconds,
  // pulse }. The decal image is tinted by the current colour, so white
  // artwork glows exactly that colour. Several colours per state cycle over
  // cycleSeconds; the OFF→ON blend follows the owning furniture's puzzle
  // progress (FurniturePuzzleRuntime) or an explicit setGlowState() from a
  // script (the Random Test Ruin's doors and glyph targets).
  const HEX = /^#[0-9a-f]{6}$/i;
  function normalizeGlow(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const list = value => (Array.isArray(value) ? value : String(value || '').split(','))
      .map(entry => String(entry).trim()).filter(entry => HEX.test(entry));
    const off = list(raw.off), on = list(raw.on);
    if (!off.length && !on.length) return null;
    return {
      off:off.length ? off : on.slice(0, 1),
      on:on.length ? on : off.slice(0, 1),
      cycleSeconds:Math.max(.05, finiteOr(raw.cycleSeconds, 1.2)),
      pulse:clamp(finiteOr(raw.pulse, 0), 0, 1), // 0 = steady; 1 = breathes down to black.
    };
  }
  const glowA = new THREE.Color(), glowB = new THREE.Color(), glowOn = new THREE.Color();
  function paletteAt(colors, phase, out) {
    if (colors.length === 1) return out.set(colors[0]);
    const scaled = phase * colors.length, index = Math.floor(scaled) % colors.length;
    glowA.set(colors[index]); glowB.set(colors[(index + 1) % colors.length]);
    return out.copy(glowA).lerp(glowB, scaled - Math.floor(scaled));
  }
  function glowColor(glow, progress, now, out = new THREE.Color()) {
    const phase = ((now / 1000) / glow.cycleSeconds) % 1;
    paletteAt(glow.off, phase, out);
    if (progress > 0) out.lerp(paletteAt(glow.on, phase, glowOn), clamp(progress, 0, 1));
    if (glow.pulse > 0) out.multiplyScalar(1 - glow.pulse * .5 * (1 + Math.sin(phase * Math.PI * 2)));
    return out;
  }
  function setGlowState(group, progress) {
    if (group?.userData) group.userData.decalGlowProgress = clamp(Number(progress) || 0, 0, 1);
  }
  function updateGlow(group, now = performance.now()) {
    const meshes = group?.userData?.glowDecalMeshes;
    if (!meshes?.length) return 0;
    const progress = Number(group.userData.decalGlowProgress) || 0;
    for (const mesh of meshes) {
      const own = Number(mesh.userData.glowProgress); // Optional per-decal state (e.g. one seal per brazier) overriding the furniture-wide state.
      glowColor(mesh.userData.decalGlow, Number.isFinite(own) ? own : progress, now, mesh.material.color);
    }
    return meshes.length;
  }

  // Opt-in image fitting. Separate UV islands tile within one mesh, including
  // a cropped final repeat, without mutating shared texture wrapping.
  function imagePlaneGeometry(width, height, record) {
    const aspect = Number(record?.imageAspect), fit = record?.imageFit;
    if (isTankanTextDecal(record) || !Number.isFinite(aspect) || aspect <= 0 || (fit !== 'contain' && fit !== 'tileY')) {
      return new THREE.PlaneGeometry(width, height);
    }
    const sheetHeight = Math.min(height, width / aspect), sheetWidth = sheetHeight * aspect;
    const count = Math.ceil(height / sheetHeight - 1e-9);
    if (fit === 'contain' || count <= 1 || count > 64) return new THREE.PlaneGeometry(sheetWidth, sheetHeight);
    const positions = [], normals = [], uvs = [], indices = []; // One draw with independent full/clipped UVs.
    for (let i = 0; i < count; i++) {
      const top = height / 2 - i * sheetHeight, bottom = Math.max(-height / 2, top - sheetHeight);
      const fraction = (top - bottom) / sheetHeight;
      const left = -sheetWidth / 2, right = sheetWidth / 2, v = i * 4;
      positions.push(left,bottom,0, right,bottom,0, left,top,0, right,top,0);
      normals.push(0,0,1, 0,0,1, 0,0,1, 0,0,1);
      uvs.push(0,1-fraction, 1,1-fraction, 0,1, 1,1);
      indices.push(v,v+1,v+2, v+2,v+1,v+3);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    return geometry;
  }

  function addDecal(group, data, record) {
    if (!record || record.visible === false || !hasVisualSource(record)) return null;
    const surface = matchingSurface(data, record);
    const partMesh = surface ? group?.userData?.meshById?.get?.(surface.partId) : null;
    if (!surface || !partMesh) return null;

    const bounds = surface.bounds || {};
    const spanU = Math.max(0.001, (Number(bounds.maxU) || 0) - (Number(bounds.minU) || 0));
    const spanV = Math.max(0.001, (Number(bounds.maxV) || 0) - (Number(bounds.minV) || 0));
    const basisU = vector3(surface.basisU).normalize();
    const basisV = vector3(surface.basisV).normalize();
    const normal = vector3(surface.localNormal).normalize();
    const centroid = vector3(surface.localCentroid);
    const centerU = ((Number(bounds.minU) || 0) + (Number(bounds.maxU) || 0)) / 2;
    const centerV = ((Number(bounds.minV) || 0) + (Number(bounds.maxV) || 0)) / 2;
    const center = basisU.clone().multiplyScalar(centerU)
      .addScaledVector(basisV, centerV)
      .addScaledVector(normal, centroid.dot(normal));
    const transform = resolvedTransform(record);

    const width = spanU * transform.width;
    const height = spanV * transform.height;
    const material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      map: textureFor(record),
      transparent: true,
      opacity: transform.opacity,
      alphaTest: 0.001,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const mesh = new THREE.Mesh(imagePlaneGeometry(width, height, record), material);
    mesh.name = record.name || 'Furniture Decal';
    mesh.userData = {
      furnitureDecal: true,
      decalId: record.id || null,
      decalSourceType: isTankanTextDecal(record) ? TANKAN_SOURCE_TYPE : 'image',
      surfaceId: surface.id || null,
      authoredPartId: surface.partId || null,
      tankanLayout: transform.tankanLayout || null,
      tankanFitScale: transform.tankanFitScale ?? null,
    };
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.raycast = () => {};
    const glyphInk = window.FurnitureDecalInk?.decorate?.(mesh, record.glyphInk); // Static recolored glyph takes precedence over state-driven puzzle glow.
    const glow = normalizeGlow(record.glow);
    if (glow && !glyphInk) {
      mesh.userData.decalGlow = glow;
      mesh.userData.decalGlowOverlay = true; // Pixel Probe and in-game reports can distinguish a live glow from an ordinary opaque decal.
      material.color.set(glow.off[0]);
      material.blending = THREE.AdditiveBlending;
      material.transparent = true;
      material.depthWrite = false;
      material.onBeforeCompile = shader => {
        shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
          #ifdef USE_MAP
            diffuseColor.a *= texture2D(map, vUv).a;
          #endif
        `); // PNG alpha forms the luminous glyph; dark image RGB cannot extinguish it.
      };
      window.HobunjiNodePorts?.mapAlphaOnly(material); // WebGPURenderer twin.
      mesh.renderOrder = 2; // Bright markings draw over the textured stone without changing its pixels or tint.
      (group.userData.glowDecalMeshes ||= []).push(mesh);
    }

    const halfU = spanU / 2;
    const halfV = spanV / 2;
    mesh.position.copy(center)
      .addScaledVector(basisU, transform.offsetU * halfU)
      .addScaledVector(basisV, transform.offsetV * halfV)
      .addScaledVector(normal, transform.normalOffset);
    const basis = new THREE.Matrix4().makeBasis(basisU, basisV, normal);
    mesh.quaternion.setFromRotationMatrix(basis);
    mesh.rotateZ(transform.rotationDeg * DEG);
    if (partMesh.userData?.billboardSurface) mesh.frustumCulled = false; // Camera-facing transparent decals must not disappear when the parent geometry is edge-on.
    partMesh.add(mesh);
    return mesh;
  }

  function addDecals(group, data) {
    const records = Array.isArray(data?.decals) ? data.decals : [];
    if (!records.length || !group?.userData?.meshById) return group;
    const meshes = [];
    for (const record of records) {
      const mesh = addDecal(group, data, record);
      if (mesh) meshes.push(mesh);
    }
    group.userData.authoredDecalMeshes = meshes;
    group.userData.authoredDecalCount = meshes.length;
    group.userData.authoredTankanDecalCount = meshes.filter(mesh => mesh.userData?.decalSourceType === TANKAN_SOURCE_TYPE).length;
    return group;
  }

  const originalBuildGroup = authored.buildGroup.__furnitureDecalRuntimeOriginal || authored.buildGroup.bind(authored);
  function buildGroup(data, baseColor) {
    return addDecals(originalBuildGroup(data, baseColor), data);
  }
  buildGroup.__furnitureDecalRuntimeWrapped = true;
  buildGroup.__furnitureDecalRuntimeOriginal = originalBuildGroup;
  authored.buildGroup = buildGroup;

  window.FurnitureDecalRuntime = {
    installed: true,
    normalizeGlow, glowColor, setGlowState, updateGlow,
    settingsVersion: TANKAN_SETTINGS_VERSION,
    addDecals,
    imagePlaneGeometry,
    resolvedImageSource,
    textureCache,
    ensureTankanLayout,
    isTankanTextDecal,
    tankanTextureOptions,
    tankanRenderOptions,
    resolvedTransform,
    tankanNaturalWidthFactor,
    tankanNaturalHeightFactor,
    tankanContainerState,
  };
})();