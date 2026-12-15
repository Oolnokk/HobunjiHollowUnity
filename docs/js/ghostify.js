(() => {
  'use strict';

  // Reusable spectral-character treatment. The material pass tints source
  // luminance with an authored ghost color while retaining the source alpha, then
  // the WeatherFX bridge adds one or more cheap lantern-style 2D glow sources.
  // Keeping the darkness punch-through on WeatherFX's existing overlay avoids
  // adding real per-character Three.js lights to a twenty-member formation.
  const THREE = window.THREE;
  const DEFAULT_COLOR = '#4fd9c6';
  const DEFAULT_OPACITY = 0.56;
  const DEFAULT_EMISSIVE_INTENSITY = 1.35;
  const GLOW_REFRESH_MS = 100;
  const originalMaterials = new WeakMap();
  const generatedMaterials = new WeakMap();
  const ghostRoots = new WeakMap();
  const glowProviders = new Map();
  const textureCacheBySource = new WeakMap();
  const textureUsers = new WeakMap(); // Counts cloned materials that currently share each generated spectral texture.
  const textureCacheEntries = new WeakMap(); // Lets retiring actors evict unused generated textures without touching shared source art.
  const cameraRight = THREE ? new THREE.Vector3() : null;
  const cameraPosition = THREE ? new THREE.Vector3() : null; // Reused camera position for ghost-glow depth checks.
  const cameraForward = THREE ? new THREE.Vector3() : null; // Reused camera direction for ghost-glow depth checks.
  const lightToSource = THREE ? new THREE.Vector3() : null; // Reused camera-to-light vector; avoids allocations per glow.

  let lightingDeps = null;
  let lastGlowDrawAt = 0;
  let providerSequence = 0;

  function clamp(value, lo, hi) {
    return Math.max(lo, Math.min(hi, value));
  }

  function normalizedColor(value) {
    try { return new THREE.Color(value || DEFAULT_COLOR); } catch (_) { return new THREE.Color(DEFAULT_COLOR); }
  }

  // Keep dark details visible without turning them into opaque black holes.
  function spectralShade(r, g, b) {
    return 0.18 + 0.82 * clamp(0.2126 * r + 0.7152 * g + 0.0722 * b, 0, 1);
  }

  function imageDimensions(image) {
    const width = Number(image?.naturalWidth || image?.videoWidth || image?.width || 0);
    const height = Number(image?.naturalHeight || image?.videoHeight || image?.height || 0);
    return width > 0 && height > 0 ? { width: Math.round(width), height: Math.round(height) } : null;
  }

  // Repaint only at initial conversion or an explicit source-art mutation.
  // Canvas bytes are sRGB; use the authored hex channels rather than treating
  // Three.Color's possibly linear components as canvas byte values.
  function paintSpectralCanvas(canvas, image, dims, color) {
    if (canvas.width !== dims.width) canvas.width = dims.width;
    if (canvas.height !== dims.height) canvas.height = dims.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return false;
    ctx.clearRect?.(0, 0, dims.width, dims.height);
    ctx.drawImage(image, 0, 0, dims.width, dims.height);
    const pixels = ctx.getImageData(0, 0, dims.width, dims.height);
    const rgb = parseInt(color.getHexString(), 16); // Exact authored tint in canvas color space.
    const r = (rgb >> 16) & 255, g = (rgb >> 8) & 255, b = rgb & 255;
    for (let i = 0; i < pixels.data.length; i += 4) {
      if (pixels.data[i + 3] <= 0) continue;
      const shade = spectralShade(pixels.data[i] / 255, pixels.data[i + 1] / 255, pixels.data[i + 2] / 255);
      pixels.data[i] = Math.round(r * shade);
      pixels.data[i + 1] = Math.round(g * shade);
      pixels.data[i + 2] = Math.round(b * shade);
    }
    ctx.putImageData(pixels, 0, 0);
    return true;
  }

  function refreshSourceTexture(sourceTexture) {
    const image = sourceTexture?.image;
    const byColor = image && textureCacheBySource.get(image);
    if (!byColor?.size) return false; // Ordinary NPC expression updates are a single weak-map lookup.
    const dims = imageDimensions(image);
    if (!dims) return false;
    let refreshed = false;
    for (const [key, texture] of byColor) {
      try {
        if (!paintSpectralCanvas(texture.image, image, dims, normalizedColor('#' + key))) continue;
        texture.needsUpdate = true;
        refreshed = true;
      } catch (error) { window.__farmLog?.(`[ghostify] source refresh: ${error.message}`, 'warn', 'visual'); }
    }
    return refreshed;
  }

  function recoloredTexture(sourceTexture, colorValue) {
    const image = sourceTexture?.image;
    const dims = imageDimensions(image);
    if (!image || !dims || !THREE || typeof document === 'undefined') return null;
    let byColor = textureCacheBySource.get(image);
    if (!byColor) {
      byColor = new Map();
      textureCacheBySource.set(image, byColor);
    }
    const color = normalizedColor(colorValue);
    const cacheKey = color.getHexString();
    if (byColor.has(cacheKey)) return byColor.get(cacheKey);
    try {
      const canvas = document.createElement('canvas');
      if (!paintSpectralCanvas(canvas, image, dims, color)) return null;
      const texture = new THREE.CanvasTexture(canvas);
      texture.flipY = sourceTexture.flipY;
      texture.wrapS = sourceTexture.wrapS;
      texture.wrapT = sourceTexture.wrapT;
      texture.magFilter = sourceTexture.magFilter;
      texture.minFilter = sourceTexture.minFilter;
      texture.generateMipmaps = sourceTexture.generateMipmaps;
      if ('encoding' in sourceTexture) texture.encoding = sourceTexture.encoding;
      if ('colorSpace' in sourceTexture) texture.colorSpace = sourceTexture.colorSpace;
      texture.needsUpdate = true;
      texture.userData = { ...(sourceTexture.userData || {}), hobunjiGhostifyOwned: true };
      byColor.set(cacheKey, texture);
      textureCacheEntries.set(texture, { byColor, cacheKey });
      return texture;
    } catch (error) {
      window.__farmLog?.(`[ghostify] texture fill fallback: ${error.message}`, 'warn', 'visual');
      return null;
    }
  }

  function cloneGhostMaterial(source, options) {
    if (!source?.clone) return source;
    const material = source.clone();
    material.onBeforeCompile = source.onBeforeCompile; // Preserve garment overlay masks and depth-bias uniforms when the army turns spectral.
    material.customProgramCacheKey = source.customProgramCacheKey;
    window.HobunjiNodePorts?.copy(source, material); // WebGPURenderer: carry the TSL twins of those patches too.
    const color = normalizedColor(options.color);
    const ghostTexture = source.map ? recoloredTexture(source.map, options.color) : null;
    const sourceColor = source.color; // Procedural hands, feet, metal and garment tints can carry detail outside the image.
    const shade = sourceColor && Number.isFinite(sourceColor.r) && Number.isFinite(sourceColor.g) && Number.isFinite(sourceColor.b)
      ? spectralShade(sourceColor.r, sourceColor.g, sourceColor.b) : 1;
    if (ghostTexture) {
      material.map = ghostTexture;
      textureUsers.set(ghostTexture, (textureUsers.get(ghostTexture) || 0) + 1);
      material.color?.setRGB?.(shade, shade, shade);
    } else {
      material.color?.setRGB?.(color.r * shade, color.g * shade, color.b * shade);
    }
    material.transparent = true;
    const sourceOpacity = Number.isFinite(source.opacity) ? clamp(source.opacity, 0, 1) : 1; // Existing transparent overlay weights still apply.
    material.opacity = sourceOpacity * clamp(Number(options.opacity), 0.05, 1);
    material.depthWrite = false;
    if ('alphaTest' in material) material.alphaTest = (Number(source.alphaTest) || 0) * clamp(Number(options.opacity), 0.05, 1); // Preserve the authored cutout threshold after applying spectral opacity.
    if (material.emissive?.copy) {
      // A uniform emission would fill the very shadows preserved by the color map.
      // Reuse the same map for emission; it is owned/ref-counted once per material.
      if ('emissiveMap' in material) material.emissiveMap = ghostTexture || source.map || null;
      if (ghostTexture && 'emissiveMap' in material) {
        material.emissive.setRGB(shade, shade, shade);
      } else {
        material.emissive.setRGB(color.r * shade, color.g * shade, color.b * shade);
      }
      if ('emissiveIntensity' in material) material.emissiveIntensity = Math.max(0, Number(options.emissiveIntensity));
    }
    material.userData = { ...(material.userData || {}), hobunjiGhostified: true, hobunjiGhostifyOwned: true };
    material.needsUpdate = true;
    return material;
  }

  function apply(root, options = {}) {
    if (!root?.traverse || !THREE) return null;
    const previous = ghostRoots.get(root);
    if (previous) return previous;
    const resolved = {
      color: options.color || DEFAULT_COLOR,
      opacity: Number.isFinite(Number(options.opacity)) ? Number(options.opacity) : DEFAULT_OPACITY,
      emissiveIntensity: Number.isFinite(Number(options.emissiveIntensity)) ? Number(options.emissiveIntensity) : DEFAULT_EMISSIVE_INTENSITY,
    };

    root.traverse(object => {
      if (!object?.isMesh || !object.material) return;
      const sources = Array.isArray(object.material) ? object.material : [object.material];
      originalMaterials.set(object, object.material);
      const ghosts = sources.map(source => cloneGhostMaterial(source, resolved));
      generatedMaterials.set(object, ghosts);
      object.material = Array.isArray(object.material) ? ghosts : ghosts[0];
    });

    root.userData = { ...(root.userData || {}), hobunjiGhostified: true, hobunjiGhostColor: resolved.color, hobunjiGhostOpacity: resolved.opacity };
    const handle = {
      root,
      options: Object.freeze({ ...resolved }),
      restore: () => restore(root),
    };
    ghostRoots.set(root, handle);
    return handle;
  }

  function restore(root, options = {}) {
    if (!root?.traverse) return false;
    let restored = false;
    root.traverse(object => {
      const original = originalMaterials.get(object);
      if (!original) return;
      const ghosts = generatedMaterials.get(object) || [];
      for (const material of ghosts) {
        const texture = material?.map; // Generated maps may be shared between several independently ghostified roots.
        if (textureCacheEntries.has(texture)) {
          const remaining = Math.max(0, (textureUsers.get(texture) || 0) - 1); // Only the last user can release its GPU texture.
          textureUsers.set(texture, remaining);
          if (options.disposeTextures === true && remaining === 0) {
            const entry = textureCacheEntries.get(texture); // Remove the dead map so later rematerialization creates a fresh usable texture.
            entry.byColor.delete(entry.cacheKey);
            textureCacheEntries.delete(texture);
            textureUsers.delete(texture);
            texture.dispose?.();
          }
        }
        material?.dispose?.();
      }
      object.material = original;
      originalMaterials.delete(object);
      generatedMaterials.delete(object);
      restored = true;
    });
    if (root.userData) {
      delete root.userData.hobunjiGhostified;
      delete root.userData.hobunjiGhostColor;
      delete root.userData.hobunjiGhostOpacity;
    }
    ghostRoots.delete(root);
    return restored;
  }

  function normalizeGlowLights(value) {
    const raw = Array.isArray(value) ? value : (value ? [value] : []);
    return raw.filter(light => Number.isFinite(Number(light?.x)) && Number.isFinite(Number(light?.y)) && Number.isFinite(Number(light?.z)) && Number(light?.radiusTiles) > 0);
  }

  function registerGlowSource(provider) {
    if (typeof provider !== 'function') return () => {};
    const token = `ghostGlow:${++providerSequence}`;
    glowProviders.set(token, provider);
    installWeatherBridge();
    return () => glowProviders.delete(token);
  }

  function lightScreenRadius(light, radiusTiles) {
    if (!lightingDeps?.camera || !lightingDeps?.worldToOverlay || !cameraRight) return 0;
    cameraRight.setFromMatrixColumn(lightingDeps.camera.matrixWorld, 0);
    const center = lightingDeps.worldToOverlay(light.x, light.y, light.z);
    if (!Number.isFinite(center?.x) || !Number.isFinite(center?.y)) return 0;
    const edge = lightingDeps.worldToOverlay(
      light.x + cameraRight.x * radiusTiles,
      light.y + cameraRight.y * radiusTiles,
      light.z + cameraRight.z * radiusTiles,
    );
    return Math.hypot(edge.x - center.x, edge.y - center.y);
  }

  function lightMaskIntersectsViewport(center, screenRadius, light) {
    const worldRadius = Number(light.radiusTiles);
    if (!Number.isFinite(center?.x) || !Number.isFinite(center?.y) || !(screenRadius > 0) || !Number.isFinite(screenRadius)) return false;
    if (!(worldRadius > 0) || !Number.isFinite(worldRadius)) return false;
    const camera = lightingDeps.camera;
    camera.getWorldPosition(cameraPosition);
    camera.getWorldDirection(cameraForward);
    lightToSource.set(light.x, light.y, light.z).sub(cameraPosition);
    const depth = lightToSource.dot(cameraForward);
    const near = Number.isFinite(camera.near) ? camera.near : 0;
    const far = Number.isFinite(camera.far) ? camera.far : Infinity;
    if (depth <= 0 || depth + worldRadius < near || depth - worldRadius > far) return false;
    const rect = lightingDeps.getThreeRect?.();
    const width = Number(rect?.width || lightingDeps.lctx?.canvas?.clientWidth || lightingDeps.lctx?.canvas?.width);
    const height = Number(rect?.height || lightingDeps.lctx?.canvas?.clientHeight || lightingDeps.lctx?.canvas?.height);
    return width > 0 && height > 0
      && center.x + screenRadius >= 0 && center.x - screenRadius <= width
      && center.y + screenRadius >= 0 && center.y - screenRadius <= height;
  }

  function drawGlowOverlay() {
    const now = performance.now();
    if (!lightingDeps?.lctx || !lightingDeps?.worldToOverlay || now - lastGlowDrawAt < GLOW_REFRESH_MS) return;
    lastGlowDrawAt = now;
    const lights = [];
    for (const provider of glowProviders.values()) {
      try { lights.push(...normalizeGlowLights(provider())); } catch (_) {}
    }
    if (!lights.length) return;

    const ctx = lightingDeps.lctx;
    const projected = [];
    for (const light of lights) {
      const visibility = light.keepVisibleAtDistance === true ? 1
        : (window.CloudForestFog?.outdoorLightVisibilityAt?.(light.x, light.y, light.z, Number(light.radiusTiles)) ?? 1); // Ordinary ghost halos fade like other outdoor lights; explicitly authored directional beacons are exempt.
      if (visibility <= 0) continue;
      let mask; // Reuse the main compositor's stable near-camera projection in gameplay.
      if (window.CloudForestFog?.projectLightMask) {
        mask = window.CloudForestFog.projectLightMask(light.x, light.y, light.z, Number(light.radiusTiles), ctx);
      } else {
        const center = lightingDeps.worldToOverlay(light.x, light.y, light.z);
        const radius = lightScreenRadius(light, Number(light.radiusTiles));
        if (lightMaskIntersectsViewport(center, radius, light)) mask = { center, radius, coverage: 1 };
      }
      if (!mask) continue;
      projected.push({ light, center: mask.center, radius: mask.radius, visibility: visibility * mask.coverage }); // Retain one distance factor for the darkness and glow passes.
    }

    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    for (const { light, center, radius, visibility } of projected) {
      const intensity = clamp(Number(light.intensity ?? 0.75) * visibility, 0, 1);
      const gradient = ctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, radius);
      gradient.addColorStop(0, `rgba(0,0,0,${0.62 * intensity})`);
      gradient.addColorStop(0.35, `rgba(0,0,0,${0.36 * intensity})`);
      gradient.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(center.x, center.y, radius, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.globalCompositeOperation = 'screen';
    for (const { light, center, radius, visibility } of projected) {
      const color = normalizedColor(light.color || DEFAULT_COLOR);
      const r = Math.round(color.r * 255);
      const g = Math.round(color.g * 255);
      const b = Math.round(color.b * 255);
      const intensity = clamp(Number(light.intensity ?? 0.75) * visibility, 0, 1);
      const gradient = ctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, radius * 0.9);
      gradient.addColorStop(0, `rgba(${r},${g},${b},${0.16 * intensity})`);
      gradient.addColorStop(0.45, `rgba(${r},${g},${b},${0.07 * intensity})`);
      gradient.addColorStop(1, `rgba(${r},${g},${b},0)`);
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(center.x, center.y, radius * 0.9, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function installWeatherBridge(api = window.WeatherFX) {
    if (!api) return false;

    // Harlyao atmosphere must sit beneath Ghostify. Calling install here also
    // gives it a chance to repair itself after CloudForestFog replaces the
    // lighting renderer later in parser order.
    window.HarlyaoNightMarchAtmosphere?.install?.(api);

    if (!api.__hobunjiGhostifyInitWrapped && typeof api.init === 'function') {
      const originalInit = api.init.bind(api);
      api.init = function ghostifyWeatherInit(injectedDeps) {
        lightingDeps = injectedDeps;
        return originalInit(injectedDeps);
      };
      api.__hobunjiGhostifyInitWrapped = true;
    }
    if (!api.drawLightingOverlay?.__hobunjiGhostifyWrapped && typeof api.drawLightingOverlay === 'function') {
      const priorDraw = api.drawLightingOverlay;
      const originalDraw = priorDraw.bind(api);
      const wrappedDraw = function ghostifyLightingOverlay(...args) {
        const result = originalDraw(...args);
        drawGlowOverlay();
        return result;
      };
      Object.assign(wrappedDraw, priorDraw);
      wrappedDraw.__hobunjiGhostifyWrapped = true;
      wrappedDraw.__hobunjiGhostifyOriginal = originalDraw;
      api.drawLightingOverlay = wrappedDraw;
    }

    // The locator must be outermost so its all-distance cue is never painted
    // back over by Harlyao darkness or the ordinary ghost halo.
    window.HarlyaoNightMarchBeacon?.ensureWeatherBridge?.();
    return true;
  }

  function watchWeatherGlobal() {
    if (installWeatherBridge()) return;
    const descriptor = Object.getOwnPropertyDescriptor(window, 'WeatherFX');
    if (descriptor && !descriptor.configurable) return;
    let assigned = descriptor?.value;
    Object.defineProperty(window, 'WeatherFX', {
      configurable: true,
      enumerable: true,
      get: () => assigned,
      set(value) {
        assigned = value;
        Object.defineProperty(window, 'WeatherFX', { configurable: true, enumerable: true, writable: true, value });
        installWeatherBridge(value);
      },
    });
  }

  window.Ghostify = Object.freeze({
    apply,
    restore,
    registerGlowSource,
    refreshSourceTexture,
    installWeatherBridge,
    constants: Object.freeze({ DEFAULT_COLOR, DEFAULT_OPACITY, DEFAULT_EMISSIVE_INTENSITY }),
    debugSnapshot: () => ({
      glowProviders: glowProviders.size,
      lightingCaptured: !!lightingDeps,
      weatherWrapped: !!window.WeatherFX?.drawLightingOverlay?.__hobunjiGhostifyWrapped,
    }),
  });

  watchWeatherGlobal();
})();
