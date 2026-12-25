(function createNaturalSurfaceMaterials(THREE, installGlobals, sourceAssetBase) {
  'use strict';

  if (!THREE) return;
  if (installGlobals && window.NaturalSurfaceMaterials?.installed) return window.NaturalSurfaceMaterials;

  const DEFAULTS = {
    texture: 'assets/textures/carved_smooth.png',
    surfaces: {
      trunks: { enabled: true, texture: 'assets/textures/wavy_surface.png', tint: 'source', tintTreatment: 'body-sprite-tint', mapping: 'cylindrical-stretch' },
      vines:  { enabled: true, texture: 'assets/textures/carved_smooth.png', tint: 'source', tintTreatment: 'body-sprite-tint', mapping: 'cylindrical-stretch' },
      rocks:  { enabled: true, tint: '#808080', tintTreatment: 'body-sprite-tint', mapping: 'planar-stretch' },
      cliffs: { enabled: true, tint: '#808080', tintTreatment: 'body-sprite-tint', mapping: 'world-stretch' },
    },
  };

  const config = window.NaturalSurfaceMaterialConfig || DEFAULTS;
  const assetBase = sourceAssetBase || (typeof document !== 'undefined' && document.currentScript?.src ? new URL('../', document.currentScript.src).href : null); // Resolve repository PNGs consistently from nested editor URLs.
  const materialCache = new Map();
  const textureCache = new Map();
  const appliedCounts = { trunks: 0, vines: 0, rocks: 0, cliffs: 0 };
  const loggedSurfaces = new Set();
  let borderDeps = null;
  let terrainDeps = null;

  function cfgFor(surface) {
    const base = DEFAULTS.surfaces[surface] || {};
    return Object.assign({}, base, config.surfaces?.[surface] || {});
  }

  function texturePath(surfaceCfg) {
    return surfaceCfg.texture || config.texture || DEFAULTS.texture;
  }

  function markTextureSrgb(tex) {
    // Three r128 predates Texture.colorSpace/SRGBColorSpace. Use the old
    // encoding API there, while remaining compatible if this code is ever run
    // against a newer Three build.
    if (!tex) return tex;
    if ('colorSpace' in tex && THREE.SRGBColorSpace != null) tex.colorSpace = THREE.SRGBColorSpace;
    else if ('encoding' in tex && THREE.sRGBEncoding != null) tex.encoding = THREE.sRGBEncoding;
    return tex;
  }

  function resolveTexturePath(path) {
    return assetBase && /^assets\//.test(path) ? new URL(path, assetBase).href : path;
  }

  function loadBaseTexture(path, wrapMode = 'clamp') {
    path = resolveTexturePath(path);
    const cacheKey = `${path}|${wrapMode}`;
    let tex = textureCache.get(cacheKey);
    if (tex) return tex;
    tex = markTextureSrgb(new THREE.TextureLoader().load(path));
    const wrapping = wrapMode === 'repeat' ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    tex.wrapS = wrapping;
    tex.wrapT = wrapping;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    textureCache.set(cacheKey, tex);
    return tex;
  }

  function isHexTint(hex) {
    return /^#?[0-9a-f]{6}$/i.test(String(hex || '').trim());
  }

  function flatTintCanvas(hex) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 4;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = isHexTint(hex) ? hex : '#808080';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return canvas;
  }

  function localNaturalPatternTintCanvas(img, targetHex) {
    try {
      const raw = String(targetHex || '#808080').replace(/^#/, '');
      if (!/^[0-9a-f]{6}$/i.test(raw)) return img;
      const tr = parseInt(raw.slice(0, 2), 16), tg = parseInt(raw.slice(2, 4), 16), tb = parseInt(raw.slice(4, 6), 16);
      const width = img.naturalWidth || img.width, height = img.naturalHeight || img.height;
      const canvas = Object.assign(document.createElement('canvas'), { width, height });
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, width, height);
      const imageData = ctx.getImageData(0, 0, width, height), data = imageData.data;
      const lum = (r, g, b) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      const values = [];
      for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 8) { const l = lum(data[i], data[i + 1], data[i + 2]); if (l > 0.08) values.push(l); }
      if (values.length < 8) return img;
      values.sort((a, b) => a - b);
      const at = q => values[Math.max(0, Math.min(values.length - 1, Math.round((values.length - 1) * q)))];
      const low = at(0.10), high = at(0.90), span = high - low;
      if (!(span > 0.015)) return img;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] === 0) continue;
        const l = lum(data[i], data[i + 1], data[i + 2]);
        if (l <= 0.08) continue;
        const shade = Math.max(0.72, Math.min(1.18, l / 0.55));
        data[i] = Math.max(0, Math.min(255, Math.round(tr * shade)));
        data[i + 1] = Math.max(0, Math.min(255, Math.round(tg * shade)));
        data[i + 2] = Math.max(0, Math.min(255, Math.round(tb * shade)));
      }
      ctx.putImageData(imageData, 0, 0);
      return canvas;
    } catch (error) {
      console.warn('[natural-surface] local patterned tint fallback failed; using authored PNG unchanged:', error);
      return img;
    }
  }

  function shouldUseBodySpriteTint(surfaceCfg, tint) {
    return surfaceCfg?.tintTreatment === 'body-sprite-tint' && isHexTint(tint);
  }

  function loadBodySpriteTintTexture(path, tint, wrapMode = 'clamp', metalShine = false) {
    path = resolveTexturePath(path);
    const cacheKey = `${path}|${wrapMode}|body-sprite-tint|${String(tint).toLowerCase()}${metalShine ? '|metal-shine' : ''}`;
    let tex = textureCache.get(cacheKey);
    if (tex) return tex;

    // Start at the requested medium gray instead of white while carved_smooth
    // loads. The decoded PNG later replaces this with the exact portrait body
    // recolor canvas, using {hex:tint} as the body-color descriptor.
    const textureName = `natural_${String(tint).toLowerCase()}_${wrapMode}`;
    const spritePngSurface = window.HobunjiSpritePngSurface || window.HobunjiPngPlaneUnlit;
    tex = spritePngSurface?.configureTexture
      ? spritePngSurface.configureTexture(THREE, new THREE.CanvasTexture(flatTintCanvas(tint)), textureName)
      : new THREE.CanvasTexture(flatTintCanvas(tint));
    if (!spritePngSurface?.configureTexture) {
      tex.name = textureName;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.needsUpdate = true;
    }
    const wrapping = wrapMode === 'repeat' ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    tex.wrapS = wrapping;
    tex.wrapT = wrapping;
    tex.userData = Object.assign({}, tex.userData, {
      naturalSurfaceBodySpriteTint: true,
      naturalSurfaceBodySpriteTintTarget: String(tint).toLowerCase(),
      hobunjiAuthoredSurfacePath: path,
      hobunjiAuthoredSurfaceState: 'flat-loading',
      hobunjiAuthoredSurfaceImageSize: 'none',
      hobunjiAuthoredSurfaceError: null,
    });
    textureCache.set(cacheKey, tex);

    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => {
      let canvas = null;
      let state = 'authored-png-raw-fallback';
      let surfaceError = null;
      const spritePng = window.HobunjiSpritePngSurface;
      const tintSurfaceCanvas = spritePng?.tintSurfaceCanvas || spritePng?.tintBodyCanvas || window.getBodyTintedCanvas;
      if (typeof tintSurfaceCanvas === 'function') {
        try {
          canvas = tintSurfaceCanvas(image, cacheKey, { hex: tint }, '', 'A') || null;
          if (canvas) state = 'authored-png-tinted';
        } catch (error) { surfaceError = error; }
      }
      if (!canvas) {
        canvas = localNaturalPatternTintCanvas(image, tint);
        state = canvas === image ? 'authored-png-raw-fallback' : 'authored-png-local-tint';
      }
      if (metalShine) canvas = window.SpriteRecolor?.applyMetalShine?.(canvas) || canvas; // Ore rocks only.
      tex.image = canvas;
      tex.userData = Object.assign({}, tex.userData, {
        hobunjiAuthoredSurfaceState: state,
        hobunjiAuthoredSurfaceImageSize: `${image.naturalWidth || image.width}x${image.naturalHeight || image.height}`,
        hobunjiAuthoredSurfaceError: surfaceError ? String(surfaceError?.message || surfaceError) : null,
      });
      tex.needsUpdate = true;
    };
    image.onerror = (error) => {
      tex.userData = Object.assign({}, tex.userData, {
        hobunjiAuthoredSurfaceState: 'flat-load-failure',
        hobunjiAuthoredSurfaceError: String(error?.message || 'image load failed'),
      });
      console.warn('[natural-surface] failed to load body-tinted surface texture', path);
    };
    image.src = path;
    return tex;
  }

  // 'source' tint reads a mesh's own material color -- for trunks/vines
  // that's foliage-generator.js's per-tree hslMat(), seeded per (col,row) via
  // xfnv1a, which produces a near-continuous bark hue for natural-looking
  // variation. loadBodySpriteTintTexture below caches one permanent
  // CanvasTexture + GPU texture per distinct hex string forever (textureCache
  // is a session-lifetime Map with no eviction) -- so an unquantized exact
  // hex here means every one of the thousands of trees in a wilderness zone,
  // regenerated fresh on every Tothal Shift, mints its own cache entry that's
  // never freed: an unbounded, session-long texture leak. Snapping each
  // channel to a 16-step grid (4096 possible tints, in practice far fewer)
  // keeps the variation visually indistinguishable while making the cache
  // reusable instead of ever-growing.
  const TINT_QUANTIZE_STEP = 16;
  function quantizeTintChannel(value255) {
    return Math.min(255, Math.round(value255 / TINT_QUANTIZE_STEP) * TINT_QUANTIZE_STEP);
  }
  function sourceTint(material) {
    if (!material?.color?.isColor) return '#ffffff';
    const c = material.color;
    const r = quantizeTintChannel(Math.round(c.r * 255));
    const g = quantizeTintChannel(Math.round(c.g * 255));
    const b = quantizeTintChannel(Math.round(c.b * 255));
    return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
  }

  function resolveTint(surfaceCfg, sourceMaterial) {
    const tint = surfaceCfg.tint;
    if (!tint || tint === 'source') return sourceTint(sourceMaterial);
    return tint;
  }

  let _spritePngParityTemplate = null;
  function applySpritePngRenderParity(material, spritePngSurface) {
    if (!material) return material;
    // Natural surfaces and character sprites intentionally differ in geometry-
    // specific state (opaque vs alpha-cutout queue, occasional source-side
    // culling/polygon offset), but NOT in their light/color model. Derive these
    // flags from a real material produced by the canonical character PNG
    // factory instead of hardcoding Three.js defaults, so future changes to the
    // sprite path automatically carry over here too.
    if (!_spritePngParityTemplate && spritePngSurface?.makeMaterial) {
      _spritePngParityTemplate = spritePngSurface.makeMaterial(THREE, null, '__natural_surface_sprite_parity_template');
    }
    const template = _spritePngParityTemplate;
    if (template) {
      for (const key of ['lights', 'fog', 'toneMapped', 'dithering', 'premultipliedAlpha']) {
        if (key in template && key in material) material[key] = template[key];
      }
    } else {
      // Fallback path is still the same unlit material class as the character
      // plane's own fallback; never fall back to Lambert/Phong/PBR lighting.
      if ('lights' in material) material.lights = false;
    }
    material.userData = Object.assign({}, material.userData, {
      naturalSurfaceSpritePngParity: true,
      naturalSurfaceLightModel: 'character-png-unlit',
    });
    return material;
  }

  function basicMaterial(surface, sourceMaterial, texture, tint) {
    const key = [
      surface,
      texture?.uuid || 'no-texture',
      tint,
      sourceMaterial?.side ?? THREE.FrontSide,
      sourceMaterial?.transparent ? 1 : 0,
      sourceMaterial?.alphaTest || 0,
      sourceMaterial?.depthTest !== false ? 1 : 0,
      sourceMaterial?.depthWrite !== false ? 1 : 0,
      sourceMaterial?.polygonOffset ? 1 : 0,
      sourceMaterial?.polygonOffsetFactor || 0,
      sourceMaterial?.polygonOffsetUnits || 0,
    ].join('|');
    let mat = materialCache.get(key);
    if (mat) return mat;

    const overrides = {
      color: new THREE.Color(tint),
      // Geometry-specific state stays inherited so cliffs/rocks do not move
      // into the transparent render queue or cull faces differently just to
      // imitate a 2D sprite. Everything that controls the authored-PNG unlit
      // appearance is provided by the same sprite surface builder as body art.
      side: sourceMaterial?.side ?? THREE.FrontSide,
      transparent: !!sourceMaterial?.transparent,
      opacity: sourceMaterial?.opacity ?? 1,
      alphaTest: sourceMaterial?.alphaTest || 0,
      depthTest: sourceMaterial?.depthTest !== false,
      depthWrite: sourceMaterial?.depthWrite !== false,
      polygonOffset: !!sourceMaterial?.polygonOffset,
      polygonOffsetFactor: sourceMaterial?.polygonOffsetFactor || 0,
      polygonOffsetUnits: sourceMaterial?.polygonOffsetUnits || 0,
    };
    const spritePngSurface = window.HobunjiSpritePngSurface || window.HobunjiPngPlaneUnlit;
    mat = spritePngSurface?.makeMaterial
      ? spritePngSurface.makeMaterial(THREE, texture || null, `natural_${surface}_${tint}`, overrides)
      : new THREE.MeshBasicMaterial({ map: texture || null, ...overrides });
    applySpritePngRenderParity(mat, spritePngSurface);
    mat.name = `natural_${surface}_${tint}`;
    mat.userData = Object.assign({}, sourceMaterial?.userData, mat.userData, {
      naturalSurface: surface,
      naturalSurfaceUnlit: true,
    });
    materialCache.set(key, mat);
    return mat;
  }

  function geometryHasUvMapping(geometry, mapping) {
    return !!(
      geometry?.userData?.naturalSurfaceUvMapping === mapping
      && geometry.getAttribute?.('uv')
    );
  }

  function markUvMapping(geometry, mapping) {
    geometry.userData = Object.assign({}, geometry.userData, {
      naturalSurfaceUvMapping: mapping,
    });
  }

  function assignCylindricalStretchUv(geometry) {
    const mapping = 'cylindrical-stretch';
    if (geometryHasUvMapping(geometry, mapping)) return true;
    const pos = geometry?.getAttribute?.('position');
    if (!pos) return false;
    geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    const cx = (box.min.x + box.max.x) * 0.5;
    const cz = (box.min.z + box.max.z) * 0.5;
    const dy = Math.max(1e-5, box.max.y - box.min.y);
    const uv = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      let u = Math.atan2(pos.getZ(i) - cz, pos.getX(i) - cx) / (Math.PI * 2) + 0.5;
      if (u < 0) u += 1;
      if (u > 1) u -= 1;
      uv[i * 2] = u;
      uv[i * 2 + 1] = (pos.getY(i) - box.min.y) / dy;
    }
    geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geometry.attributes.uv.needsUpdate = true;
    markUvMapping(geometry, mapping);
    return true;
  }

  function assignPlanarStretchUv(geometry) {
    const mapping = 'planar-stretch';
    if (geometryHasUvMapping(geometry, mapping)) return true;
    const pos = geometry?.getAttribute?.('position');
    if (!pos) return false;
    geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    const dx = box.max.x - box.min.x;
    const dz = box.max.z - box.min.z;
    const dy = Math.max(1e-5, box.max.y - box.min.y);
    const useX = dx >= dz;
    const du = Math.max(1e-5, useX ? dx : dz);
    const uv = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      const h = useX ? pos.getX(i) - box.min.x : pos.getZ(i) - box.min.z;
      uv[i * 2] = h / du;
      uv[i * 2 + 1] = (pos.getY(i) - box.min.y) / dy;
    }
    geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geometry.attributes.uv.needsUpdate = true;
    markUvMapping(geometry, mapping);
    return true;
  }

  function assignWorldStretchUv(geometry) {
    const mapping = 'world-stretch';
    if (geometryHasUvMapping(geometry, mapping)) return true;
    const pos = geometry?.getAttribute?.('position');
    if (!pos) return false;
    geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    const dx = Math.max(1e-5, box.max.x - box.min.x);
    const dz = Math.max(1e-5, box.max.z - box.min.z);
    const existing = geometry.getAttribute?.('uv');
    const uv = existing?.count === pos.count
      ? existing
      : new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2);

    // Normalize each unique cliff/mesa geometry into 0..1 UVs instead of
    // cloning a Texture and Material for every mesh. This preserves the
    // requested "stretch the PNG once across the whole surface" look while
    // keeping one shared texture/material per tint.
    for (let i = 0; i < pos.count; i++) {
      uv.setXY(
        i,
        (pos.getX(i) - box.min.x) / dx,
        (pos.getZ(i) - box.min.z) / dz,
      );
    }
    if (uv !== existing) geometry.setAttribute('uv', uv);
    uv.needsUpdate = true;
    markUvMapping(geometry, mapping);
    return true;
  }

  function prepareUv(geometry, mapping) {
    if (mapping === 'cylindrical-stretch') return assignCylindricalStretchUv(geometry);
    if (mapping === 'planar-stretch') return assignPlanarStretchUv(geometry);
    if (mapping === 'world-stretch') return assignWorldStretchUv(geometry);
    return true;
  }

  function textureForSurface(surface, wrapMode = 'clamp', resolvedTint = null, overrides = null) {
    const surfaceCfg = Object.assign(cfgFor(surface), overrides || {}); // Per-mesh overrides never mutate the shared Shadewood definitions.
    const tint = resolvedTint || surfaceCfg.tint;
    return shouldUseBodySpriteTint(surfaceCfg, tint)
      ? loadBodySpriteTintTexture(texturePath(surfaceCfg), tint, wrapMode, !!surfaceCfg.metalShine)
      : loadBaseTexture(texturePath(surfaceCfg), wrapMode);
  }

  function noteApplied(surface) {
    appliedCounts[surface] = (appliedCounts[surface] || 0) + 1;
    if (loggedSurfaces.has(surface)) return;
    loggedSurfaces.add(surface);
    const surfaceCfg = cfgFor(surface);
    const message = `[natural-surface] ${surface}: unlit ${texturePath(surfaceCfg)} (${surfaceCfg.mapping || 'stretch'}, tint=${surfaceCfg.tint || 'source'})`;
    if (typeof window.__farmLog === 'function') window.__farmLog(message, 'render');
    else console.debug(message);
  }

  function naturalizeMesh(mesh, surface, mappingOverride = null, overrides = null) {
    if (!mesh?.isMesh || !mesh.geometry || (!overrides && mesh.userData?.naturalSurface === surface)) return mesh;
    const surfaceCfg = Object.assign(cfgFor(surface), overrides || {});
    if (surfaceCfg.enabled === false) return mesh;
    const sourceMaterial = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const mapping = mappingOverride || surfaceCfg.mapping;

    prepareUv(mesh.geometry, mapping);
    const tint = resolveTint(surfaceCfg, sourceMaterial);
    const bakeTint = shouldUseBodySpriteTint(surfaceCfg, tint); // The PNG is recolored by the exact body-sprite canvas path, so the Three material stays white.
    const tex = textureForSurface(surface, 'clamp', tint, overrides);
    mesh.material = basicMaterial(surface, sourceMaterial, tex, bakeTint ? '#ffffff' : tint);
    mesh.userData = Object.assign({}, mesh.userData, { naturalSurface: surface });
    noteApplied(surface);
    return mesh;
  }

  function naturalizeMaterialSlot(mesh, slot, surface) {
    if (!mesh?.isMesh || !Array.isArray(mesh.material) || !mesh.material[slot]) return;
    const surfaceCfg = cfgFor(surface);
    if (surfaceCfg.enabled === false) return;
    const sourceMaterial = mesh.material[slot];
    const mapping = surfaceCfg.mapping;

    // A multi-material plateau shares ONE uv attribute between its grass top
    // and stone cliff group. Normalizing that geometry for the cliff slot
    // would also remap the grass material, so preserve the authored world UVs.
    // The MATERIAL map is still forced to this surface's configured texture;
    // otherwise an old source map can silently bypass carved_smooth.png.
    const tint = resolveTint(surfaceCfg, sourceMaterial);
    const bakeTint = shouldUseBodySpriteTint(surfaceCfg, tint); // Same body-sprite tint canvas as character art; material white avoids a second multiplier.
    let tex;
    if (mapping === 'world-stretch') {
      tex = textureForSurface(surface, 'repeat', tint);
    } else {
      prepareUv(mesh.geometry, mapping);
      tex = textureForSurface(surface, 'clamp', tint);
    }

    const materials = mesh.material.slice();
    materials[slot] = basicMaterial(surface, sourceMaterial, tex, bakeTint ? '#ffffff' : tint);
    mesh.material = materials;
    mesh.userData = Object.assign({}, mesh.userData, { naturalSurfaceCliffSlot: slot });
    noteApplied(surface);
  }

  function naturalizeFoliageGroup(group, jungle = false) {
    if (!group?.children?.length) return group;
    const meshes = group.children.filter(child => child?.isMesh);
    if (!meshes.length) return group;
    naturalizeMesh(meshes[0], 'trunks');
    if (!jungle) {
      for (let i = 1; i < meshes.length; i++) {
        const mat = meshes[i].material;
        if (mat?.isMeshBasicMaterial && mat.map) continue;
        if (mat?.isMeshLambertMaterial) naturalizeMesh(meshes[i], 'vines');
      }
    }
    return group;
  }

  function wrapFoliage(api) {
    if (!api || api.__naturalSurfaceWrapped) return api;
    const specs = {
      buildJungleTreeMesh: true,
      buildCrownedPineMesh: false,
      buildDeadTreeMesh: false,
      buildDeadBushMesh: false,
      buildShadewoodMesh: false,
      buildShrubMesh: false,
      buildWildernessBushMesh: false,
      buildStumpMesh: false,
    };
    for (const [name, jungle] of Object.entries(specs)) {
      const original = api[name];
      if (typeof original !== 'function') continue;
      api[name] = function (...args) {
        return naturalizeFoliageGroup(original.apply(this, args), jungle);
      };
    }
    api.__naturalSurfaceWrapped = true;
    return api;
  }

  function newlyAddedMeshes(scene, beforeCount) {
    return scene?.children?.slice(beforeCount).filter(child => child?.isMesh) || [];
  }

  function wrapTerrainFeatures(api) {
    if (!api || api.__naturalSurfaceWrapped) return api;
    const originalInit = api.init;
    if (typeof originalInit === 'function') {
      api.init = function (deps) {
        terrainDeps = deps;
        return originalInit.call(this, deps);
      };
    }
    const originalRock = api.buildRockFormationMeshes;
    if (typeof originalRock === 'function') {
      api.buildRockFormationMeshes = function (scene, ...args) {
        const before = scene?.children?.length || 0;
        const result = originalRock.call(this, scene, ...args);
        for (const mesh of newlyAddedMeshes(scene, before)) naturalizeMesh(mesh, 'rocks');
        return result;
      };
    }
    api.__naturalSurfaceWrapped = true;
    return api;
  }

  function wrapPlateauMesa(api) {
    if (!api || api.__naturalSurfaceWrapped) return api;
    const original = api.buildPlateauMesa;
    if (typeof original === 'function') {
      api.buildPlateauMesa = function (...args) {
        const mesh = original.apply(this, args);
        if (mesh?.isMesh) {
          if (Array.isArray(mesh.material) && mesh.material.length > 1) {
            naturalizeMaterialSlot(mesh, 1, 'cliffs');
          } else if (mesh.material?.isMeshLambertMaterial) {
            naturalizeMesh(mesh, 'cliffs', 'world-stretch');
          }
        }
        return mesh;
      };
    }
    api.__naturalSurfaceWrapped = true;
    return api;
  }

  function naturalizeCliffCandidates(scene, beforeCount) {
    const cliffCfg = cfgFor('cliffs');
    const basename = texturePath(cliffCfg).split('/').pop();
    const tintHex = String(cliffCfg.tint || '').replace('#', '').toLowerCase();
    const knownCliffTints = new Set([tintHex, '5f5a56', '6a6460', '808080']); // Lets legacy border-cliff materials be upgraded even when they do not already carry carved_smooth.png.
    for (const mesh of newlyAddedMeshes(scene, beforeCount)) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (let i = 0; i < mats.length; i++) {
        const mat = mats[i];
        const src = mat?.map?.image?.currentSrc
          || mat?.map?.image?.src
          || mat?.map?.source?.data?.src
          || '';
        const colorHex = mat?.color?.isColor ? mat.color.getHexString().toLowerCase() : '';
        if (!String(src).includes(basename) && !knownCliffTints.has(colorHex)) continue;
        if (Array.isArray(mesh.material)) naturalizeMaterialSlot(mesh, i, 'cliffs');
        else naturalizeMesh(mesh, 'cliffs', 'world-stretch');
      }
    }
  }

  function wrapBorderTerrain(api) {
    if (!api || api.__naturalSurfaceWrapped) return api;
    const originalInit = api.init;
    if (typeof originalInit === 'function') {
      api.init = function (deps) {
        borderDeps = deps;
        return originalInit.call(this, deps);
      };
    }

    const zone = api.buildZoneBorderTerrain;
    if (typeof zone === 'function') {
      api.buildZoneBorderTerrain = function (scene, ...args) {
        const before = scene?.children?.length || 0;
        const result = zone.call(this, scene, ...args);
        naturalizeCliffCandidates(scene, before);
        return result;
      };
    }

    const farm = api.buildBorderTerrain;
    if (typeof farm === 'function') {
      api.buildBorderTerrain = function (...args) {
        const scene = borderDeps?.scene;
        const before = scene?.children?.length || 0;
        const result = farm.apply(this, args);
        naturalizeCliffCandidates(scene, before);
        return result;
      };
    }

    const town = api.buildTownBorderTerrain;
    if (typeof town === 'function') {
      api.buildTownBorderTerrain = function (...args) {
        const scene = borderDeps?.townScene || borderDeps?.getTownScene?.();
        const before = scene?.children?.length || 0;
        const result = town.apply(this, args);
        naturalizeCliffCandidates(scene, before);
        return result;
      };
    }

    api.__naturalSurfaceWrapped = true;
    return api;
  }

  function installGlobal(name, wrapper) {
    let current = window[name];
    if (current) {
      window[name] = wrapper(current);
      return;
    }
    try {
      Object.defineProperty(window, name, {
        configurable: true,
        enumerable: true,
        get() { return current; },
        set(value) { current = wrapper(value); },
      });
    } catch (_) {}
  }

  if (installGlobals) {
    installGlobal('FoliageGenerator', wrapFoliage);
    installGlobal('ZoneTerrainFeatures', wrapTerrainFeatures);
    installGlobal('ZonePlateauMesa', wrapPlateauMesa);
    installGlobal('BorderTerrain', wrapBorderTerrain);
  }

  const runtimeInstances = new WeakMap(); // Keep textures and materials isolated by Three.js runtime in mixed-version editors.
  const api = { // Shared material authority for this runtime; only the default instance installs game hooks.
    installed: true,
    forThree(runtime) {
      if (runtime === THREE) return api;
      if (!runtimeInstances.has(runtime)) runtimeInstances.set(runtime, createNaturalSurfaceMaterials(runtime, false, assetBase));
      return runtimeInstances.get(runtime);
    },
    config,
    naturalizeMesh,
    naturalizeMaterialSlot, // Lets non-mesa builders (js/wilderness-bedrock.js) fetch the exact cliff-slot material through a proxy mesh.
    surfaceDefaults(surface, sourceHex) {
      const surfaceCfg = cfgFor(surface); // Authoring defaults use the same texture and source-color treatment as ordinary Shadewood.
      const path = texturePath(surfaceCfg), prefix = assetBase ? new URL('assets/', assetBase).href : null; // Some editor bridges absolutize config paths; save repository defaults portably.
      return { texture: prefix && path.startsWith(prefix) ? 'assets/' + path.slice(prefix.length) : path, color: resolveTint(surfaceCfg, { color: new THREE.Color(sourceHex) }) };
    },
    snapshot() {
      return {
        texture: config.texture || DEFAULTS.texture,
        surfaces: JSON.parse(JSON.stringify(config.surfaces || DEFAULTS.surfaces)),
        cachedMaterials: materialCache.size,
        cachedTextures: textureCache.size,
        appliedCounts: Object.assign({}, appliedCounts),
        borderDepsCaptured: !!borderDeps,
        terrainDepsCaptured: !!terrainDeps,
      };
    },
  };
  if (installGlobals) window.NaturalSurfaceMaterials = api;
  return api;
})(window.THREE, true);
