// Procedural leg/foot animation for non-creature (PNG-plane) avatars: attaches
// a pair of feet under an avatar's floor-anchored parent (the same `root`
// buildSinglePlaneAvatarModel returns, or playerMesh for the player — both
// place Y=0 at the actual floor, with the billboard plane itself offset up
// by modelHeight/2, see docs/js/png-plane-avatar.js) and steps them through a
// simple planted/swing gait driven by the avatar's own current movement
// speed. Species with a configured GLB (proceduralFeet.species in
// scratchbones-config.js) get that mesh, recolored per its materialRoles;
// everything else (kenkari/rakako'an, or any future species without an
// entry) gets a generated primitive foot instead. Ported from (and should
// stay consistent with) docs/tools/procedural-animation-editor/index.html,
// the reference authoring tool this was designed against.
//
// Each foot actually hangs off an invisible 2-bone leg (hip -> thigh -> calf,
// see docs/js/leg-bones.js) running from that leg's own hip anchor — X fixed
// at the leg's own idle stance X, Y at the avatar's "posterior" anchor
// height — down to wherever the gait/idle math above says the foot should
// be right now. Unauthored, the thigh points straight at the foot and the
// knee just marks its midpoint, so the leg reads as one straight line and
// the whole chain "follows the avatar wherever it goes" for free. An
// optional authored bend (proceduralFeet.legBend in scratchbones-config.js)
// rotates the thigh away from that straight line; the calf is never
// authored directly — it's re-aimed at the live foot target every frame so
// the foot never detaches from its computed ground contact point.
(function () {
  'use strict';

  const configuredDocsBase = window.__HobunjiProceduralFeetDocsBase || ''; // Animation Author supplies its repository-paired docs root while executing this file from a blob URL.
  const selfUrl = document.currentScript?.src ? new URL(document.currentScript.src, location.href) : null; // Direct gameplay loads resolve assets relative to docs/js/.
  const docsBase = configuredDocsBase || (selfUrl && selfUrl.protocol !== 'blob:' ? new URL('../', selfUrl).href : new URL('./', location.href).href); // Used by every foot texture and GLB request below.

  function resolveAssetPath(path) {
    const raw = String(path || '');
    if (!raw || /^(?:https?:|data:|blob:|file:)/i.test(raw) || raw.startsWith('/')) return raw;
    return new URL(raw.startsWith('assets/') ? raw : `assets/${raw.replace(/^\.\//, '')}`, docsBase).href;
  }

  function cfg() {
    return window.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar?.proceduralFeet || {};
  }

  // World orientations must ignore the PNG avatar's mirrored/uneven scale.
  // Object3D.getWorldQuaternion decomposes matrixWorld and can introduce a false 180° flip.
  function worldQuaternionWithoutScale(node, out) {
    out.identity();
    for (let ancestor = node; ancestor; ancestor = ancestor.parent) {
      if (ancestor.quaternion) out.premultiply(ancestor.quaternion);
    }
    return out.normalize();
  }

  // Preserve the already-solved camera/target-facing head across a draw-only kick
  // rotation. Convert the pre-kick world quaternion into the final neck parent's
  // local frame, including pitch and roll and ignoring mirrored portrait scales.
  function counterKickHeadRotation(neck, worldBefore, scratch, strength = 1) {
    if (!neck?.parent || !neck.quaternion || !worldBefore || !scratch || !(strength > 0)) return false;
    worldQuaternionWithoutScale(neck.parent, scratch).invert().multiply(worldBefore).normalize();
    if (strength === 1) neck.quaternion.copy(scratch);
    else neck.quaternion.slerp(scratch, Math.min(2, strength)); // The editor's existing 0–200% neck preview strength.
    return true;
  }

  function normalizeKey(value) {
    return String(value || '').trim().toLowerCase().replace(/[’']/g, '').replace(/_/g, '-').replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  }

  // Mirrors png-plane-avatar.js's own species->parentSpecies chain walk, so a
  // species without its own proceduralFeet entry inherits its parent's
  // (matching how portraitVerticalPlacement/portraitScaleBySpecies fall back).
  function configuredParentSpecies(species) {
    const speciesConfig = window.SCRATCHBONES_CONFIG?.game?.appearanceEditor?.species || {};
    return normalizeKey(speciesConfig[species]?.parentSpecies);
  }

  function speciesChain(species) {
    const chain = [];
    const seen = new Set();
    let current = normalizeKey(species);
    while (current && !seen.has(current)) {
      chain.push(current);
      seen.add(current);
      current = configuredParentSpecies(current);
    }
    return chain;
  }

  function footConfigForSpecies(species) {
    const bySpecies = cfg().species || {};
    for (const key of speciesChain(species)) {
      if (bySpecies[key]) return bySpecies[key];
    }
    return null;
  }

  const KENKARI_FAMILY = new Set(['kenkari', 'rakakoan']);

  function normalizeGender(value) {
    const g = String(value || '').trim().toLowerCase();
    return g === 'female' || g === 'f' ? 'female' : 'male';
  }

  // Per-species/gender authored foot-size multiplier (proceduralFeet.footScale
  // in scratchbones-config.js), mirroring png-plane-avatar.js's own
  // avatarPlacementRatioFor species-chain + gender-key lookup. Falls back to
  // 1 (the existing modelHeight-derived math, unchanged) for any
  // species/gender without an authored entry.
  function footScaleMultiplierForSpecies(speciesId, gender) {
    const table = cfg().footScale || {};
    const defaultMultiplier = Number.isFinite(Number(table.default)) ? Number(table.default) : 1;
    for (const key of speciesChain(speciesId)) {
      const entry = table[key];
      if (entry && Object.prototype.hasOwnProperty.call(entry, gender)) {
        const value = Number(entry[gender]);
        if (Number.isFinite(value)) return value;
      }
    }
    return defaultMultiplier;
  }

  // Reads the same floor-relative posterior rule used by mounts and Shoulder
  // Rig. The shared resolver keeps old handAttachY-relative imports readable.
  function posteriorRuleForSpecies(speciesId, gender) {
    const lib = window.HOBUNJI_ATTACHMENT_RIG_PROFILES?.characters || {};
    return lib[`${speciesId}::${gender}`]?.posteriorRule || null;
  }

  function posteriorYForSpecies(speciesId, gender, modelHeight, handAttachY) {
    const rule = posteriorRuleForSpecies(speciesId, gender);
    const sharedY = window.HOBUNJI_ATTACHMENT_RIG_MATH?.characterPosteriorY(rule, modelHeight, handAttachY);
    if (Number.isFinite(sharedY)) return sharedY;
    const legacyOffset = Number(rule?.heightPercentOffset);
    const baseY = Number.isFinite(handAttachY) ? handAttachY : modelHeight / 2;
    return baseY + modelHeight * (Number.isFinite(legacyOffset) ? legacyOffset : -18) / 100;
  }

  // Per-species/gender authored posterior anchor X (attachment-rig-profiles.js
  // anchors.posterior.position.x — "center", i.e. 0, for every authored
  // species today, but read live rather than hardcoded so an eventually
  // off-center posterior anchor is still honored). Falls back to 0 (the
  // avatar's own local centerline) for any species/gender without an
  // authored rig entry.
  function posteriorXForSpecies(speciesId, gender) {
    const lib = window.HOBUNJI_ATTACHMENT_RIG_PROFILES?.characters || {};
    const rec = lib[`${speciesId}::${gender}`];
    const value = Number(rec?.anchors?.posterior?.position?.x);
    return Number.isFinite(value) ? value : 0;
  }

  // Per-species/gender authored knee bend (proceduralFeet.legBend in
  // scratchbones-config.js), mirroring footScaleMultiplierForSpecies's own
  // species-chain + gender-key lookup. One {x,z} (degrees) per species+
  // gender applied to BOTH legs — the caller mirrors x (lateral) between
  // left/right, matching how the rest of this avatar's authored data
  // (footScale, portraitVerticalPlacement) is per-species+gender rather than
  // per-side. Falls back to a perfectly straight leg ({x:0,z:0}) for any
  // species/gender without an authored entry.
  function legBendForSpecies(speciesId, gender) {
    const table = cfg().legBend || {};
    const fallback = { x: Number(table.default?.x) || 0, z: Number(table.default?.z) || 0 };
    for (const key of speciesChain(speciesId)) {
      const entry = table[key];
      if (entry && Object.prototype.hasOwnProperty.call(entry, gender)) {
        const x = Number(entry[gender]?.x), z = Number(entry[gender]?.z);
        if (Number.isFinite(x) && Number.isFinite(z)) return { x, z };
      }
    }
    return fallback;
  }

  function referenceHexForSpecies(speciesId) {
    return (typeof window._dyeReferenceHexForSlot === 'function')
      ? window._dyeReferenceHexForSlot('A', speciesId)
      : '#7dc89a';
  }

  function bodyColorDescriptor(bodyColors) {
    return bodyColors?.A || { hex: '#7dc89a' };
  }

  // Synchronous flat-color resolution (no image involved) — used both as the
  // immediate material color before the async textured surface resolves (so
  // there's no stark-white flash/flicker while wavy_surface.png decodes) and as
  // the last-resort fallback if that texture ever fails to load, so a
  // missing/blocked asset degrades to "flat but correctly tinted" instead
  // of silently staying untinted white.
  function resolveFlatColorHex(colorDescriptor, referenceHex) {
    if (colorDescriptor?.hex) return colorDescriptor.hex;
    if (typeof window._resolveTargetRgbColor === 'function') {
      const rgb = window._resolveTargetRgbColor(colorDescriptor, referenceHex);
      if (Array.isArray(rgb)) {
        return '#' + rgb.slice(0, 3).map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
      }
    }
    return referenceHex;
  }

  function flatColorCanvas(hex) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 4;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = hex || '#808080';
    ctx.fillRect(0, 0, 4, 4);
    return canvas;
  }

  // Emergency fallback used only if the shared portrait surface-tint helper
  // is unavailable or throws AFTER the authored PNG itself loaded. Never
  // collapse a successfully loaded texture to a 4x4 flat color: preserve its
  // luminance pattern and recolor it toward the requested body color locally.
  function localPatternTintCanvas(img, targetHex) {
    try {
      const raw = String(targetHex || '#808080').replace(/^#/, '');
      if (!/^[0-9a-f]{6}$/i.test(raw)) return img;
      const tr = parseInt(raw.slice(0, 2), 16), tg = parseInt(raw.slice(2, 4), 16), tb = parseInt(raw.slice(4, 6), 16);
      const width = img.naturalWidth || img.width, height = img.naturalHeight || img.height;
      if (!width || !height) return img;
      const canvas = Object.assign(document.createElement('canvas'), { width, height });
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, width, height);
      const imageData = ctx.getImageData(0, 0, width, height);
      const data = imageData.data;
      const lum = (r, g, b) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      const values = [];
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] <= 8) continue;
        const l = lum(data[i], data[i + 1], data[i + 2]);
        if (l > 0.08) values.push(l);
      }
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
      console.warn('[ProceduralFeet] local patterned tint fallback failed; using authored PNG unchanged:', error);
      return img;
    }
  }

  // Opts every real mesh under `obj` into the game's inverted-shell outline
  // pass (see game.js's "Inverted shell outline" section / _markOutline) —
  // that pass renders layer-1 meshes a second time, back-side-only and
  // extruded along their normals, for the same thin black border every
  // other 3D prop (houses, furniture, terrain decor) gets. Layer 1 is a
  // plain THREE.Object3D API, not something private to game.js's closure,
  // so this only needs to mirror the same convention, not call into it.
  function markOutline(obj) {
    obj?.traverse?.(child => { if (child.isMesh) child.layers.enable(1); });
  }

  // A single source of truth for mirrored side-kick defaults, including authoring placeholders.
  function kickDefaultAngleDeg(style, side, phase, axis) {
    const sign = side === 'right' ? 1 : -1; // Anatomical side mirrors yaw and roll only.
    const strike = phase === 'strike';
    if (style !== 'side') {
      if (axis === 'pitch') return strike ? -18 : -6; // Counterbalance a forward kick without turning its heading.
      if (axis === 'roll') return sign * (strike ? 9 : 5);
      return 0;
    }
    if (axis === 'pitch') return strike ? -10 : -5;
    if (axis === 'yaw') return -sign * (strike ? 90 : 45);
    if (axis === 'roll') return sign * (strike ? 38 : 12);
    return 0;
  }

  function smoothstep01(value) {
    const t = Math.max(0, Math.min(1, value));
    return t * t * (3 - 2 * t);
  }

  // Frame-rate-independent exponential damping toward `target` at rate
  // `lambda` (higher = snappier), matching the reference authoring tool's
  // own dampNumber helper.
  function damp(current, target, lambda, dt) {
    return current + (target - current) * (1 - Math.exp(-Math.max(0, lambda) * Math.max(0, dt)));
  }

  // Splits one foot's cycle into a long planted phase (the body travels over
  // a stationary foot) and a shorter lifted swing phase (the foot recovers
  // to the front) — ported from the reference procedural-movement tool's
  // stridePoseAtPhase.
  function stridePoseAtPhase(phase, strideLength, liftHeight, stanceFraction) {
    const cycle = ((phase % 1) + 1) % 1;
    if (cycle < stanceFraction) {
      const stanceT = cycle / stanceFraction;
      return { travel: strideLength * (0.5 - stanceT), lift: 0, planted: true };
    }
    const swingT = (cycle - stanceFraction) / Math.max(0.0001, 1 - stanceFraction);
    const eased = smoothstep01(swingT);
    return {
      travel: -strideLength / 2 + strideLength * eased,
      lift: Math.pow(Math.max(0, Math.sin(Math.PI * swingT)), 1.35) * liftHeight,
      planted: false,
    };
  }

  function disposeObjectResources(root) {
    if (!root) return;
    root.traverse?.(child => {
      child.geometry?.dispose?.();
      const materials = Array.isArray(child.material) ? child.material : (child.material ? [child.material] : []);
      for (const material of materials) {
        material.map?.dispose?.();
        material.dispose?.();
      }
    });
  }

  // ── Surface texture (colors) ────────────────────────────────────────────
  // Everything else in this game is drawn from shaded PNG art, recolored
  // toward a species' body color via portrait-utils.js's shade-fill tint
  // pipeline (the same one that colors clothing dyes and creature fur) — a
  // flat, untextured PBR color reads as visibly wrong next to that. These
  // feet reuse the exact same bundled surface PNGs and tint pipeline the
  // reference authoring tool uses for its own fallback feet: canvas.png for
  // ordinary "body color 1" skin, carved_smooth.png for the shared bone/claw
  // tint, boards.png for the Kenkari family's dark keratin.

  const _imageCache = new Map(); // asset path -> Promise<HTMLImageElement>
  function loadSurfaceImage(path) {
    const resolvedPath = resolveAssetPath(path); // Prevents nested repository tools from requesting tools/.../assets by mistake.
    if (_imageCache.has(resolvedPath)) return _imageCache.get(resolvedPath);
    const promise = new Promise((resolve, reject) => {
      const img = new Image();
      // These assets can be served through a different CDN origin under GitHack/raw previews.
      // CORS mode MUST be selected before src so portrait-utils can legally read pixels via getImageData().
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`Failed to load ${resolvedPath}`));
      img.src = resolvedPath;
    });
    _imageCache.set(resolvedPath, promise);
    return promise;
  }

  // Resolves one tinted CanvasTexture for a role ('body'/'bone'/'keratin'),
  // reusing portrait-utils.js's own shadeFillTintForBodyColor/getShadeFillCanvas
  // (already globally exposed and already cached by that module — colorDescriptor
  // may be a real {h,s,v} body color or a fixed {hex} for bone/keratin). Never
  // throws and never silently falls back to the untinted source PNG — any
  // failure (asset 404, tint pipeline unavailable) degrades to a flat canvas
  // in the correctly resolved color instead of leaving the material white.
  async function buildSurfaceTexture(THREE, sourcePath, colorDescriptor, referenceHex, repeatX, debugName, tintSpeciesId = '') {
    let source = null;
    let loadedImage = null;
    let sourceState = 'flat-load-failure';
    let sourceError = null;
    const resolvedHex = resolveFlatColorHex(colorDescriptor, referenceHex);
    try {
      loadedImage = await loadSurfaceImage(sourcePath);
      const spritePng = window.HobunjiSpritePngSurface;
      const tintSurfaceCanvas = spritePng?.tintSurfaceCanvas || spritePng?.tintBodyCanvas || window.getBodyTintedCanvas;
      if (typeof tintSurfaceCanvas === 'function') {
        try {
          // Preferred path: exactly the same authored-PNG tint pipeline as body art.
          source = tintSurfaceCanvas(loadedImage, sourcePath, colorDescriptor, tintSpeciesId, 'A') || null;
          if (source) sourceState = 'authored-png-tinted';
        } catch (error) {
          sourceError = error;
        }
      }
      if (!source && typeof window.shadeFillTintForBodyColor === 'function' && typeof window.getShadeFillCanvas === 'function') {
        try {
          const tint = window.shadeFillTintForBodyColor(colorDescriptor, referenceHex);
          source = tint?.mode === 'shadeFill' ? window.getShadeFillCanvas(loadedImage, `${sourcePath}|legacy-fallback`, tint) : null;
          if (source) sourceState = 'authored-png-legacy-tint';
        } catch (error) {
          sourceError ||= error;
        }
      }
      // Critical invariant: once the PNG loaded, never replace its artwork with
      // a flat 4x4 color just because a tint helper was missing or threw.
      if (!source) {
        source = localPatternTintCanvas(loadedImage, resolvedHex);
        sourceState = source === loadedImage ? 'authored-png-raw-fallback' : 'authored-png-local-tint';
      }
    } catch (error) {
      sourceError = error;
    }
    if (!source) source = flatColorCanvas(resolvedHex);
    const textureName = debugName || sourcePath;
    const spritePngSurface = window.HobunjiSpritePngSurface || window.HobunjiPngPlaneUnlit;
    const texture = spritePngSurface?.configureTexture
      ? spritePngSurface.configureTexture(THREE, new THREE.CanvasTexture(source), textureName)
      : new THREE.CanvasTexture(source);
    if (!spritePngSurface?.configureTexture) {
      texture.name = textureName;
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.needsUpdate = true;
    }
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.repeat.set(1, 1);
    texture.userData = Object.assign({}, texture.userData, {
      hobunjiAuthoredSurfacePath: sourcePath,
      hobunjiAuthoredSurfaceState: sourceState,
      hobunjiAuthoredSurfaceImageSize: loadedImage ? `${loadedImage.naturalWidth || loadedImage.width}x${loadedImage.naturalHeight || loadedImage.height}` : 'none',
      hobunjiAuthoredSurfaceError: sourceError ? String(sourceError?.message || sourceError) : null,
    });
    if (sourceState === 'flat-load-failure') console.warn('[ProceduralFeet] authored surface PNG failed to load; flat fallback is visible:', sourcePath, sourceError);
    return texture;
  }

  // One shared, cached-per-attach() promise per role, so both feet (and, for
  // the GLB path, however many materials share a role) reuse a single loaded
  // texture instead of re-decoding/re-tinting the same PNG repeatedly.
  function makeSurfaceRoleResolver(THREE, speciesId, bodyColors) {
    const bodyReferenceHex = referenceHexForSpecies(speciesId);
    const promises = new Map();
    return (role, originalMaterialHex = null) => {
      const cleanOriginalHex = /^#[0-9a-f]{6}$/i.test(String(originalMaterialHex || ''))
        ? String(originalMaterialHex).toUpperCase()
        : null;
      const cacheKey = role === 'body' || role === 'bone'
        ? role
        : `${role}|${cleanOriginalHex || 'fallback'}`;
      if (promises.has(cacheKey)) return promises.get(cacheKey);
      let promise;
      const materialOverride = window.HobunjiBipedalMonsterAssembler?.materialForSpecies?.(speciesId, role); // Bipedal monster palette stays NPC-specific; all other feet use canonical species roles.
      if (materialOverride) {
        promise = buildSurfaceTexture(THREE, materialOverride.texture,
          { hex: materialOverride.color }, materialOverride.color, 1,
          `${speciesId}_foot_${role}_${materialOverride.color.slice(1)}`, '');
      } else if (role === 'bone') {
        // Match the sloth/pachyderm hand claw/nail slot exactly: the shared
        // fixed bone color is authoritative, never the old GLB material color.
        const baseHex = window.HobunjiHandModelProfiles?.data?.colors?.bone || cfg().boneColorHex || '#D8C7A3';
        promise = buildSurfaceTexture(THREE, 'assets/textures/carved_smooth.png', { hex: baseHex }, baseHex, 1, `${speciesId}_foot_bone_${baseHex.slice(1)}`, '');
      } else if (role === 'keratin') {
        const baseHex = cleanOriginalHex || cfg().keratinColorHex || '#44484D';
        promise = buildSurfaceTexture(THREE, 'assets/textures/boards.png', { hex: baseHex }, baseHex, 1, `${speciesId}_foot_keratin_${baseHex.slice(1)}`, '');
      } else {
        promise = buildSurfaceTexture(THREE, 'assets/textures/wavy_surface.png', bodyColorDescriptor(bodyColors), bodyReferenceHex, 1, `${speciesId}_foot_body`, speciesId);
      }
      promises.set(cacheKey, promise);
      return promise;
    };
  }

  // ── Box-projected UVs for foot GLBs with no authored UVs ───────────────
  // The bundled foot GLBs carry POSITION/NORMAL only — no TEXCOORD_0 — so a
  // texture map would sample garbage without this. Ported directly from the
  // reference tool's generateImportedFootBoxProjectedUvs: per-triangle
  // dominant-axis box projection.
  function hasUsableUvs(geometry) {
    const position = geometry?.getAttribute?.('position');
    const uv = geometry?.getAttribute?.('uv');
    return Boolean(position && uv && uv.count === position.count);
  }

  // Historical name retained for callers, but this is now a true ONE-COPY
  // stretch fit rather than a per-face box projection. The two largest object-
  // space axes span 0..1 exactly once across the whole mesh.
  function generateBoxProjectedUvs(THREE, geometry) {
    const position = geometry?.getAttribute?.('position');
    if (!position?.count) return geometry;
    geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    if (!box) return geometry;
    const axes = [
      { key: 'x', min: box.min.x, size: Math.max(1e-6, box.max.x - box.min.x) },
      { key: 'y', min: box.min.y, size: Math.max(1e-6, box.max.y - box.min.y) },
      { key: 'z', min: box.min.z, size: Math.max(1e-6, box.max.z - box.min.z) },
    ].sort((a, b) => b.size - a.size);
    const uAxis = axes[0], vAxis = axes[1];
    const read = (axis, i) => axis.key === 'x' ? position.getX(i) : axis.key === 'y' ? position.getY(i) : position.getZ(i);
    const uvArray = new Float32Array(position.count * 2);
    for (let i = 0; i < position.count; i++) {
      uvArray[i * 2] = Math.max(0, Math.min(1, (read(uAxis, i) - uAxis.min) / uAxis.size));
      uvArray[i * 2 + 1] = Math.max(0, Math.min(1, (read(vAxis, i) - vAxis.min) / vAxis.size));
    }
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvArray, 2));
    geometry.userData = { ...(geometry.userData || {}), hobunjiStretchFitUvAxes: `${uAxis.key}${vAxis.key}` };
    return geometry;
  }

  // ── Placement width: scan the avatar's own torso silhouette ────────────
  // Ported from the reference tool's renderTorsoOnlyCanvasForFeet +
  // scanTorsoSpriteForFeet: re-renders just the fighter's base torso sprite
  // (no arms/clothes/head/hair) through the game's own portrait renderer,
  // finds its widest opaque horizontal row, and splits that span into a
  // left/right median column — a real per-species/gender silhouette
  // measurement instead of a guessed fraction of modelWidth.
  function torsoLayerForProfile(profile) {
    const bodyLayers = Array.isArray(profile?.fighter?.bodyLayers) ? profile.fighter.bodyLayers : [];
    const text = layer => `${layer?.id || ''} ${layer?.url || ''}`.toLowerCase();
    return bodyLayers.find(layer => String(layer?.id || '').toLowerCase() === 'torso')
      || bodyLayers.find(layer => /(^|[^a-z])torso([^a-z]|$)/.test(text(layer)))
      || bodyLayers.find(layer => /body|trunk|core/.test(text(layer)) && !/arm|wing|leg|tail/.test(text(layer)))
      || null;
  }

  async function buildTorsoOnlyCanvas(profile, size) {
    if (!window.NpcAvatarPreview?.renderProfileToCanvas || !profile?.fighter) return null;
    const torsoLayer = torsoLayerForProfile(profile);
    if (!torsoLayer?.url) return null;
    const none = { id: 'none', label: 'No clothing', tintSlot: null, layers: [] };
    const isolatedFighter = {
      ...profile.fighter,
      id: `${profile.fighter.id || 'fighter'}__legs_torso_only`,
      headUrl: null, urLayers: [], opacityMaskLayer: null,
      bodyLayers: [{ ...torsoLayer }],
    };
    const torsoOnlyProfile = {
      ...profile, fighter: isolatedFighter,
      hair: none, hairFront: none, hairBack: none, hairSide: none, hairSideL: none,
      hood: none, eyes: none, upperFace: none, facialHair: none, pauldron: none, hat: none,
      torsoCosmetic: none, armCosmetic: none,
    };
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    try {
      await window.NpcAvatarPreview.renderProfileToCanvas(canvas, torsoOnlyProfile, { omitHeadSpriteAndCosmetics: true });
    } catch (error) {
      return null;
    }
    return canvas;
  }

  function scanWidestOpaqueRow(canvas, alphaThreshold) {
    const width = canvas?.width || 0, height = canvas?.height || 0;
    if (!canvas || width < 2 || height < 2) return null;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const data = context.getImageData(0, 0, width, height).data;
    const rowLeft = new Int32Array(height).fill(width);
    const rowRight = new Int32Array(height).fill(-1);
    let top = height, bottom = -1;
    let opaqueTop = height, opaqueBottom = -1; // Ignore faint antialiasing when identifying the lower waist region.
    for (let y = 0; y < height; y++) {
      const rowOffset = y * width * 4;
      for (let x = 0; x < width; x++) {
        const alpha = data[rowOffset + x * 4 + 3];
        if (alpha >= 128) { opaqueTop = Math.min(opaqueTop, y); opaqueBottom = y; }
        if (alpha <= alphaThreshold) continue;
        if (x < rowLeft[y]) rowLeft[y] = x;
        if (x > rowRight[y]) rowRight[y] = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
    if (bottom < top) return null;
    let widest = 0;
    const widestRows = [];
    for (let y = top; y <= bottom; y++) {
      if (rowRight[y] < rowLeft[y]) continue;
      const rowWidth = rowRight[y] - rowLeft[y] + 1;
      if (rowWidth > widest) { widest = rowWidth; widestRows.length = 0; widestRows.push(y); }
      else if (rowWidth === widest) widestRows.push(y);
    }
    if (widest < 2 || !widestRows.length) return null;
    const verticalCenter = (top + bottom) / 2;
    const sampleRow = widestRows.reduce((best, row) =>
      Math.abs(row - verticalCenter) < Math.abs(best - verticalCenter) ? row : best, widestRows[0]);
    const left = rowLeft[sampleRow], right = rowRight[sampleRow];
    const split = (left + right) / 2;
    // The lowest tenth of the isolated torso includes both ends of a curved hem.
    // Use actual pixel edges, not the widest body row or clothing silhouette.
    let beltLeft = width, beltRight = -1;
    const beltTop = Math.max(opaqueTop, opaqueBottom - Math.max(1, Math.ceil((opaqueBottom - opaqueTop + 1) * .10)) + 1);
    for (let y = beltTop; y <= opaqueBottom; y++) for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] < 128) continue;
      beltLeft = Math.min(beltLeft, x); beltRight = Math.max(beltRight, x);
    }
    const beltBounds = beltRight > beltLeft ? { left: beltLeft / width, right: (beltRight + 1) / width } : null; // Normalized raw portrait coordinates.
    return {
      beltBounds,
      canvasWidth: width, canvasHeight: height,
      leftMedian: (left + split) / 2,
      rightMedian: (split + right) / 2,
    };
  }

  function pixelToModelX(px, canvasWidth, modelWidth) {
    return -modelWidth / 2 + ((px + 0.5) / canvasWidth) * modelWidth;
  }

  // ── Per-species/gender session cache ────────────────────────────────────
  // The torso scan strips every individual/cosmetic variation (clothing,
  // hair, body color — see buildTorsoOnlyCanvas) down to just the species'
  // base torso sprite, so its result is identical for every NPC/player of
  // the same species+gender. Computing it once per species+gender for the
  // whole session (the first avatar of that species+gender to spawn pays
  // for it; every later one reuses the resolved value) instead of once per
  // avatar instance avoids redundantly re-rendering and re-scanning the
  // identical silhouette for, e.g., every tletingan bandit in a camp.
  // General-purpose (not just for this one scan) so future once-per-
  // species/gender checks have somewhere to live instead of re-deriving
  // their own caching each time.
  const handlesByLegRoot = new WeakMap(); // Author preview resolves the real procedural rig once, without a second skeleton.
  const _speciesGenderSession = new Map(); // "species::gender" -> {}
  function speciesGenderSession(speciesId, gender) {
    const key = `${speciesId}::${gender}`;
    let entry = _speciesGenderSession.get(key);
    if (!entry) { entry = {}; _speciesGenderSession.set(key, entry); }
    return entry;
  }

  // Resolves (once per species+gender per session) the torso silhouette's
  // widest-row pixel scan. Resolves to null if the profile/species doesn't
  // support the scan for any reason (caller keeps its fixed-fraction guess).
  function cachedTorsoScan(speciesId, gender, profile, portraitSize) {
    const session = speciesGenderSession(speciesId, gender);
    if (!session.torsoScanPromise) {
      session.torsoScanPromise = (async () => {
        const torsoCanvas = await buildTorsoOnlyCanvas(profile, portraitSize);
        if (!torsoCanvas) return null;
        return scanWidestOpaqueRow(torsoCanvas, Number(cfg().alphaThreshold) || 8);
      })();
    }
    return session.torsoScanPromise;
  }


  // A generated fallback foot: a flattened sphere pad, plus (for the Kenkari
  // family only) a pair of forward/backward teardrop-toe "V"s, mirroring the
  // reference tool's primitive anatomy. Used for any species without a
  // configured GLB (today: kenkari, rakako'an).
  // Cache the unscaled, unparented shoe envelope at construction, never during animation.
  // A conservative box includes toes/claws and the full GLB, unlike a sphere radius.
  function cacheFootGroundSupport(THREE, foot) {
    const box = new THREE.Box3();
    if (!box.setFromObject) return foot; // Geometry-free solver harnesses retain their supplied contact radius.
    box.setFromObject(foot); // Foot is still at the identity origin; bounds are shoe-local.
    if (box.isEmpty()) return foot;
    foot.userData.groundSupportBox = box;
    // The Animation Author uses an older Three.js where Box3's precise flag is ignored.
    // Project actual vertices onto X at construction, using the existing updated matrices.
    let minX = Infinity, maxX = -Infinity;
    foot.traverse?.(mesh => {
      const vertices = mesh.isMesh && mesh.geometry?.attributes?.position, e = mesh.matrixWorld?.elements;
      if (!vertices?.getX || !vertices.getY || !vertices.getZ || !e) return;
      const bounds = mesh.geometry.boundingBox; // Axis-aligned transforms can reuse the already-computed exact geometry extrema.
      const axes = [e[0], e[4], e[8]], axis = axes.findIndex(value => Math.abs(value) > 1e-12);
      if (bounds && axis >= 0 && axes.every((value, i) => i === axis || Math.abs(value) <= 1e-12)) {
        const key = ['x', 'y', 'z'][axis], a = bounds.min[key] * axes[axis] + e[12], b = bounds.max[key] * axes[axis] + e[12];
        minX = Math.min(minX, a, b); maxX = Math.max(maxX, a, b);
        return;
      }
      for (let i = 0; i < vertices.count; i++) {
        const x = e[0] * vertices.getX(i) + e[4] * vertices.getY(i) + e[8] * vertices.getZ(i) + e[12];
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      }
    });
    foot.userData.cuffWidthX = Number.isFinite(maxX - minX) && maxX > minX ? maxX - minX : box.max.x - box.min.x; // Neutral shoe width, not animated AABB.
    foot.userData.contactRadiusY = Math.max(0, -box.min.y); // Neutral ankle height, before age or authored axes.
    return foot;
  }

  function rolledSoleOffset(box, scale, roll, yRatio) {
    if (!box || Math.abs(roll) < 1e-9) return 0;
    const y = Math.cos(roll) * scale.y, z = -Math.sin(roll) * scale.z; // Vertical row of the foot's explicit roll.
    const bottom = y * (y >= 0 ? box.min.y : box.max.y) + z * (z >= 0 ? box.min.z : box.max.z);
    return (box.min.y * scale.y - bottom) * yRatio; // Convert the scaled support delta into the existing floor-relative IK units.
  }

  function transformedFootBottomY(box, e) {
    // Minimum of a linear transform over the cached local box, without a Box3 allocation or scene traversal.
    return e[13] + e[1] * (e[1] >= 0 ? box.min.x : box.max.x)
      + e[5] * (e[5] >= 0 ? box.min.y : box.max.y)
      + e[9] * (e[9] >= 0 ? box.min.z : box.max.z);
  }

  function groundSafeDepthFactor(desired, cameraY, bottomY, floorY) {
    if (cameraY <= bottomY) return desired; // Moving away from a low camera cannot sink a sole.
    return Math.max(1, Math.min(desired, (cameraY - floorY) / (cameraY - bottomY))); // Preserve as much pants bias as the actual ground clearance allows.
  }

  function buildFallbackFoot(THREE, options) {
    const { speciesId, radius, sphereScaleXZ, sphereScaleY, initialColorHex } = options;
    const group = new THREE.Group();
    // MeshBasicMaterial (fully unlit) — MeshToonMaterial's quantized
    // gradientMap only affects the DIRECT/directional-light diffuse term;
    // ambient and hemisphere light still apply unconditionally, full
    // strength, on every step including the brightest. The main outdoor
    // scene's HemisphereLight(sky #88ccff, ground #3a5a30 — a dark green)
    // was tinting toon feet green outdoors regardless, while indoor scenes
    // (no hemisphere light there) rendered correctly — confirmed live by
    // switching areas. Every other avatar-attached object (the body plane
    // itself, held tools/weapons, hat overlays — see makeSpriteMaterial in
    // png-plane-avatar.js and makeToolPlaneMesh in game.js) is unlit for
    // exactly this reason: it's the only way to be scene-lighting-invariant,
    // not just direct-light-invariant.
    // Starts tinted flat (not white) so there's no stark-white flash while
    // the textured surface decodes asynchronously; buildSurfaceTexture's
    // resolved map replaces this material's map (and resets color to white
    // so the two don't multiply together) once it's ready.
    const spritePngSurface = window.HobunjiSpritePngSurface || window.HobunjiPngPlaneUnlit;
    const material = spritePngSurface?.makeMaterial
      ? spritePngSurface.makeMaterial(THREE, null, `${speciesId}_fallback_foot`, { color: initialColorHex || 0xffffff })
      : new THREE.MeshBasicMaterial({
          color: initialColorHex || 0xffffff,
          transparent: true,
          alphaTest: 0.001,
          side: THREE.FrontSide,
          depthTest: true,
          depthWrite: true,
          opacity: 1,
        });
    const sphereGeometry = generateBoxProjectedUvs(THREE, new THREE.SphereGeometry(radius, 16, 12));
    const sphere = new THREE.Mesh(sphereGeometry, material);
    sphere.scale.set(sphereScaleXZ, sphereScaleY, sphereScaleXZ);
    sphere.castShadow = true;
    sphere.receiveShadow = true;
    group.add(sphere);
    if (KENKARI_FAMILY.has(speciesId)) {
      const toeLength = radius * 2.2;
      const toeRadius = radius * 0.17;
      const toeGeometry = generateBoxProjectedUvs(THREE, new THREE.ConeGeometry(toeRadius, toeLength, 10));
      const sets = [{ z: radius * 0.18, facing: 0 }, { z: -radius * 0.18, facing: Math.PI }];
      for (const set of sets) {
        for (const side of [-1, 1]) {
          const toe = new THREE.Mesh(toeGeometry, material);
          // Cones point along +Y by default; lay them flat along local Z (the
          // gait's forward/back travel axis) and fan the pair outward.
          toe.rotation.x = Math.PI / 2;
          toe.rotation.z = set.facing + side * 0.42;
          toe.position.set(0, -radius + toeRadius * 0.6, set.z);
          toe.castShadow = true;
          toe.receiveShadow = true;
          group.add(toe);
        }
      }
    }
    group.userData.contactRadiusY = radius * sphereScaleY;
    group.userData.material = material;
    markOutline(group);
    return group;
  }

  // Full Character Scale's isolated lineup can display anatomy from the
  // opposite model-forward convention. Mirror only the Z of the *visual*
  // subtree, not the leg-root, hip, IK chain, or anatomical X handedness.
  // This must work for fallback feet now and asynchronously loaded GLBs later.
  function alignPreviewFootFacing(THREE, foot, reverseDepth) {
    if (!reverseDepth || !foot?.children?.length) return foot;
    const visual = new THREE.Group(); // Carries preview-only depth reversal without changing leg targets or gameplay feet.
    visual.name = 'full_scale_preview_foot_facing';
    for (const child of [...foot.children]) visual.add(child);
    visual.scale.z = -1; // Reverse forward/backward geometry, keep left/right and ankle roll exactly as authored.
    foot.add(visual);
    return foot;
  }

  const _glbSceneCache = new Map(); // glb path -> Promise<THREE.Object3D>

  function loaderForThree(THREE) {
    if (typeof THREE?.GLTFLoader === 'function') return Promise.resolve(new THREE.GLTFLoader());
    if (/\/tools\/animation-author\//.test(location.pathname)) {
      const configuredThreeUrl = window.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar?.threeModuleUrl || 'https://esm.sh/three@0.128.0'; // Keeps the author foot loader on its preview scene's exact Three.js version.
      const version = configuredThreeUrl.match(/three@([0-9.]+)/)?.[1] || '0.128.0';
      return import(`https://esm.sh/three@${version}/examples/jsm/loaders/GLTFLoader.js?deps=three@${version}`)
        .then(module => new module.GLTFLoader());
    }
    // Pages that load THREE as an ES module (Enemy Loadout Workshop, editors) expose the loader through their import map, exactly as the
    // hand attachments already resolve it; without this every such preview kept the primitive sphere feet instead of the species GLBs.
    return import('three/addons/loaders/GLTFLoader.js')
      .then(module => new module.GLTFLoader())
      .catch(() => { throw new Error('THREE.GLTFLoader is not available.'); });
  }

  function loadGlbScene(THREE, path) {
    const quality = window.GeometryQuality; // Loads selected baked foot GLBs without changing species rig positions.
    const key = resolveAssetPath(path) + '|geometry:' + (quality?.getTier?.() || 'original'); // Cached per quality tier.
    if (_glbSceneCache.has(key)) return _glbSceneCache.get(key);
    const load = requested => loaderForThree(THREE).then(loader => new Promise((resolve, reject) => {
      loader.load(resolveAssetPath(requested), gltf => resolve(gltf.scene), undefined, reject);
    }));
    const promise = (quality?.loadWithFallback ? quality.loadWithFallback(path, load) : load(path)).catch(error => {
      _glbSceneCache.delete(key);
      throw error;
    });
    _glbSceneCache.set(key, promise);
    return promise;
  }

  // Doubles the imported GLB after normalizing it to the species' procedural
  // foot contact diameter, matching the reference tool's
  // IMPORTED_FOOT_AUTOFIT_MULTIPLIER (the bundled feet are modeled small
  // relative to the procedural placeholder's contact radius).
  const IMPORTED_FOOT_AUTOFIT_MULTIPLIER = 2;

  // Builds one recolored, auto-fit clone of a species' configured foot GLB.
  // The bundled foot GLBs carry flat (untextured) per-material base colors
  // named "Mat 1"/"Mat 2" and no UVs at all — materialRoles maps those names
  // to a role ('body'/'bone') rather than assuming array order, since gltf
  // material array order isn't guaranteed to match the authored names (the
  // sloth and pachyderm GLBs actually store them in opposite order).
  async function buildGlbFoot(THREE, footConfig, options) {
    const { speciesId, targetHeight, surfaceForRole } = options;
    const scene = await loadGlbScene(THREE, footConfig.glb);
    const clone = scene.clone(true);
    const roles = footConfig.materialRoles || {};
    const sourceMaterials = new Set();
    clone.traverse(child => {
      if (!child.isMesh) return;
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      for (const material of materials) if (material) sourceMaterials.add(material);
    });
    const textureForMaterial = new Map();
    for (const material of sourceMaterials) {
      const role = roles[material.name] || 'body';
      const originalHex = material.color?.isColor ? `#${material.color.getHexString()}` : null;
      textureForMaterial.set(material, await surfaceForRole(role, originalHex));
    }
    const defaultTexture = await surfaceForRole('body');
    const remapped = new Map();
    clone.traverse(child => {
      if (!child.isMesh) return;
      child.castShadow = true;
      child.receiveShadow = true;
      if (child.geometry) child.geometry = generateBoxProjectedUvs(THREE, child.geometry.clone());
      const applyOne = material => {
        if (remapped.has(material)) return remapped.get(material);
        const role = roles[material.name] || 'body';
        const originalHex = material.color?.isColor ? `#${material.color.getHexString()}` : null;
        const texture = textureForMaterial.get(material) || defaultTexture;
        // See buildFallbackFoot's comment on unlit vs lit materials. Bone-role
        // claws/nails also mirror the hand material's double-sided behavior.
        const spritePngSurface = window.HobunjiSpritePngSurface || window.HobunjiPngPlaneUnlit;
        const side = role === 'bone' ? THREE.DoubleSide : THREE.FrontSide;
        const cloned = spritePngSurface?.makeMaterial
          ? spritePngSurface.makeMaterial(THREE, texture, material.name, { color: 0xffffff, side })
          : new THREE.MeshBasicMaterial({
              map: texture,
              color: 0xffffff,
              transparent: true,
              alphaTest: 0.001,
              side,
              depthTest: true,
              depthWrite: true,
              opacity: 1,
            });
        cloned.name = material.name;
        cloned.userData = { ...(cloned.userData || {}), hobunjiFootRole: role, hobunjiOriginalMaterialHex: originalHex };
        remapped.set(material, cloned);
        return cloned;
      };
      child.material = Array.isArray(child.material) ? child.material.map(applyOne) : applyOne(child.material);
    });
    clone.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(clone);
    const size = bounds.getSize(new THREE.Vector3());
    if (size.y > 0.000001 && targetHeight > 0) {
      clone.scale.multiplyScalar(targetHeight / size.y);
      clone.updateMatrixWorld(true);
    }
    const fitted = new THREE.Box3().setFromObject(clone);
    const center = fitted.getCenter(new THREE.Vector3());
    clone.position.x -= center.x;
    clone.position.z -= center.z;
    clone.position.y -= fitted.min.y; // sits the model's own bottom at local Y=0
    const group = new THREE.Group();
    group.add(clone);
    group.userData.contactRadiusY = 0;
    markOutline(group);
    // Seams where this foot's two materials meet (e.g. the sloth/pachyderm
    // bone-claw mesh touching the body-pad mesh) — game.js's furniture
    // material-ID outline pass, exposed via window.HobunjiOutlines since
    // this module is outside that closure. Marking the whole group tags
    // each mesh CHILD with its own unique ID independently (see that
    // function's own comment), so this only produces a seam where two
    // differently-tagged meshes actually touch — harmless (no seam drawn)
    // for the single-material feline foot, which has just one mesh.
    window.HobunjiOutlines?.markMaterialSeamId?.(group);
    return group;
  }

  const STANCE_FRACTION = 0.62;
  const STRIDE_REFERENCE_LEG_FRACTION = 0.30; // Legacy reference retained in diagnostics; live gait uses measured anatomical leg length directly.
  const MAX_STRIDE_LEG_RATIO = 1.8; // Limit both local two-bone IK and world-space half-stride to 90% of anatomical standing leg reach.

  // ── Debug leg-bone visualization ────────────────────────────────────
  // Same colored capsule-and-joint guides the furniture-avatar-author tool
  // draws over its own seated preview (makeSeatedBoneGuide et al.) — a
  // shared toggle so every avatar's leg chain (player and NPCs alike, since
  // they all attach() through here) shows/hides together. Guides are built
  // once per leg alongside the real hip/thigh/calf pivots and just ride
  // along for free; only their scale/visibility needs updating per frame,
  // done inline in applyLegChain/applySeatedPose right next to the pivot
  // transforms they mirror.
  let showLegBoneGuides = false;
  function makeBoneGuide(THREE, color) {
    const material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.62, depthTest: false, depthWrite: false });
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.015, 1, 8), material);
    mesh.renderOrder = 42;
    mesh.visible = false;
    mesh.frustumCulled = false;
    return mesh;
  }
  function makeJointGuide(THREE, color, radius) {
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 10, 8), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, depthTest: false, depthWrite: false }));
    mesh.renderOrder = 43;
    mesh.visible = false;
    mesh.frustumCulled = false;
    return mesh;
  }

  const legHandlesByScaleParent = new WeakMap(); // Object3D transform parent -> affected leg handles; used only when proportions change.
  function registerScaleHandle(handle) {
    const parents = []; // Cached ancestor membership supports O(depth) teardown on disposal.
    for (let parent = handle.group?.parent; parent; parent = parent.parent) {
      let handles = legHandlesByScaleParent.get(parent);
      if (!handles) { handles = new Set(); legHandlesByScaleParent.set(parent, handles); }
      handles.add(handle);
      parents.push(parent);
    }
    handle.scaleRegistrationParents = parents;
  }
  function unregisterScaleHandle(handle) {
    for (const parent of handle.scaleRegistrationParents || []) {
      const handles = legHandlesByScaleParent.get(parent);
      handles?.delete(handle);
      if (handles?.size === 0) legHandlesByScaleParent.delete(parent);
    }
    handle.scaleRegistrationParents = null;
  }
  function alignPortraitWithLegs(parent, handle) {
    if (!parent || !handle) return false;
    const desired = Number(handle.standingPosteriorY) - Number(handle.restPosteriorY); // Parent-local additional leg reach, with feet remaining at floor Y=0.
    if (!Number.isFinite(desired)) return false;
    let portrait = handle.portraitNode; // The portrait is a stable mesh per rig; caching avoids walking its entire hierarchy on every size edit.
    if (!portrait?.parent) {
      portrait = null;
      parent.traverse?.(node => {
        if (portrait || node === parent) return;
        if (node.userData?.neckRig?.available && node.position) portrait = node; // Never reposition the floor root that owns both feet.
      });
      handle.portraitNode = portrait;
    }
    if (!portrait) return false;
    portrait.userData ||= {};
    const previous = Number(portrait.userData.hobunjiLegLengthPortraitOffsetY) || 0; // Remembers our offset so unrelated action animations are not wiped on later slider updates.
    if (Math.abs(desired - previous) <= 1e-9) return true;
    let betweenY = 1; // Converts parent-floor-relative delta into the actual portrait parent's coordinates when wrappers carry a uniform species scale.
    for (let current = portrait.parent; current && current !== parent; current = current.parent) betweenY *= Number(current.scale?.y) || 1;
    portrait.position.y += (desired - previous) / (Math.abs(betweenY) > 1e-6 ? betweenY : 1);
    portrait.userData.hobunjiLegLengthPortraitOffsetY = desired;
    portrait.updateMatrix?.();
    return true;
  }
  function syncScaleForParent(parent, legRatio) {
    const handles = legHandlesByScaleParent.get(parent); // O(affected characters); never scan the town's other NPC rigs.
    if (!handles) return;
    for (const handle of handles) {
      handle.setLegLengthMultiplier(legRatio); // Live hip-to-foot adjustment preserves authored leg length.
      alignPortraitWithLegs(parent, handle); // Portrait tracks the matching hip contact point.
    }
  }

  // Attaches a procedural feet pair under `parent` (the avatar's own
  // floor-anchored root/playerMesh — NOT the billboard plane child, which
  // sits modelHeight/2 above it). Returns a handle with update()/dispose(),
  // or null if procedural feet are disabled or no species could be resolved.
  // options.profile (the same portrait profile passed to
  // NpcAvatarPreview.renderProfileToCanvas when building the avatar's own
  // texture) is optional but required for the real torso-width scan;
  // without it, feet fall back to a fixed fraction of modelWidth.
  // options.handAttachY (avatarGroup.userData.handAttachY from
  // png-plane-avatar.js, already in this same floor-anchored space) anchors
  // the invisible leg chain's hip pivot; without it the hip falls back to
  // modelHeight/2 (the sprite's own vertical center).
  function attach(THREE, parent, options = {}) {
    if (!THREE || !parent) return null;
    const c = cfg();
    if (c.enabled === false) return null;
    const speciesId = normalizeKey(options.speciesId);
    if (speciesId === 'omgurku') return null; // The Omgurku's Voorg-ass-derived quadruped lower rig owns all locomotion; never spawn humanoid feet.
    if (!speciesId) return null;
    const gender = normalizeGender(options.gender);
    const speciesGait = speciesId === 'longoran' ? window.HobunjiLongoranSpecies?.gaitFor?.(gender) || window.HobunjiLongoranSpecies?.gaitProfile : null; // Longoran use the existing Maskbound leg solver everywhere, including players and caravan NPCs.
    const authoredGait = options.gaitProfile?.style === 'maskbound-lurch' ? options.gaitProfile : speciesGait; // Explicit enemy/workshop gait wins over the species default.
    const gaitNumber = (value, fallback, min, max) => Number.isFinite(Number(value)) ? Math.max(min, Math.min(max, Number(value))) : fallback; // Validate serialized troop gait tuning against wild/invalid values.
    const lurch = authoredGait ? {
      dragSide: authoredGait.dragSide === 'right' ? 'right' : 'left',
      cadence: gaitNumber(authoredGait.cadence, 0.8, 0.4, 1.5),
      stance: gaitNumber(authoredGait.stance, 0.67, 0.52, 0.82),
      dragLift: gaitNumber(authoredGait.dragLift, 0.14, 0.01, 0.45),
      lurchDegrees: gaitNumber(authoredGait.lurchDegrees, 14, 0, 25),
    } : null; // Frozen per-avatar values drive only the walking branch of update; lunge/airborne/seated continue normally.
    const modelWidth = Number(options.modelWidth) || 0.9;
    const modelHeight = Number(options.modelHeight) || modelWidth;
    const fixedPosterior=Number.isFinite(options.posteriorYOverride); // Keep instance anatomy fixed even if a shared species-scale refresh runs later.
    const stanceDropMax=Number.isFinite(options.stanceDropMax)?Math.max(0,options.stanceDropMax):Infinity; // Instance-specific clearance prevents short exposed bodies sinking into terrain.
    const gaitReachLimit=Number.isFinite(options.gaitReachLimit)&&options.gaitReachLimit>0?options.gaitReachLimit:Infinity; // Optional short-legged gait cap, cached for the existing solver.
    const stanceWidthFraction = Number(c.stanceWidthFraction) || 0.16;
    const footHeightFraction = Number(c.footHeightFraction) || 0.11;
    const sizeBalanceMultiplier = Number(c.sizeBalanceMultiplier) > 0 ? Number(c.sizeBalanceMultiplier) : 1; // Enlarges every fallback/imported foot toward the shared hand/foot midpoint.
    // footScale is an authored per-species/gender multiplier
    // (proceduralFeet.footScale) on top of this base formula — defaults to
    // 1 (formula unchanged) for any species/gender without an authored
    // entry.
    const initialFootScale = footScaleMultiplierForSpecies(speciesId, gender); // Original species multiplier, retained so later slider updates never compound scale.
    let ageFootScale = 1; // Preview age factor is composed with the independent adult foot size and sole contact.
    let footSizeScale = initialFootScale; // Current multiplier used by fallback feet and any asynchronously arriving GLB.
    const limbModelHeight = Number(options.limbModelHeight ?? options.drunkBodyRoot?.userData?.limbModelHeight) || modelHeight; // Geometry fit only; posture and IK still use body dimensions.
    const radius = limbModelHeight * footHeightFraction * 0.5 * initialFootScale * sizeBalanceMultiplier;
    const isKenkariFamily = KENKARI_FAMILY.has(speciesId);
    const sphereScaleXZ = isKenkariFamily ? 0.6 : 1;
    const sphereScaleY = isKenkariFamily ? 1 : 0.75;
    const referenceHex = referenceHexForSpecies(speciesId);
    const initialColorHex = resolveFlatColorHex(
      isKenkariFamily ? { hex: c.keratinColorHex || '#44484D' } : bodyColorDescriptor(options.bodyColors),
      referenceHex
    );

    const root = new THREE.Group();
    root.name = `${options.name || 'avatar'}_procedural_feet`;

    const restPosteriorY = Number.isFinite(options.posteriorYOverride)?options.posteriorYOverride:posteriorYForSpecies(speciesId, gender, modelHeight, Number(options.handAttachY)); // Authored original hip height, in the parent/foot-root's floor-relative frame.
    let posteriorY = restPosteriorY; // Live hip height, lengthened independently of the portrait and never used to scale a foot mesh.
    let legLengthMultiplier = 1; // Relative to portrait Y scale, so old rigScaleY still scales portrait and legs together.
    const posteriorX = posteriorXForSpecies(speciesId, gender); // Used to recenter the legs and to locate the seated surface in this avatar-local frame.
    // Hunched characters (js/character-spine.js) plant their feet farther apart and take longer strides to carry the stooped upper body. Fixed per avatar.
    const spineGait = window.HobunjiCharacterSpine?.resolve({ speciesId, gender, spine: options.spine, profile: options.profile }) || null; // The legs also inherit species hunch, not only explicit per-enemy spine.
    const spineStance = spineGait?.stanceScale > 1 ? spineGait.stanceScale : 1;
    const spineStride = spineGait?.strideScale > 1 ? spineGait.strideScale : 1;
    const portraitGuides = options.portraitRig ? window.HobunjiCharacterSpine?.makeBoneGuides?.(THREE, options.portraitRig) || null : null; // Spine/neck guides on the portrait skin share this solver's "show bones" toggle.
    const initialIdleLeftX = -stanceWidthFraction * modelWidth * 0.5 * spineStance;
    const initialIdleRightX = stanceWidthFraction * modelWidth * 0.5 * spineStance;

    // Invisible hip -> thigh -> calf chain per leg (see docs/js/leg-bones.js)
    // — each leg gets its OWN hip anchor, at that leg's own idle stance X
    // (not the avatar's centerline) and the shared posterior height, so an
    // unauthored leg hangs straight down from directly above where its foot
    // actually rests rather than converging both legs toward the center.
    // Thigh/calf carry no geometry of their own; the foot mesh (built below)
    // is reparented onto the calf once it exists.
    function buildLegChain(sideName, hipX) {
      const hip = new THREE.Group();
      hip.name = `${sideName}_hip`;
      hip.position.set(hipX, posteriorY, 0);
      root.add(hip);
      const thigh = new THREE.Group();
      thigh.name = `${sideName}_thigh`;
      const calf = new THREE.Group();
      calf.name = `${sideName}_calf`;
      thigh.add(calf);
      hip.add(thigh);
      const hipGuide = makeJointGuide(THREE, 0xffd98f, 0.021);
      hip.add(hipGuide);
      const thighGuide = makeBoneGuide(THREE, 0x18e7ef);
      thigh.add(thighGuide);
      const kneeGuide = makeJointGuide(THREE, 0xffd39a, 0.022);
      calf.add(kneeGuide);
      const calfGuide = makeBoneGuide(THREE, 0xff00a9);
      calf.add(calfGuide);
      return { hip, thigh, calf, hipGuide, thighGuide, kneeGuide, calfGuide };
    }
    const legChains = {
      left: buildLegChain('left', initialIdleLeftX),
      right: buildLegChain('right', initialIdleRightX),
    };

    // One authored bend per species+gender applied to both legs, mirrored
    // laterally (x) between left/right — see legBendForSpecies.
    const bendBase = legBendForSpecies(speciesId, gender);
    const legBend = { left: { x: bendBase.x, z: bendBase.z }, right: { x: -bendBase.x, z: bendBase.z } };

    const state = {
      anatomyRevision: 0, // Rare GLB/torso-scan completion invalidates action-start anatomy without rescanning it every frame.
      runLean: 0, // Current forward body pitch consumed by player/enemy render composition.
      runBlend: 0, // Blends combat running into the existing walking gait.
      motionMode: 'idle', // Reported by the existing mobile leg diagnostics.
      kickStart: null, // Entry pose captured once per kick; the combat clock owns each subsequent sample.
      kickBodyRotation: null, // Shared portrait-local pitch/yaw/roll sample; consumed by the render-only body composers.
      kickHipsRotated: false, // Active only while the kick owns the anatomical hip anchors.
      lungeActive: false, // Retains planted foot anchors until the lunge finishes.
      lungeFeet: null, // Allocated once below, reused by grounded lunge footwork.
      phase: 0,
      gaitStyle: lurch ? 'maskbound-lurch' : 'normal', // Visible in the existing mobile standing-pose debug snapshot.
      gaitStrength: 0,
      left: null,
      right: null,
      leftContactY: radius * sphereScaleY,
      rightContactY: radius * sphereScaleY,
      idleLeftX: initialIdleLeftX,
      idleRightX: initialIdleRightX,
      // Live foot targets, in root-local space (the same frame the old code
      // wrote directly onto mesh.position in) — the thigh/calf chain is
      // solved from each leg's own hip -> this point every time it changes.
      leftTarget: new THREE.Vector3(initialIdleLeftX, radius * sphereScaleY, 0),
      rightTarget: new THREE.Vector3(initialIdleRightX, radius * sphereScaleY, 0),
      leftRoll: 0,
      rightRoll: 0,
      // Retained for getStandingPoseDebug() so gait scaling can be checked in-game/mobile without devtools.
      gaitLegLength: 0,
      bodyScaleX: 1, bodyScaleY: 1, extremityYRatio: 1, extremityXRatio: 1, // Cached body compensation for gait, soles, and cuff width.
      gaitFullStride: 0,
      gaitStrideLength: 0,
      gaitCadenceHz: 0,
      wasGaiting: false,
      hoverEnabled: false, // Dedicated airborne locomotion mode used by hovering humanoids such as Harlyao Liches.
      hoverPhase: 0, // Slow continuous phase drives loose left/right dangling asymmetry without depending on walking speed.
      hoverStrength: 0, // Damped 0→1 blend prevents feet snapping between planted gait and the airborne pose.
      stanceDropTarget: 0, // Requested hip lowering (root-local units) from a weapon stance; ignored while seated/suppressed/airborne.
      stanceDropLimitFraction: 0.55, // Default stance cap; paired kisses may temporarily deepen this to a physically grounded kneel.
      stanceSplitBias: 0.35, // -1..1: which foot leads under a sunk stance (+1 = the right/+X foot forward, -1 = the left); fed from body yaw so the leg on the side away from the turn steps forward.
      stanceYawRad: 0, // The body's twist under the stance; the leading leg counter-rotates about its hip by this so its foot points forward.
      splitZ: { left: 0, right: 0 }, // Forward(+)/back(-) foot offsets currently applied, in root-local units.
      pantsFootOcclusion: null, // Ready garment bound to this rig only.
      footDepthPush: 0, // World distance the feet are drawn farther from the camera (set by the worn pants, see installFootDepthPush).
      stanceDropAllowed: true, // Set every update(): false while seated/suppressed/airborne/hovering, so a sink request cannot override those poses.
      stanceDrop: 0, // Damped hip lowering actually applied: the hips sink while the feet stay planted, so the knees fold instead of the legs shortening.
      disposed: false,
    };

    let externalFootTargets = null; // Optional per-foot world coordinates, owned by a grapple/mount/cutscene until cleared.
    let externalFootExtendedReach = false; // Opt-in: Headtaker feet must reach the real portrait surface; other users retain fixed walking limb length.
    let externalFootDeepFold = false; // Opt-in: petite partners fold knees around a spouse posterior without changing regular grounded gait.

    const motionScratch = new THREE.Vector3(); // Reused for world/local foot placement during lunges.
    const motionDirection = new THREE.Vector3(); // World-space lunge heading, independent of billboard rotation.
    state.lungeFeet = ['left', 'right'].map(side => ({
      side, anchor: new THREE.Vector3(), start: new THREE.Vector3(), end: new THREE.Vector3(),
      stepping: false, progress: 0,
    })); // Each foot retains its own ground contact and swing trajectory.

    function beginLunge(directionX, directionZ) {
      root.updateWorldMatrix(true, true);
      motionDirection.set(Number(directionX) || 0, 0, Number(directionZ) || 0);
      if (motionDirection.lengthSq() < 0.000001) motionDirection.set(0, 0, 1).transformDirection(root.matrixWorld);
      motionDirection.normalize();
      for (const foot of state.lungeFeet) {
        if (state[foot.side]?.getWorldPosition) state[foot.side].getWorldPosition(foot.anchor);
        else root.localToWorld(foot.anchor.copy(state[`${foot.side}Target`]));
        foot.stepping = false;
        foot.progress = 0;
      }
      // The foot already farther along the travel direction becomes the lead foot.
      const left = state.lungeFeet[0], right = state.lungeFeet[1]; // Compared in world space even while strafing or turning.
      state.lungeLead = left.anchor.dot(motionDirection) >= right.anchor.dot(motionDirection) ? left : right;
      state.lungeActive = true;
    }

    function applyLungeFootwork(dt) {
      root.updateWorldMatrix(true, false);
      const length = standingLegLength(); // Sets reach, step height, and recovery thresholds from anatomy.
      for (const foot of state.lungeFeet) {
        const side = foot.side, idleX = side === 'left' ? state.idleLeftX : state.idleRightX; // Keeps each foot on its own side.
        const contactY = side === 'left' ? state.leftContactY : state.rightContactY; // Retains the authored sole height.
        motionScratch.copy(foot.anchor);
        root.worldToLocal(motionScratch);
        const maxReach = Math.max(0.001, posteriorY - contactY) * 0.65; // Caps horizontal lunge reach using this leg's anatomy, in root-local units.
        const otherFoot = state.lungeFeet[foot === state.lungeFeet[0] ? 1 : 0]; // Keeps one supporting foot grounded while the other swings.
        if (!foot.stepping && !otherFoot.stepping && (foot === state.lungeLead || Math.hypot(motionScratch.x - idleX, motionScratch.z) > maxReach)) {
          foot.start.copy(foot.anchor);
          foot.end.set(idleX, contactY, 0);
          root.localToWorld(foot.end).addScaledVector(motionDirection, length * 0.55);
          foot.stepping = true;
          foot.progress = 0;
          if (foot === state.lungeLead) state.lungeLead = null;
        }
        if (!foot.stepping) {
          motionScratch.set(idleX, contactY, 0);
          root.localToWorld(motionScratch);
          foot.anchor.y = damp(foot.anchor.y, motionScratch.y, 18, dt); // Plants an initially swinging support foot instead of leaving it hovering throughout the lunge.
        }
        if (foot.stepping) {
          foot.progress = Math.min(1, foot.progress + dt / 0.16);
          const t = foot.progress, eased = t * t * (3 - 2 * t); // Smooth toe-off and landing without teleporting the starting foot.
          foot.anchor.copy(foot.start).lerp(foot.end, eased);
          foot.anchor.y += Math.sin(t * Math.PI) * length * 0.22;
          if (t >= 1) foot.stepping = false;
        }
        motionScratch.copy(foot.anchor);
        root.worldToLocal(motionScratch);
        const reach = Math.hypot(motionScratch.x - idleX, motionScratch.z); // Measures support and swing targets after all step interpolation.
        if (reach > maxReach) {
          motionScratch.x = idleX + (motionScratch.x - idleX) * maxReach / reach;
          motionScratch.z *= maxReach / reach;
          state[`${side}Target`].copy(motionScratch);
          root.localToWorld(motionScratch);
          const slideX = motionScratch.x - foot.anchor.x, slideY = motionScratch.y - foot.anchor.y, slideZ = motionScratch.z - foot.anchor.z; // Carries the retained trajectory with the bounded contact, including rotated/scaled roots.
          foot.anchor.copy(motionScratch);
          foot.start.x += slideX; foot.start.y += slideY; foot.start.z += slideZ;
          foot.end.x += slideX; foot.end.y += slideY; foot.end.z += slideZ;
        } else {
          state[`${side}Target`].copy(motionScratch);
        }
        state[`${side}Roll`] = foot.stepping ? -Math.sin(foot.progress * Math.PI) * 0.22 : 0;
        applyLegChain(side);
      }
    }

    // Keeps a leg's hip anchor's X pinned to its own idle stance X (the torso
    // scan below can correct idleLeftX/idleRightX after this leg's hip was
    // already built from the rough fixed-fraction guess).
    function syncHipX(side) {
      if (state.kickHipsRotated) setKickHipAnchors(state.kickBodyRotation);
      else legChains[side].hip.position.x = side === 'left' ? state.idleLeftX : state.idleRightX;
    }

    function standingLegLength() {
      const leftLength = Math.max(0.001, posteriorY - state.leftContactY); // Uses the resized hip-to-ankle span, not the unmodified portrait height.
      const rightLength = Math.max(0.001, posteriorY - state.rightContactY); // Rechecks sole contact height after asynchronous foot/GLB replacement.
      return (leftLength + rightLength) * 0.5;
    }

    function setLegLengthMultiplier(multiplier, contactChanged = false) {
      if (state.disposed) return posteriorY;
      const raw = Number(multiplier); // Ratio of authored leg length to portrait Y, both in canonical world-size units.
      const next = fixedPosterior ? 1 : Number.isFinite(raw) && raw > 0 ? Math.max(.025, Math.min(40, raw)) : 1;
      if (!contactChanged && Math.abs(next - legLengthMultiplier) <= 1e-9) return posteriorY; // Width/head/age changes must not re-solve both bones or rebuild pants.
      legLengthMultiplier = next;
      const contact = (state.leftContactY + state.rightContactY) * .5; // Feet remain planted: leg growth moves the hip, not the shoe geometry.
      posteriorY = contact + (restPosteriorY - contact) * legLengthMultiplier;
      if (state.kickHipsRotated) setKickHipAnchors(state.kickBodyRotation);
      for (const side of ['left', 'right']) {
        if (!state.kickHipsRotated) legChains[side].hip.position.y = posteriorY;
        if (state[side]) applyLegChain(side); // Contact changes still re-solve the real joints once.
      }
      state.anatomyRevision++; // Pants cuff bindings refresh only when hip proportion or sole contact actually changes.
      return posteriorY;
    }

    function setFootScaleMultiplier(multiplier, meshChanged = false) {
      if (state.disposed) return footSizeScale;
      const raw = Number(multiplier); // Independent hand/foot authored setting; zero and non-finite values are rejected.
      const next = Number.isFinite(raw) && raw > 0 ? Math.max(.1, Math.min(4, raw)) : initialFootScale;
      if (!meshChanged && Math.abs(next - footSizeScale) <= 1e-9) return footSizeScale; // Repeated identical slider inputs need no foot transforms or leg IK.
      footSizeScale = next;
      const relative = footSizeScale / initialFootScale * ageFootScale; // Relative to the foot geometry's original shipped multiplier.
      for (const side of ['left', 'right']) {
        const foot = state[side];
        if (!foot) continue;
        const base = foot.userData.hobunjiFootScaleBase ||= {
          x: foot.scale.x, y: foot.scale.y, z: foot.scale.z,
          contactRadiusY: Number(foot.userData.contactRadiusY) || 0,
        }; // Preserves GLB handedness, sole height and existing generated fallback dimensions across repeat edits.
        foot.scale.set(base.x * relative, base.y * relative, base.z * relative); // Uniform size only; leg length and contact direction are separate.
        foot.userData.contactRadiusY = base.contactRadiusY * relative;
        const key = side === 'left' ? 'leftContactY' : 'rightContactY';
        const resizedContact = foot.userData.contactRadiusY * state.extremityYRatio;
        state[`${side}Target`].y += resizedContact - state[key]; // Do not reset the current stride/pose when sizing an idle or walking foot.
        state[key] = resizedContact;
      }
      setLegLengthMultiplier(legLengthMultiplier, true); // Sole contact changed even if the leg-size slider did not; refresh IK once.
      return footSizeScale;
    }

    function setAgeFootScaleMultiplier(multiplier, bodyRatio = 1) {
      const raw = Number(multiplier); // Separate authoring stage; never overwrite the authored adult size.
      const authored = Number.isFinite(raw) && raw > 0 ? Math.max(.01, Math.min(20, raw)) : 1;
      const next = authored * (Number.isFinite(bodyRatio) && bodyRatio > 0 ? bodyRatio : 1); // Editor correction from the preview body mean to the gameplay stage height.
      if (state.disposed || Math.abs(next - ageFootScale) <= 1e-9) return ageFootScale;
      ageFootScale = next;
      setFootScaleMultiplier(footSizeScale, true); // Reuse the sole-contact/IK owner and the original per-mesh baseline.
      return ageFootScale;
    }

    // Solves the leg chain for `side` ('left'/'right') from that leg's own
    // hip to the side's current target and applies the result to its
    // thigh/calf Object3Ds and its foot mesh (whichever is currently
    // attached — fallback or GLB), so the foot mesh's own local
    // position/rotation is always just (0, -calfLength, 0) plus the roll
    // lean: every other component of where the foot actually ends up in the
    // world comes from the chain's transforms, not from the mesh itself.
    function applyBoneGuideTransforms(chain, thighLength, calfLength) {
      chain.hipGuide.visible = showLegBoneGuides;
      chain.thighGuide.visible = showLegBoneGuides;
      chain.kneeGuide.visible = showLegBoneGuides;
      chain.calfGuide.visible = showLegBoneGuides;
      if (!showLegBoneGuides) return;
      chain.thighGuide.scale.set(1, thighLength, 1);
      chain.thighGuide.position.y = -thighLength * 0.5;
      chain.calfGuide.scale.set(1, calfLength, 1);
      chain.calfGuide.position.y = -calfLength * 0.5;
    }

    const groundedSolveTarget = new THREE.Vector3(); // Reused corrected ankle target; the gait phase and uncorrected swing lift remain untouched.
    function usesFloorContact() {
      return state.motionMode === 'idle' || state.motionMode === 'walk' || state.motionMode === 'run'
        || state.motionMode === 'maskbound-lurch' || state.motionMode === 'lunge' || state.motionMode === 'kick';
    }

    const footLevel = new THREE.Quaternion(), footRoll = new THREE.Quaternion(), footAxisX = new THREE.Vector3(1, 0, 0); // Scratch for levelling and restoring feet to their complete neutral orientation.
    function applyFootRollOnly(mesh, roll) {
      mesh.quaternion.setFromAxisAngle(footAxisX, roll); // Never inherit a stale yaw/half-turn from a previous climbing, paired or recorded pose.
    }
    function prepareLegSolve(side = null) {
      const compositor = window.ActorRigCompositor; // Recover canonical, unmodified IK input before a new incremental seated/hover/walk solve.
      if (!compositor?.restoreSolvedBase) return;
      if (!side) compositor.restoreSolvedBase(root, 'position'); // Remove last frame's named vertical leg-group offsets before stance easing.
      const count = side ? 1 : 2; // A recorded leg can update independently while the other still holds its authored sample.
      for (let i = 0; i < count; i++) {
        const name = side || (i === 0 ? 'left' : 'right'); // Stable anatomical side with no per-frame sides-array allocation.
        const chain = legChains[name], foot = state[name];
        if (!chain || !foot) continue;
        for (const joint of [chain.hip, chain.thigh, chain.calf, foot]) {
          compositor.restoreSolvedBase(joint, 'position');
          compositor.restoreSolvedBase(joint, 'quaternion');
        }
      }
    }

    function publishSolvedLegPose(side = null) {
      const compositor = window.ActorRigCompositor; // One shared registry receives real IK baselines before named additive effects.
      if (!compositor?.setSolvedBase) return;
      const sides = side ? [side] : ['left', 'right']; // Recorded clips publish a leg at a time; normal gait publishes both.
      if (!side) compositor.setSolvedBase(root, 'position', root.position); // Absolute stance hip-drop baseline.
      for (const name of sides) {
        const chain = legChains[name], foot = state[name]; // Existing rig joints, no secondary animation skeleton.
        if (!chain || !foot) continue;
        for (const joint of [chain.hip, chain.thigh, chain.calf, foot]) {
          compositor.setSolvedBase(joint, 'position', joint.position);
          compositor.setSolvedBase(joint, 'quaternion', joint.quaternion);
        }
      }
    }

    let kickHipFrame = null; // Lazy scratch; ordinary gait never pays for kick pelvis math.
    function setKickHipAnchors(rotation) {
      if (!rotation && !state.kickHipsRotated) return;
      const centerY = posteriorY - state.stanceDrop; // Exactly the posterior pivot used by the portrait compositors.
      if (rotation) {
        const q = kickHipFrame ||= { rotation: new THREE.Quaternion(), inverse: new THREE.Quaternion(), euler: new THREE.Euler(0,0,0,'YXZ'), offset: new THREE.Vector3() };
        q.rotation.setFromEuler(q.euler.set(rotation.pitch, rotation.yaw, rotation.roll,'YXZ'));
        for (const side of ['left','right']) {
          const hip = legChains[side].hip;
          q.offset.set(side === 'left' ? state.idleLeftX : state.idleRightX,0,0).applyQuaternion(q.rotation);
          hip.position.set(q.offset.x, centerY + q.offset.y, q.offset.z);
          hip.quaternion.copy(q.rotation); // Both the hip socket and its axes follow the portrait.
        }
        state.kickHipsRotated = true;
      } else {
        for (const side of ['left','right']) {
          const hip = legChains[side].hip;
          hip.position.set(side === 'left' ? state.idleLeftX : state.idleRightX,centerY,0);
          hip.quaternion.setFromAxisAngle(footAxisX,0);
        }
        state.kickHipsRotated = false;
        syncHipYaw(); // Restore normal stance ownership, never leave a kick roll on a walking hip.
      }
    }

    const kickShinNeutral = new THREE.Quaternion(); // The modeled neutral foot attachment relative to its calf.
    function kickShinFollow(side, target = state[`${side}Target`]) {
      if (state.motionMode !== 'kick' || state.kickStart?.side !== side || !target) return 0;
      const contactY = state[`${side}ContactY`];
      const length = Math.max(.001, posteriorY - contactY);
      return smoothstep01((target.y - contactY) / (length * .12)); // Blend off floor-leveling over the first 12% of leg length; reverse on landing.
    }
    const kickVerticalPole = { x: 0, y: 1, z: 0 }; // Alternate knee bend when the striking ankle is directly forward/backward.
    function applyLegChain(side) {
      const mesh = state[side];
      const chain = legChains[side];
      const target = state[`${side}Target`];
      if (!mesh || !chain || !target || !window.LegBones) return;
      const support = mesh.userData.groundSupportBox; // Construction-time sole envelope; absent for geometry-free test rigs.
      const grounded = usesFloorContact() && !externalFootTargets && !state.hoverEnabled && !!support;
      const followsShin = kickShinFollow(side, target); // Actual ankle height, including dragged endpoints.
      const lift = grounded ? rolledSoleOffset(support, mesh.scale, state[`${side}Roll`], state.extremityYRatio) * (1 - followsShin) : 0;
      mesh.userData.groundSoleOffsetY = lift; // Existing mobile diagnostics report the additional support height.
      const contactY = state[`${side}ContactY`]; // Neutral support height in the same frame as the gait target.
      const solvedY = grounded ? Math.max(contactY, target.y) + lift : target.y; // A landing, resized foot or lunge onto raised ground may retain a stale below-floor target.
      const solveTarget = solvedY === target.y ? target : groundedSolveTarget.copy(target); // Do not accumulate corrections into animation state.
      solveTarget.y = solvedY;
      const bend = legBend[side];
      const bendWeight = state.motionMode === 'kick' && state.kickStart?.side === side ? 1 - state.kickStart.strikeWeight : 1; // Remove authored knee bend at full kick extension, then restore it during recovery.
      const kickDz = solveTarget.z - chain.hip.position.z; // Detect the singular forward-pole direction for kick IK.
      const kickPole = state.motionMode === 'kick' && Math.hypot(solveTarget.x - chain.hip.position.x, solveTarget.y - chain.hip.position.y) < Math.abs(kickDz) * 1e-4 ? kickVerticalPole : null;
      const solved = window.LegBones.solveTwoBoneLeg(THREE, {
        hip: chain.hip.position, foot: solveTarget, bendDegX: bend.x * bendWeight, bendDegZ: bend.z * bendWeight, foldForward: kickPole,
        foldMaxLength: state.motionMode === 'kick' ? Math.max(0.001, posteriorY - contactY) : state.lungeActive ? standingLegLength() : state.gaitStrideLength > 0.001 ? (standingLegLength() + Math.hypot(standingLegLength(), state.gaitStrideLength * 0.5)) * 0.5 : state.stanceDrop > 0.0001 ? standingLegLength() : 0, // Legs just straighten (and slightly extend) at the extremes of a stride; the knees fold forward in between. A lowered stance keeps the full bone length and bends the knees.
      });
      // IK solves in the stationary leg-root frame. Convert only the thigh
      // into the rotated hip's local frame; the calf is already thigh-local.
      if (state.kickHipsRotated) chain.thigh.quaternion.copy(kickHipFrame.inverse.copy(chain.hip.quaternion).invert().multiply(solved.thighQuaternion));
      else chain.thigh.quaternion.copy(solved.thighQuaternion);
      chain.calf.position.set(0, -solved.thighLength, 0);
      chain.calf.quaternion.copy(solved.calfLocalQuaternion);
      chain.calf.userData.hobunjiCalfLength = solved.calfLength; // Lets the Pants rig place the ankle: calf origin + calf-down * calfLength.
      mesh.position.set(0, -solved.calfLength, 0);
      if (followsShin >= 1) {
        mesh.quaternion.copy(kickShinNeutral); // Inherit the actual calf quaternion on all three axes.
      } else if (grounded || state.stanceDrop > 1e-4 || followsShin > 0) {
        // Ground contacts retain their roll and sole leveling. Lift/landing blends into/out of the shin frame.
        footLevel.copy(solved.thighQuaternion).multiply(solved.calfLocalQuaternion).invert();
        mesh.quaternion.copy(footLevel).multiply(footRoll.setFromAxisAngle(footAxisX, state[`${side}Roll`]));
        if (followsShin > 0) mesh.quaternion.slerp(kickShinNeutral, followsShin);
      } else {
        applyFootRollOnly(mesh, state[`${side}Roll`]);
      }
      applyBoneGuideTransforms(chain, solved.thighLength, solved.calfLength);
    }

    // Weapon-stance sink. The body (portrait, hands, tool) is lowered by `state.stanceDrop` by whoever owns the body transform
    // (PlayerBodyTransformComposer in game, the attack editor's body root); this keeps the soles where they were. The leg group is
    // raised by the same amount in the body's frame and the hips drop with the body, so in body space the hips stay put while the
    // feet are lifted toward them: applyLegChain's fixed-length fold then bends the knees instead of shortening the legs. Raising
    // the group (rather than counter-moving it at render time) keeps everything skinned to these joints, i.e. the pants, in the same frame.
    function applyStanceDrop(drop) {
      const clamped = Math.max(0, Math.min(drop, stanceDropMax, standingLegLength() * state.stanceDropLimitFraction)); // Normal stances cap at 55%; an explicit paired kneel may bend deeper.
      if (Math.abs(clamped - state.stanceDrop) < 1e-6 && Math.abs(root.position.y - clamped) < 1e-6) return;
      state.stanceDrop = clamped;
      root.position.y = clamped;
      legChains.left.hip.position.y = legChains.right.hip.position.y = posteriorY - clamped;
      applyStanceSplit();
    }

    // The sunk stance separates the legs into a front and a back leg: the stance widens with the sink (splitPerSink units of foot travel per unit
    // of sink) but never past the point where the hip-to-foot distance would exceed the bone length, so the fold still bends rather than stretches.
    // The offsets are added to the foot targets directly so they take effect immediately (the editor ticks with dt 0); applyPose keeps them in the gait target.
    // The leading leg swings about its hip (Y) against the body's twist, so its foot lands and points along the actor's forward direction instead
    // of being dragged round with the torso (up to ±90° of body yaw, beyond which it turns with the body); the trailing leg always turns with the body. Skipped while lunging (lunge footwork solves in world space).
    const HIP_YAW_FOLLOW_LIMIT = Math.PI / 2;
    function syncHipYaw() {
      const active = state.stanceDropAllowed && !state.lungeActive && state.stanceDrop > 1e-6;
      const ramp = active ? Math.min(1, state.stanceDrop / Math.max(1e-6, modelHeight * 0.01)) : 0; // Fades in with the sink so standing legs never twist.
      const lead = { left: Math.max(0, -state.stanceSplitBias), right: Math.max(0, state.stanceSplitBias) };
      const counter = Math.max(-HIP_YAW_FOLLOW_LIMIT, Math.min(HIP_YAW_FOLLOW_LIMIT, state.stanceYawRad)); // Past ±90° of body yaw the leading leg stops countering and turns with the rest of the body.
      for (const side of ['left', 'right']) legChains[side].hip.rotation.y = -counter * lead[side] * ramp;
    }

    function applyStanceSplit() {
      const length = standingLegLength(), drop = state.stanceDrop;
      const reach = Math.sqrt(Math.max(0, length * length - (length - drop) * (length - drop))) * 0.97;
      const magnitude = Math.min(drop * (Number(cfg().stanceDrop?.splitPerSink) >= 0 ? Number(cfg().stanceDrop.splitPerSink) : 1.5), reach);
      const next = { left: -state.stanceSplitBias * magnitude, right: state.stanceSplitBias * magnitude };
      for (const side of ['left', 'right']) {
        state[`${side}Target`].z += next[side] - state.splitZ[side];
        state.splitZ[side] = next[side];
      }
      syncHipYaw();
      applyLegChain('left');
      applyLegChain('right');
    }

    // Sets a leg's target straight to its idle stance (no damping — used
    // both for the very first pose and whenever the foot mesh itself is
    // swapped out, matching the previous placeIdle's snap-to-idle behavior)
    // and immediately re-solves the chain so the new mesh doesn't render at
    // the chain's stale/default pose for a frame.
    function placeIdleTarget(side, contactY) {
      const idleX = side === 'left' ? state.idleLeftX : state.idleRightX;
      state[`${side}Target`].set(idleX, contactY, state.splitZ[side]);
      state[`${side}Roll`] = 0;
      applyLegChain(side);
    }

    const surfaceForRole = makeSurfaceRoleResolver(THREE, speciesId, options.bodyColors);
    const partScale = window.HobunjiCharacterRigScale; // Shared authored axes for geometry and the fallback foot's contact radius.
    const footAxes = () => partScale?.partScaleAxesFor?.(speciesId, gender, 'foot');
    // Move the foot farther from the camera during its draw so pants retain their depth ordering.
    const pushCamera = new THREE.Vector3(); // Shared scratch camera position for the temporary depth offset.
    const rootScaleY = () => { const e = root.matrixWorld.elements; return Math.hypot(e[4], e[5], e[6]) || 1; }; // World size of one root-local unit.
    function installFootDepthPush(foot) {
      foot.traverse(mesh => {
        if (!mesh.isMesh || mesh.userData.hobunjiFootDepthPush) return;
        const saved = mesh.userData.hobunjiFootDepthPush = new Float32Array(16);
        const before = mesh.onBeforeRender, after = mesh.onAfterRender;
        let pushed = false, masked = false; // Separate mask cleanup from legacy matrix bias.
        mesh.onBeforeRender = function footDepthPushBefore(renderer, scene, camera, ...rest) {
          before.call(this, renderer, scene, camera, ...rest);
          pushed = false;
          foot.userData.groundDepthFactor = 1; // Clear old diagnostic values when no bias is applied this draw.
          masked = false;
          if (!(externalFootTargets && externalFootExtendedReach) && state.pantsFootOcclusion && window.PantsGarmentRenderer?.beginFootOcclusion?.(THREE,state.pantsFootOcclusion,renderer,scene,camera,this,rest[1])) { masked=true; return; }
          if (!(state.footDepthPush > 0) || !camera?.isPerspectiveCamera || (externalFootTargets && externalFootExtendedReach)) return; // Exact-contact grapple soles must NOT be pushed behind the victim's opaque portrait by the normal pants-depth overlay.
          const e = this.matrixWorld.elements;
          pushCamera.setFromMatrixPosition(camera.matrixWorld);
          const fe = foot.matrixWorld.elements; // One shared projection factor for every material/submesh of this shoe.
          const dx = fe[12] - pushCamera.x, dy = fe[13] - pushCamera.y, dz = fe[14] - pushCamera.z;
          const distance = Math.hypot(dx, dy, dz);
          if (distance < 1e-3) return;
          // The base push covers how far a foot bulges past the portrait plane; the feet also sit fore/aft of that plane (stance split, stride), so the
          // push grows with their displacement and pants cover the feet from the back as well as the front.
          const fore = Math.max(Math.abs(state.leftTarget.z), Math.abs(state.rightTarget.z)) * rootScaleY();
          let k = 1 + (state.footDepthPush + fore) / distance;
          const support = foot.userData.groundSupportBox; // Cached envelope already includes claws and imported GLB geometry.
          if (support && usesFloorContact() && !externalFootTargets && !state.hoverEnabled) {
            const bottom = transformedFootBottomY(support, fe); // Actual world-scale foot depth, including authored/age axes.
            k = groundSafeDepthFactor(k, pushCamera.y, bottom, root.matrixWorld.elements[13]);
          }
          foot.userData.groundDepthFactor = k; // Mobile parity probe; 1 means no camera-relative depth displacement.
          if (k <= 1 + 1e-9) return;
          for (let i = 0; i < 16; i++) saved[i] = e[i];
          for (let column = 0; column < 12; column += 4) {
            e[column] *= k; e[column + 1] *= k; e[column + 2] *= k;
          }
          e[12] = pushCamera.x + (e[12] - pushCamera.x) * k;
          e[13] = pushCamera.y + (e[13] - pushCamera.y) * k;
          e[14] = pushCamera.z + (e[14] - pushCamera.z) * k;
          pushed = true;
        };
        // Scaling uniformly around a perspective camera changes depth but
        // leaves every projected screen pixel unchanged; orthographic cameras
        // bypass this hook entirely. Safe only when no earlier custom draw
        // hook can modify geometry or the transform first. Shell x-ray batching
        // can therefore project this foot exactly like an unpushed 3D mesh.
        mesh.onBeforeRender.__hobunjiScreenSpaceInvariantDepthPush =
          !before || before === THREE.Object3D?.prototype?.onBeforeRender;
        mesh.onAfterRender = function footDepthPushAfter(...args) {
          if (pushed) { const e = this.matrixWorld.elements; for (let i = 0; i < 16; i++) e[i] = saved[i]; pushed = false; }
          try { if (masked) { masked=false; window.PantsGarmentRenderer?.finishFootOcclusion?.(); } }
          finally { after.apply(this, args); }
        };
      });
    }

    const childLimbMetadata = options.childLimbVisualModifiers
      || window.HobunjiCharacterAgeRigConfig?.nonFamilyChildLimbsFor?.(options.npcRecord || options.profile?.npcRecord)
      || parent.userData?.hobunjiChildLimbVisualModifiers
      || (parent.children || []).find(node => node.userData?.hobunjiChildLimbVisualModifiers)?.userData?.hobunjiChildLimbVisualModifiers
      || null; // Attach-time child limb lookup only; no recurring scans.
    const childFootFactor = Number(childLimbMetadata?.foot) > 0 ? Number(childLimbMetadata.foot) : 1;
    function installFootAxes(foot) {
      installFootDepthPush(foot);
      partScale?.installPartScaleAxes?.(THREE, foot, parent, footAxes, true);
      if (childFootFactor !== 1 && foot?.scale?.multiplyScalar) {
        foot.scale.multiplyScalar(childFootFactor); // Scale final GLB visuals and sphere fallbacks equally.
        if (Number.isFinite(foot.userData?.contactRadiusY)) foot.userData.contactRadiusY *= childFootFactor;
        foot.updateMatrix?.();
      }
    }

    const leftFallback = alignPreviewFootFacing(THREE,
      buildFallbackFoot(THREE, { speciesId, radius, sphereScaleXZ, sphereScaleY, initialColorHex }), options.previewReverseFootDepth); // Corrects the isolated author lineup, not shared gameplay leg transforms.
    const rightFallback = alignPreviewFootFacing(THREE,
      buildFallbackFoot(THREE, { speciesId, radius, sphereScaleXZ, sphereScaleY, initialColorHex }), options.previewReverseFootDepth);
    cacheFootGroundSupport(THREE, leftFallback);
    cacheFootGroundSupport(THREE, rightFallback);
    leftFallback.name = 'left_foot';
    rightFallback.name = 'right_foot';
    legChains.left.calf.add(leftFallback);
    legChains.right.calf.add(rightFallback);
    installFootAxes(leftFallback);
    installFootAxes(rightFallback);
    state.left = leftFallback;
    state.right = rightFallback;
    const initialAxes = footAxes(), initialBodyFactors = partScale?.bodyScaleFactorsFor?.(parent); // Same independent part axes used by the live mesh.
    state.extremityYRatio = (initialAxes?.y || 1) / (initialBodyFactors?.y || 1);
    state.extremityXRatio = (initialAxes?.x || 1) / (initialBodyFactors?.x || 1);
    state.leftContactY = leftFallback.userData.contactRadiusY * state.extremityYRatio;
    state.rightContactY = rightFallback.userData.contactRadiusY * state.extremityYRatio;
    placeIdleTarget('left', state.leftContactY);
    placeIdleTarget('right', state.rightContactY);

    surfaceForRole(isKenkariFamily ? 'keratin' : 'body').then(texture => {
      // buildSurfaceTexture's image load + tint is async, so a fast re-attach
      // (any avatar refresh -- every area transition included) can dispose()
      // this attach() call before this resolves: the texture already exists
      // by the time we get here, but nothing else will ever hold a reference
      // to it once we bail below, so it must be disposed here or it leaks
      // one native GPU texture per race, forever, invisible to any cache.
      if (state.disposed) { texture?.dispose?.(); return; }
      for (const foot of [leftFallback, rightFallback]) {
        const material = foot.userData.material;
        // Resets to white so the texture's own baked tint isn't multiplied
        // by the initial flat-color placeholder (see buildFallbackFoot).
        if (material) { material.map = texture; material.color.set(0xffffff); material.needsUpdate = true; }
      }
    }).catch(error => {
      console.warn(`[ProceduralLegAnimation] fallback foot texture failed for "${speciesId}":`, error);
    });

    const footConfig = footConfigForSpecies(speciesId);
    if (footConfig?.glb) {
      const targetHeight = radius * sphereScaleY * 2 * IMPORTED_FOOT_AUTOFIT_MULTIPLIER;
      Promise.all([
        buildGlbFoot(THREE, footConfig, { speciesId, targetHeight, surfaceForRole }),
        buildGlbFoot(THREE, footConfig, { speciesId, targetHeight, surfaceForRole }),
      ]).then(([leftMesh, rightMesh]) => {
        if (state.disposed) { disposeObjectResources(leftMesh); disposeObjectResources(rightMesh); return; }
        alignPreviewFootFacing(THREE, leftMesh, options.previewReverseFootDepth); // Async replacement preserves the exact same preview convention as temporary feet.
        alignPreviewFootFacing(THREE, rightMesh, options.previewReverseFootDepth);
        cacheFootGroundSupport(THREE, leftMesh);
        cacheFootGroundSupport(THREE, rightMesh);
        leftMesh.name = 'left_foot';
        rightMesh.name = 'right_foot';
        leftMesh.scale.x *= -1; // mirrors handedness for the left foot from a single authored mesh
        legChains.left.calf.remove(state.left);
        legChains.right.calf.remove(state.right);
        disposeObjectResources(state.left);
        disposeObjectResources(state.right);
        legChains.left.calf.add(leftMesh);
        legChains.right.calf.add(rightMesh);
        installFootAxes(leftMesh);
        installFootAxes(rightMesh);
        state.left = leftMesh;
        state.right = rightMesh;
        state.leftContactY = leftMesh.userData.contactRadiusY * state.extremityYRatio;
        state.rightContactY = rightMesh.userData.contactRadiusY * state.extremityYRatio;
        setFootScaleMultiplier(footSizeScale, true); // Async GLB swap needs a fresh baseline even when the slider percentage itself is unchanged.
        state.anatomyRevision++;
        placeIdleTarget('left', state.leftContactY);
        placeIdleTarget('right', state.rightContactY);
        if (typeof options.onFootVisualsReplaced === 'function') {
          try { options.onFootVisualsReplaced({ left: leftMesh, right: rightMesh, root }); }
          catch (error) { console.warn('[ProceduralLegAnimation] foot replacement callback failed:', error); }
        } // Runs only on real GLB replacement, not every frame.
        window.HobunjiFeetOutlineParity?.refreshRig?.(root); // Register the final visible meshes for water/outline passes regardless of load duration.
      }).catch(error => {
        console.warn(`[ProceduralLegAnimation] foot GLB load failed for "${speciesId}" (${footConfig.glb}):`, error);
      });
    }

    // Refines idle X placement from the avatar's own torso silhouette once
    // the (per species+gender, session-cached) scan resolves — both feet,
    // whichever pair is currently attached (fallback or already-swapped
    // GLB), snap to the corrected spacing so a fast-loading GLB doesn't get
    // stuck on the rough guess. The expensive part (render + pixel scan) is
    // shared across every avatar of this species+gender for the rest of the
    // session; only the pixel->world conversion below (modelWidth can differ
    // per instance, e.g. a child) runs per avatar.
    if (options.profile) {
      const portraitSize = Number(options.portraitSize) || 200;
      cachedTorsoScan(speciesId, gender, options.profile, portraitSize).then(scan => {
        if (state.disposed || !scan) return;
        state.torsoBeltBounds = scan.beltBounds; // Cached isolated torso result for the garment's next anatomy rebind.
        const scannedLeftX = pixelToModelX(scan.leftMedian, scan.canvasWidth, modelWidth);
        const scannedRightX = pixelToModelX(scan.rightMedian, scan.canvasWidth, modelWidth);
        // The scan's own left/right medians can land asymmetrically around
        // the torso's true centerline (e.g. a lopsided silhouette); re-center
        // both legs by the same shift so the posterior attach point's X ends
        // up exactly midway between them rather than inheriting that skew.
        const recenterShift = posteriorX - (scannedLeftX + scannedRightX) / 2;
        state.idleLeftX = posteriorX + (scannedLeftX + recenterShift - posteriorX) * spineStance; // Widen each foot's offset from the centreline (spineStance is 1 for an upright character).
        state.idleRightX = posteriorX + (scannedRightX + recenterShift - posteriorX) * spineStance;
        state.anatomyRevision++;
        syncHipX('left');
        syncHipX('right');
        if (state.left) { state.leftTarget.x = state.idleLeftX; applyLegChain('left'); }
        if (state.right) { state.rightTarget.x = state.idleRightX; applyLegChain('right'); }
      }).catch(error => {
        console.warn(`[ProceduralLegAnimation] torso width scan failed for "${speciesId}":`, error);
      });
    }

    parent.add(root);
    const explicitLegRatio=Number.isFinite(options.legLengthRatioOverride)?options.legLengthRatioOverride:null; // An instance-specific posterior must not be overwritten by its donor species' leg scale.
    let authoredLegRatio = explicitLegRatio??window.HobunjiCharacterRigScale?.legLengthRatioFor?.(speciesId, gender); // Species/gender default includes legacy Height migration.
    for (let owner = parent; owner; owner = owner.parent) {
      const scaleState = owner.userData?.hobunjiCharacterRigScaleState; // A hostile's explicit parent scale can differ from species defaults.
      if (!scaleState) continue;
      authoredLegRatio = (Number(scaleState.legLength) || Number(scaleState.factor?.y) || 1)
        / (Number(scaleState.factor?.y) || 1);
      break;
    }
    if (Number.isFinite(Number(explicitLegRatio??authoredLegRatio))) setLegLengthMultiplier(explicitLegRatio??authoredLegRatio); // Initial spawn honors the CURRENT parent scale, not a possibly different default.

    function applyPose(side, contactY, idleX, pose, response, dt) {
      const target = state[`${side}Target`];
      if (!state[side] || !target) return;
      target.x = damp(target.x, idleX, response, dt);
      const targetZ = pose.travel + state.splitZ[side]; // Front/back leg offset of a sunk stance (0 otherwise).
      target.z = damp(target.z, targetZ, response, dt);
      const rollAmount = pose.travel / Math.max(radius, 0.001) * 0.32;
      state[`${side}Roll`] = damp(state[`${side}Roll`], -rollAmount, response, dt);
      if (pose.planted && state.gaitStrength > 0.04) {
        target.y = contactY;
      } else {
        target.y = damp(target.y, contactY + pose.lift, response, dt);
      }
      applyLegChain(side);
    }

    // speedWorldUnitsPerSecond: current movement speed in the same world
    // units as modelWidth/modelHeight (i.e. Three.js scene units, not
    // pixels/tiles — callers convert their own speed units before calling).
    // suppressed: true while a multi-avatar animation (mount, milking, …)
    // is driving this avatar's whole-body transform and this avatar is not
    // the anchor — the legs stay visible but just hang straight down from
    // their hip anchors instead of gaiting, since there's no meaningful
    // "standing on the ground" pose while e.g. seated on a mount. A
    // shoulder pet never sets this: the host avatar stays the anchor and
    // keeps walking normally underneath it.
    // seatedPose (optional): { seatY, normalDeg:{x,z}, footprintHalfDepth,
    // anchorZ } describing the furniture's own authored seat anchor — when
    // provided, bypasses gait/suppressed entirely and runs the faithful
    // surface-flush seated solve below (ported from the furniture-avatar-
    // author tool's solveSurfaceFlushSeatedLeg/seatedLegPose) instead of a
    // fixed-bend approximation. The caller already moves the whole avatar
    // so its posterior coincides with seatY; this module therefore solves
    // the seat plane in the resulting avatar-local posterior frame rather
    // than treating the floor-relative seat height as a second hip height.
    // Used for sitting (see docs/game.js's sitInteraction).
    const SEATED_THIGH_SURFACE_CLEARANCE = 0.006;
    const SEATED_KNEE_EDGE_TOLERANCE = 0.03;
    const SEATED_POSE_DAMP_RATE = 14;
    const SEATED_DEG = Math.PI / 180;
    function quatFromDownDir(dir) {
      const down = new THREE.Vector3(0, -1, 0);
      if (!Number.isFinite(dir.x) || !Number.isFinite(dir.y) || !Number.isFinite(dir.z) || dir.lengthSq() < 1e-12) return new THREE.Quaternion();
      return new THREE.Quaternion().setFromUnitVectors(down, dir.clone().normalize());
    }
    // Faithful port of the authoring tool's solveSurfaceFlushSeatedLeg: the
    // thigh is projected flush against the seat's own surface plane (not
    // aimed at a live foot target at all) so it visually rests along the
    // seat, and the calf is a simple two-state rule off the knee —
    // continues collinear with the thigh while the knee still projects
    // over the seat's own footprint (only matters for unusually deep
    // seats), otherwise drops exactly 90 degrees opposite the surface
    // normal, i.e. straight down toward the floor. hipSeed/planePoint/
    // normal/forward are all in the leg-rig root's own local space.
    function solveSeatedLegSurfaceFlush(hipSeed, boneLength, planePoint, normal, forward, footprintHalfDepth) {
      const delta = hipSeed.clone().sub(planePoint);
      const signedDistance = delta.dot(normal);
      const hip = hipSeed.clone().addScaledVector(normal, -signedDistance + SEATED_THIGH_SURFACE_CLEARANCE);
      const thighDirection = forward.clone().normalize();
      const knee = hip.clone().addScaledVector(thighDirection, boneLength);
      const kneeForwardOffset = knee.clone().sub(planePoint).dot(forward);
      const kneeOverSeat = kneeForwardOffset <= footprintHalfDepth + SEATED_KNEE_EDGE_TOLERANCE;
      const calfDirection = (kneeOverSeat ? thighDirection : normal.clone().negate()).normalize();
      const thighQuaternion = quatFromDownDir(thighDirection);
      const calfWorldQuaternion = quatFromDownDir(calfDirection);
      const calfLocalQuaternion = thighQuaternion.clone().invert().multiply(calfWorldQuaternion);
      // Same metric as the tool's own thighSurfaceDistance: perpendicular
      // gap from the thigh segment's own midpoint to the seat plane —
      // should read as ~clearance-only (a few thousandths) whenever the
      // hip seed is already near the seat, exactly like the tool's.
      const thighMidpoint = hip.clone().add(knee).multiplyScalar(0.5);
      const thighSurfaceGap = thighMidpoint.sub(planePoint).dot(normal);
      return {
        hip, thighQuaternion, calfLocalQuaternion,
        thighLength: boneLength, calfLength: boneLength,
        calfStraight: kneeOverSeat, kneeForwardOffset, footprintHalfDepth, thighSurfaceGap,
      };
    }
    // last resolved seated-pose diagnostics (see getSeatedPoseDebug on the
    // returned handle) — a plain-data mirror of the furniture-avatar-author
    // tool's own seatDiagnosticSnapshot/surfaceLegPose readout, kept here so
    // docs/game.js's Pixel Probe can report the exact numbers this leg
    // chain actually solved, comparable field-for-field against what the
    // tool would show for the same species/gender/chair combo. Cleared
    // whenever this avatar isn't seated so a stale reading never survives
    // into an unrelated probe.
    let lastSeatedPoseDebug = null;
    function applySeatedPose(side, seatFrame, dt) {
      const mesh = state[side];
      const chain = legChains[side];
      if (!mesh || !chain) return;
      const contactY = side === 'left' ? state.leftContactY : state.rightContactY;
      const standingPosteriorY = chain.hip.position.y;
      // Anatomy belongs to the character, not the chair. This exactly
      // mirrors furniture-avatar-author's seatedAnatomicalLegMetrics:
      // posterior -> foot contact determines the fixed full leg length once,
      // while moving the avatar root aligns that posterior with whatever
      // seat height is being used. A chair must never shorten or lengthen
      // the femur/calf just because its surface is lower or higher.
      const fullLegLength = Math.max(0.001, standingPosteriorY - contactY);
      const boneLength = fullLegLength * 0.5;
      const hipSeed = chain.hip.position.clone();
      const solved = solveSeatedLegSurfaceFlush(
        hipSeed, boneLength, seatFrame.planePoint, seatFrame.normal, seatFrame.forward, seatFrame.footprintHalfDepth
      );
      // chain.thigh is parented under the fixed anatomical hip. The solved
      // surface projection only contributes the tiny correction required to
      // place the thigh flush on the seat plane; whole-avatar seat height is
      // already handled by the caller's posterior-to-seat root transform.
      const hipOffset = solved.hip.clone().sub(chain.hip.position);
      const slerpT = 1 - Math.exp(-SEATED_POSE_DAMP_RATE * Math.max(0, dt));
      chain.thigh.position.x = damp(chain.thigh.position.x, hipOffset.x, SEATED_POSE_DAMP_RATE, dt);
      chain.thigh.position.y = damp(chain.thigh.position.y, hipOffset.y, SEATED_POSE_DAMP_RATE, dt);
      chain.thigh.position.z = damp(chain.thigh.position.z, hipOffset.z, SEATED_POSE_DAMP_RATE, dt);
      chain.thigh.quaternion.slerp(solved.thighQuaternion, slerpT);
      chain.calf.position.set(0, -solved.thighLength, 0);
      chain.calf.quaternion.slerp(solved.calfLocalQuaternion, slerpT);
      mesh.position.set(0, -solved.calfLength, 0);
      state[`${side}Roll`] = damp(state[`${side}Roll`], 0, SEATED_POSE_DAMP_RATE, dt);
      applyFootRollOnly(mesh, state[`${side}Roll`]);
      applyBoneGuideTransforms(chain, solved.thighLength, solved.calfLength);
      if (!lastSeatedPoseDebug) lastSeatedPoseDebug = {};
      lastSeatedPoseDebug[side] = {
        thighLength: solved.thighLength, calfLength: solved.calfLength, fullLegLength,
        posteriorHeight: standingPosteriorY, footContactY: contactY,
        thighSurfaceGap: solved.thighSurfaceGap,
        calfStraight: solved.calfStraight, calfForced90: !solved.calfStraight,
        kneeOverSeat: solved.calfStraight, kneeForwardOffset: solved.kneeForwardOffset,
        footprintHalfDepth: solved.footprintHalfDepth, hipX: chain.hip.position.x,
      };
    }
    // seatedPose (see applySeatedPose's comment above): plain data describing
    // the furniture's authored seat. The caller has already translated the
    // avatar root so its posterior lies on that seat in world space, so the
    // leg solver's plane point is the posterior's own avatar-local position.
    // Pitch/roll and footprint depth still come from the authored seat.
    function applyHoverPose(side, dt) {
      const mesh = state[side]; // Current procedural foot mesh for this side.
      const chain = legChains[side]; // Hip/thigh/calf chain solved by the shared two-bone leg system.
      if (!mesh || !chain || !window.LegBones) return;
      const legLength = standingLegLength(); // Anatomical standing length keeps hover proportions species-scaled.
      const sidePhase = state.hoverPhase + (side === 'left' ? 0 : Math.PI * 0.74); // Offset prevents both legs swinging like a synchronized pendulum.
      const hang = 0.69 + Math.sin(sidePhase * 0.73) * 0.035; // Shorter-than-standing reach keeps both knees visibly loose instead of locked straight.
      const behind = legLength * (0.11 + Math.sin(sidePhase) * 0.045); // Feet drift gently behind/ahead under the torso.
      const lateral = legLength * Math.sin(sidePhase * 0.61) * 0.025; // Tiny independent lateral sway avoids a rigid paper-doll silhouette.
      const idleX = side === 'left' ? state.idleLeftX : state.idleRightX; // Existing authored stance width remains the horizontal origin.
      const contactY = side === 'left' ? state.leftContactY : state.rightContactY; // Existing foot geometry contact height keeps mesh bottoms consistent.
      const targetY = posteriorY - legLength * hang; // Airborne target remains well above the ordinary floor-contact point.
      const target = state[`${side}Target`]; // Shared target vector used by standing/debug readouts and the solver.
      target.x = damp(target.x, idleX + lateral, 8, dt);
      target.y = damp(target.y, Math.max(contactY, targetY), 8, dt);
      target.z = damp(target.z, behind, 7, dt);
      const bendDegX = -31 - Math.sin(sidePhase * 0.82) * 7; // Forward knee flex makes the lower legs visibly dangle instead of telescoping upward.
      const bendDegZ = (side === 'left' ? -1 : 1) * (6 + Math.sin(sidePhase * 0.67) * 3); // Mild mirrored outward splay reads naturally while airborne.
      const solved = window.LegBones.solveTwoBoneLeg(THREE, {
        hip: chain.hip.position, foot: target, bendDegX, bendDegZ, foldMaxLength: legLength,
      });
      const blend = Math.max(0, Math.min(1, state.hoverStrength)); // Smoothly mixes into the solved hover pose after mode changes.
      // update() already prepared clean thigh/calf baselines before entering hover interpolation.
      chain.thigh.quaternion.slerp(solved.thighQuaternion, blend);
      chain.calf.position.y = damp(chain.calf.position.y, -solved.thighLength, 12, dt);
      chain.calf.quaternion.slerp(solved.calfLocalQuaternion, blend);
      mesh.position.y = damp(mesh.position.y, -solved.calfLength, 12, dt);
      chain.calf.userData.hobunjiCalfLength = solved.calfLength; // Keeps rigged pants attached during falls and hovering.
      state[`${side}Roll`] = damp(state[`${side}Roll`], (side === 'left' ? -1 : 1) * Math.sin(sidePhase) * 0.12, 6, dt);
      applyFootRollOnly(mesh, state[`${side}Roll`]);
      applyBoneGuideTransforms(chain, solved.thighLength, solved.calfLength);
    }

    function setHoverMode(enabled) {
      state.hoverEnabled = !!enabled; // Callers toggle only the airborne pose; ordinary update cadence still owns all actual animation work.
    }

    function isHoverMode() {
      return !!state.hoverEnabled;
    }

    const pairedFootLocal = new THREE.Vector3(); // Reused inverse-transform target for externally owned grounded poses.
    const pairedFootRotation = new THREE.Quaternion(); // Cancels body pitch so planted soles stay horizontal.
    const pairedForward = new THREE.Vector3(0,0,1); // Anatomical forward knee pole shared with the normal folding solver.
    let pairedBend = null; // Applies the species/gender bend to the knee pole without per-frame allocation.
    function motionAnatomy() {
      return ['left','right'].map(side => ({side,hip:legChains[side].hip.position.clone(),
        ankle:new THREE.Vector3(side==='left'?state.idleLeftX:state.idleRightX,state[`${side}ContactY`],0),
        length:Math.max(.001,Math.abs(posteriorY-state[`${side}ContactY`])),bend:{...legBend[side]}})); // Captured once when a paired action starts, including the actual posterior and GLB sole offset.
    }
    function applyWorldFootTargets(targets,footWorldQuaternion=null,allowExtendedReach=false,allowDeepFold=false) {
      if(state.disposed || !window.LegBones)return false;
      prepareLegSolve(); // External foot contact also has to begin from the clean, undecorated IK pose.
      setKickHipAnchors(null); // Paired contacts cannot inherit a rotated kick socket.
      root.updateWorldMatrix(true,false);
      pairedBend ||= new THREE.Euler(); // Lazily initialized only for an explicitly owned paired pose.
      for(const side of ['left','right']) {
        const chain=legChains[side],mesh=state[side],target=targets?.[side]; // Uses the existing bones that also drive pants deformation.
        if(!mesh || !target)continue;
        root.worldToLocal(pairedFootLocal.copy(target));
        const length=Math.max(.001,Math.abs(posteriorY-state[`${side}ContactY`])); // Rest segment length also handles authored posteriors below the sprite root; never use a signed height as a length.
        const distance=pairedFootLocal.distanceTo(chain.hip.position); // Knee flex stays below 90 degrees; targets never lengthen the leg.
        if(distance>1e-8 && !allowExtendedReach)pairedFootLocal.sub(chain.hip.position).multiplyScalar(Math.max(length*(allowDeepFold?.05:.72),Math.min(length*.999,distance))/distance).add(chain.hip.position); // Paired posterior contacts can fold deeply; the same fixed-length bones still never overextend.
        pairedForward.set(0,0,1).applyEuler(pairedBend.set(legBend[side].x*Math.PI/180,0,legBend[side].z*Math.PI/180));
        const solved=window.LegBones.solveTwoBoneLeg(THREE,{hip:chain.hip.position,foot:pairedFootLocal,foldMaxLength:length,foldForward:pairedForward}); // Beyond rest length the shared solver extends the two bones precisely to the world target. // Shared fixed-length two-bone solve; authored bend chooses the safe forward pole.
        chain.thigh.position.set(0,0,0);
        chain.thigh.quaternion.copy(solved.thighQuaternion);
        chain.calf.position.set(0,-solved.thighLength,0);
        chain.calf.quaternion.copy(solved.calfLocalQuaternion);
        chain.calf.userData.hobunjiCalfLength=solved.calfLength;
        mesh.position.set(0,-solved.calfLength,0);
        // The foot is parented under the calf, so cancel that complete frame rather than only the dancer root.
        worldQuaternionWithoutScale(chain.calf, pairedFootRotation).invert(); // Reflected avatar/foot scales must never turn the sole 180°.
        mesh.quaternion.copy(pairedFootRotation);
        if(footWorldQuaternion)mesh.quaternion.multiply(footWorldQuaternion);
        state[`${side}Target`].copy(pairedFootLocal);
        applyBoneGuideTransforms(chain,solved.thighLength,solved.calfLength);
      }
      state.runLean=0;
      state.motionMode='paired-dance';
      publishSolvedLegPose(); // Spouse/festival/external contacts are absolute authored targets.
      return true;
    }

    function setExternalFootTargets(targets, options = null) {
      externalFootTargets = targets?.left && targets?.right ? targets : null;
      externalFootExtendedReach = !!(externalFootTargets && options?.allowExtendedReach);
      externalFootDeepFold = !!(externalFootTargets && options?.allowDeepFold);
      if (!externalFootTargets) state.motionMode = 'idle'; // Normal gait resumes on the next update.
    }

    function releaseExternalFootTargets(targets, restoreGroundedPose = false) {
      if (!targets || targets !== externalFootTargets) return false;
      setExternalFootTargets(null);
      if (restoreGroundedPose) {
        prepareLegSolve();
        placeIdleTarget('left', state.leftContactY);
        placeIdleTarget('right', state.rightContactY);
        publishSolvedLegPose(); // Replace the world-contact pose before gait or pants read the leg chain again.
      }
      return true;
    }

    function syncFootBodyScale(grounded, solveImmediately = false) {
      if (state.disposed) return;
      const bodyFactors = window.HobunjiCharacterRigScale?.bodyScaleFactorsFor?.(parent); // The scale owner can be several joints above the feet.
      state.bodyScaleX = Number(bodyFactors?.x) > 0 ? Number(bodyFactors.x) : 1;
      state.bodyScaleY = Number(bodyFactors?.y) > 0 ? Number(bodyFactors.y) : 1;
      const axes = footAxes(); // Share the existing profile lookup for both axes.
      state.extremityXRatio = (axes?.x || 1) / state.bodyScaleX;
      const footYRatio = (axes?.y || 1) / state.bodyScaleY; // Sole contact uses authored Y independently of body height.
      if (Math.abs(footYRatio - state.extremityYRatio) > 1e-9) {
        state.extremityYRatio = footYRatio;
        const nextLeftContactY = (Number(state.left?.userData?.contactRadiusY) || 0) * footYRatio; // Resized sole height: used to keep an already planted left foot grounded.
        const nextRightContactY = (Number(state.right?.userData?.contactRadiusY) || 0) * footYRatio; // Matching right-foot correction without changing step lift.
        if (grounded) {
          state.leftTarget.y += nextLeftContactY - state.leftContactY;
          state.rightTarget.y += nextRightContactY - state.rightContactY;
        }
        state.leftContactY = nextLeftContactY;
        state.rightContactY = nextRightContactY;
        if (solveImmediately || Math.abs(legLengthMultiplier - 1) > 1e-9)
          setLegLengthMultiplier(legLengthMultiplier, true); // The contact changed with the portrait aspect even though the authored leg percentage did not.
      }
    }

    // The attack owner supplies its current normalized clock, never a second animation timer.
    // Omit motion.kick (or pass progress >= 1) to release the pose. +Z is anatomical forward.
    function validKickSample(kick) {
      return kick && kick.style !== 'off' && (kick.side === 'left' || kick.side === 'right')
        && Number.isFinite(kick.progress) && kick.progress >= 0 && kick.progress < 1;
    }

    // Stateless endpoint interpolation; no per-frame closure for each active kick.
    function sampleKickAngle(kick, rotation, axis, chamberWeight, strikeWeight) {
      const windup = rotation?.windup?.[axis], strike = rotation?.strike?.[axis];
      const w = Number.isFinite(windup) ? Math.max(-180, Math.min(180, windup)) : kickDefaultAngleDeg(kick.style, kick.side, 'windup', axis);
      const st = Number.isFinite(strike) ? Math.max(-180, Math.min(180, strike)) : kickDefaultAngleDeg(kick.style, kick.side, 'strike', axis);
      return (w * chamberWeight + st * strikeWeight) * Math.PI / 180;
    }

    // Optional anatomical targets are offsets from the standing ankle, in
    // leg lengths. Raw config may bypass the editor, so validate at runtime too.
    function validKickFootTarget(point) {
      return point && Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z);
    }

    function kickSoleLift(side) {
      const foot = state[side], support = foot?.userData?.groundSupportBox;
      return support && !state.hoverEnabled && !externalFootTargets
        ? rolledSoleOffset(support, foot.scale, state[`${side}Roll`], state.extremityYRatio) * (1 - kickShinFollow(side)) : 0;
    }

    // Project the requested ankle onto the reachable sphere, accounting for
    // the foot solver's automatic sole clearance. Avoid singular hip targets.
    function constrainKickFoot(target, side, length, contactY, straighten = 0) {
      const hip = legChains[side].hip.position, sole = kickSoleLift(side);
      target.y = Math.max(contactY, target.y);
      const dx = target.x - hip.x, dy = target.y + sole - hip.y, dz = target.z - hip.z;
      const distance = Math.hypot(dx, dy, dz);
      if (distance < 1e-8) {
        target.set(hip.x, Math.max(contactY, hip.y - length * .025 - sole), hip.z);
      } else {
        const scale = Math.max(length * .025, Math.min(length, distance)) / distance;
        if (Math.abs(scale - 1) > 1e-9) target.set(hip.x + dx * scale, Math.max(contactY, hip.y + dy * scale - sole), hip.z + dz * scale);
      }
      if (straighten > 0) {
        // Preserve the authored (reachable) height and horizontal aim; extend
        // along that heading until the *solved* hip-to-ankle length is full.
        // Re-read sole lift after the first projection, since it depends on height.
        const vertical = target.y + kickSoleLift(side) - hip.y;
        const x = target.x - hip.x, z = target.z - hip.z;
        const horizontal = Math.hypot(x, z);
        const fullHorizontal = Math.sqrt(Math.max(0, length * length - vertical * vertical));
        const reach = horizontal + (fullHorizontal - horizontal) * straighten;
        if (horizontal > 1e-8) {
          target.x = hip.x + x * reach / horizontal;
          target.z = hip.z + z * reach / horizontal;
        } else {
          target.x = hip.x;
          target.z = hip.z + reach; // Anatomical forward is the deterministic fallback for a vertical/zero aim.
        }
      }
      return target;
    }

    let kickAuthorPoint = null; // Lazy scratch used only by interactive foot-target authoring.
    function getKickFootTargetWorld(side, out) {
      if (state.disposed || state.motionMode !== 'kick' || side !== state.kickStart?.side || !out) return null;
      root.updateWorldMatrix(true, false);
      out.copy(state[`${side}Target`]);
      out.y += kickSoleLift(side);
      return root.localToWorld(out); // Gizmo follows the actual ankle, not the tilted portrait.
    }
    function worldToKickFootTarget(side, point) {
      if (state.disposed || state.motionMode !== 'kick' || side !== state.kickStart?.side || !validKickFootTarget(point)) return null;
      const contact = state[`${side}ContactY`], idleX = side === 'left' ? state.idleLeftX : state.idleRightX;
      const length = Math.max(.001, posteriorY - contact);
      kickAuthorPoint ||= new THREE.Vector3();
      root.updateWorldMatrix(true, false);
      const local = root.worldToLocal(kickAuthorPoint.copy(point));
      local.y -= kickSoleLift(side);
      constrainKickFoot(local, side, length, contact);
      return { x: (local.x - idleX) / length, y: (local.y - contact) / length, z: local.z / length };
    }

    function applyKickFootwork(kick) {
      const p = kick.progress; // Normalized progress on the caller's windup/strike/hold/return clock.
      let start = state.kickStart; // Retains the current stride's entry pose rather than snapping to a fresh stance.
      const neutral = kick.previewFromNeutral === true; // Scrubbing is independent of prior samples; runtime still captures live entry gait.
      if (!start || start.side !== kick.side || start.previewNeutral !== neutral || (!neutral && p < start.progress)) {
        // The authoring viewport is a stateless scrubber: every sample starts
        // at Neutral, rather than depending on the order the user scrubs frames.
        start = state.kickStart = {
          side: kick.side, progress: p, previewNeutral: neutral,
          left: neutral ? { x: state.idleLeftX, y: 0, z: 0, roll: 0 } : { x: state.leftTarget.x, y: state.leftTarget.y - state.leftContactY, z: state.leftTarget.z, roll: state.leftRoll },
          right: neutral ? { x: state.idleRightX, y: 0, z: 0, roll: 0 } : { x: state.rightTarget.x, y: state.rightTarget.y - state.rightContactY, z: state.rightTarget.z, roll: state.rightRoll },
        };
      }
      start.progress = p;
      const customTiming = Number.isFinite(kick.wf) && Number.isFinite(kick.sf) && Number.isFinite(kick.hf)
        && kick.wf >= 0 && kick.wf < kick.sf && kick.sf <= kick.hf && kick.hf <= 1; // Accepts SharedAttackPose.swingTimeline boundaries.
      const wf = customTiming ? kick.wf : 0.30, sf = customTiming ? kick.sf : 0.48, hf = customTiming ? kick.hf : 0.65; // Chamber, impact, hold, then recover.
      const entry = wf <= 0 ? 1 : smoothstep01(p / wf); // Settle the supporting foot before impact.
      const extension = smoothstep01((p - wf) / (sf - wf)); // Rapid extension on the existing strike clock.
      const returnT = hf >= 1 ? 0 : Math.max(0, Math.min(1, (p - hf) / (1 - hf))); // No secondary timer.
      const retract = smoothstep01(returnT / 0.55); // Re-chamber the striking knee before setting the foot down.
      const plant = smoothstep01((returnT - 0.55) / 0.45); // Finish the landing with zero endpoint velocity.
      const chamberWeight = entry * (1 - extension + extension * retract) * (1 - plant);
      const strikeWeight = entry * extension * (1 - retract);
      start.strikeWeight = strikeWeight; // Shared extension weight for the ankle projection and authored knee-bend fade.
      const recovery = smoothstep01(returnT); // Return support to any residual split stance.
      // Forward kicks counterbalance with a small lean; side kicks rotate the
      // portrait about its pelvis while the existing independent leg rig stays in attack space.
      const authoredRotation = kick.bodyRotationDeg; // Optional literal windup/strike Euler endpoints.
      const body = state.kickBodyRotation ||= { pitch: 0, yaw: 0, roll: 0 }; // Reused only during a kick.
      body.pitch = sampleKickAngle(kick, authoredRotation, 'pitch', chamberWeight, strikeWeight);
      body.yaw = sampleKickAngle(kick, authoredRotation, 'yaw', chamberWeight, strikeWeight);
      body.roll = sampleKickAngle(kick, authoredRotation, 'roll', chamberWeight, strikeWeight);
      setKickHipAnchors(body); // Move sockets first, then solve both legs to their independent ankle targets.
      const height = Number.isFinite(kick.height) ? Math.max(0.2, Math.min(1, kick.height)) : 0.78; // Impact lift relative to anatomical leg length.
      const reach = Number.isFinite(kick.reach) ? Math.max(0, Math.min(0.98, kick.reach)) : 0.90; // Forward reach fraction; constrained again against the actual hip below.
      for (let i = 0; i < 2; i++) {
        const side = i === 0 ? 'left' : 'right'; // Reuse the canonical left/right foot targets and pants rig.
        const contactY = state[`${side}ContactY`], idleX = i === 0 ? state.idleLeftX : state.idleRightX;
        const target = state[`${side}Target`], initial = start[side]; // Existing scratch target and attack-entry sample.
        if (neutral) initial.x = idleX; // A resized or late-loaded preview shoe can change its neutral anchor without restarting playback.
        const length = Math.max(0.001, posteriorY - contactY); // Respects each leg's current anatomy.
        const striking = side === kick.side;
        const sideKick = kick.style === 'side'; // More tightly chambered side kick, with a stronger heel-first extension.
        const chamberLift = Math.min(height, sideKick ? 0.57 : 0.48);
        const chamberReach = Math.min(reach, sideKick ? 0.06 : 0.14);
        const windupTarget = striking && validKickFootTarget(kick.footTargets?.windup) ? kick.footTargets.windup : null;
        const strikeTarget = striking && validKickFootTarget(kick.footTargets?.strike) ? kick.footTargets.strike : null;
        const wx = windupTarget ? Math.max(-1, Math.min(1, windupTarget.x)) : 0;
        const sx = strikeTarget ? Math.max(-1, Math.min(1, strikeTarget.x)) : 0;
        const wy = windupTarget ? Math.max(0, Math.min(2, windupTarget.y)) : chamberLift;
        const sy = strikeTarget ? Math.max(0, Math.min(2, strikeTarget.y)) : height;
        const wz = windupTarget ? Math.max(-1, Math.min(1, windupTarget.z)) : chamberReach;
        const sz = strikeTarget ? Math.max(-1, Math.min(1, strikeTarget.z)) : reach;
        const lateral = striking ? length * (wx * chamberWeight + sx * strikeWeight) : 0;
        const lift = striking ? length * (wy * chamberWeight + sy * strikeWeight) : 0;
        const forward = striking ? length * (wz * chamberWeight + sz * strikeWeight) : 0;
        // The ankle follows the solved shin instead of a separately authored kick pitch.
        target.set(initial.x + (idleX - initial.x) * entry + lateral,
          contactY + initial.y * (1 - entry) + lift,
          initial.z * (1 - entry) + state.splitZ[side] * recovery * entry + forward);
        state[`${side}Roll`] = initial.roll * (1 - entry); // Only the previous gait roll fades out during entry.
        // Respect the actual three-dimensional hip-to-ankle reach, not just Y/Z.
        // Preserve a running entry stride until the windup has finished.
        if (striking && (neutral || p >= wf || entry > .999)) {
          constrainKickFoot(target, side, length, contactY, strikeWeight); // Fully extended at impact/hold; chamber and recovery retain their bend.
        }
        applyLegChain(side);
      }
    }

    function update(dt, speedWorldUnitsPerSecond, suppressed, seatedPose, motion) {
      dt = Number.isFinite(dt) ? Math.max(0, Math.min(0.1, dt)) : 0; // Bounds animation integration after backgrounding or invalid inputs.
      if (!motion?.lunging || motion?.airborne || suppressed || seatedPose) state.lungeActive = false;
      if (state.disposed) return;
      const kick = !externalFootTargets && !seatedPose && !suppressed && !state.hoverEnabled && !motion?.airborne
        && validKickSample(motion?.kick) ? motion.kick : null; // Exclusive contact/seat/airborne/death always wins.
      const releasedKick = !kick && state.kickStart !== null; // Discard the entry capture even if a higher-priority pose takes over.
      if (!kick) { state.kickStart = null; state.kickBodyRotation = null; }
      else state.lungeActive = false; // An explicit strike sample replaces the lunge's foot ownership.
      if (!externalFootTargets) prepareLegSolve(); // Normal gait/seat/hover recovers the prior clean solved frame before damping.
      setKickHipAnchors(null); // Reset the previous sample before scale/stance/contact owners run, including interruptions.
      syncFootBodyScale(!externalFootTargets && !state.lungeActive && !seatedPose && !suppressed && !state.hoverEnabled && !motion?.airborne);
      if (externalFootTargets) {
        if (applyWorldFootTargets(externalFootTargets, null, externalFootExtendedReach, externalFootDeepFold)) {
          state.motionMode = 'external-portrait-contact';
          return; // Contact on another actor's portrait outranks ordinary floor stepping.
        }
      }
      portraitGuides?.sync(showLegBoneGuides);
      state.runLean = 0; // Attack footwork, airborne, seated, and suppressed modes own their body pose.
      if (seatedPose) {
        applyStanceDrop(0); // Seat solve measures from the standing hip height.
        state.motionMode = 'seated';
        state.gaitStrength = damp(state.gaitStrength, 0, 12, dt);
        state.gaitStrideLength = 0;
        state.gaitCadenceHz = 0;
        const pitchRad = (Number(seatedPose.normalDeg?.x) || 0) * SEATED_DEG;
        const rollRad = (Number(seatedPose.normalDeg?.z) || 0) * SEATED_DEG;
        const tiltEuler = new THREE.Euler(pitchRad, 0, rollRad, 'XYZ');
        const seatFrame = {
          planePoint: new THREE.Vector3(posteriorX, posteriorY, 0),
          normal: new THREE.Vector3(0, 1, 0).applyEuler(tiltEuler),
          forward: new THREE.Vector3(0, 0, 1).applyEuler(tiltEuler),
          footprintHalfDepth: Number.isFinite(seatedPose.footprintHalfDepth) ? seatedPose.footprintHalfDepth : 0.4,
        };
        applySeatedPose('left', seatFrame, dt);
        applySeatedPose('right', seatFrame, dt);
        publishSolvedLegPose(); // Seat mode returns early but still owns an absolute leg baseline.
        return;
      }
      lastSeatedPoseDebug = null;
      legChains.left.thigh.position.set(0, 0, 0);
      legChains.right.thigh.position.set(0, 0, 0);
      const stanceDropAllowed = !kick && !suppressed && !state.hoverEnabled && !motion?.airborne; // Mounts, hover and falls own the whole-body pose.
      state.stanceDropAllowed = stanceDropAllowed;
      if (motion?.lunging || !stanceDropAllowed) { if (legChains.left.hip.rotation.y || legChains.right.hip.rotation.y) syncHipYaw(); }
      const wantedDrop = stanceDropAllowed ? Math.min(state.stanceDropTarget,stanceDropMax) : 0;
      if (wantedDrop > 0 || state.stanceDrop > 0) {
        const eased = damp(state.stanceDrop, wantedDrop, wantedDrop > state.stanceDrop ? 12 : 9, dt);
        applyStanceDrop(wantedDrop === 0 && eased < modelHeight * 0.0005 ? 0 : eased); // Snaps the last sliver home so the standing pose is restored exactly.
      }
      if (state.stanceDrop > 1e-6) syncHipYaw(); // Re-applies after a lunge released it; cheap assignments only.
      if (suppressed) {
        state.motionMode = 'suppressed';
        // Explicit suppression (prone/death/mount/harvest) outranks hover, so airborne actors can still be physically brought down.
        state.gaitStrength = damp(state.gaitStrength, 0, 12, dt);
        state.gaitStrideLength = 0;
        state.gaitCadenceHz = 0;
        state.wasGaiting = false;
        state.hoverStrength = damp(state.hoverStrength, 0, 12, dt);
        const neutralPose = { travel: 0, lift: 0, planted: true };
        applyPose('left', state.leftContactY, state.idleLeftX, neutralPose, 11, dt);
        applyPose('right', state.rightContactY, state.idleRightX, neutralPose, 11, dt);
        publishSolvedLegPose(); // Suppressed/knockdown gait must not inherit a previous additive foot twist.
        return;
      }
      if (state.hoverEnabled || motion?.airborne) {
        state.motionMode = state.hoverEnabled ? 'hover' : 'airborne';
        state.gaitStrength = damp(state.gaitStrength, 0, 12, dt); // Walking stride yields completely while airborne.
        state.gaitStrideLength = 0;
        state.gaitCadenceHz = 0;
        state.wasGaiting = false;
        state.hoverStrength = damp(state.hoverStrength, 1, 7, dt);
        state.hoverPhase = (state.hoverPhase + Math.max(0, dt) * Math.PI * 0.72) % (Math.PI * 2); // ~2.8 second full dangling cycle.
        applyHoverPose('left', dt);
        applyHoverPose('right', dt);
        publishSolvedLegPose(); // Hover/airborne IK publishes the completed current pose.
        return;
      }
      if (kick) {
        state.motionMode = 'kick';
        state.gaitStrideLength = 0;
        state.gaitCadenceHz = 0;
        applyKickFootwork(kick);
        publishSolvedLegPose(); // Same authoritative IK baseline used by the pants and additive rig effects.
        return;
      }
      if (motion?.lunging) {
        if (!state.lungeActive) beginLunge(motion.directionX, motion.directionZ);
        state.motionMode = 'lunge';
        state.gaitStrideLength = 0;
        state.gaitCadenceHz = 0;
        state.wasGaiting = false;
        applyLungeFootwork(dt);
        publishSolvedLegPose(); // Lunging solver is the source of absolute foot travel.
        return;
      }
      state.hoverStrength = damp(state.hoverStrength, 0, 10, dt); // Normal locomotion regains ownership smoothly after hover ends.
      const speed = Number.isFinite(speedWorldUnitsPerSecond) ? Math.max(0, speedWorldUnitsPerSecond) : 0;
      const isGaiting = speed > 0.02; // Used here to detect the exact moving-to-stopped edge and clear the final stride pose without a multi-second damping tail.
      const stoppedGait = !isGaiting && state.wasGaiting; // The existing moving-to-idle edge remains independent of kick release.
      if (stoppedGait || (!isGaiting && releasedKick)) {
        state.gaitStrength = 0;
        state.phase = 0;
        placeIdleTarget('left', state.leftContactY);
        placeIdleTarget('right', state.rightContactY);
      }
      if (!isGaiting) state.gaitStrength = 0; // Clears residual lunge/airborne effort even if the last ordinary gait frame was moving.
      state.wasGaiting = isGaiting;
      const referenceSpeed = Number(c.referenceSpeedWorldUnitsPerSecond) || 4.3;
      const speedRatio = Math.max(0, Math.min(1.25, speed / Math.max(0.1, referenceSpeed)));
      const gaitTarget = isGaiting ? Math.sqrt(speedRatio) : 0;
      state.gaitStrength = damp(state.gaitStrength, gaitTarget, gaitTarget > state.gaitStrength ? 8 : 12, dt);

      const gaitLegLength = Math.min(standingLegLength(),gaitReachLimit); // Used as the stride reach basis so species proportions, not total sprite height, determine step length.
      const requestedRun = lurch ? 0.15 : motion?.combat ? 1 : motion?.allowSpeedRun ? smoothstep01((speedRatio - 0.42) / 0.28) : 0; // Wooden puppets never turn into ordinary humanoid sprints.
      state.runBlend = damp(state.runBlend, isGaiting ? requestedRun : 0, 9, dt);
      state.motionMode = isGaiting ? (lurch ? 'maskbound-lurch' : requestedRun > 0.5 ? 'run' : 'walk') : 'idle';
      const lurchBeat = speciesId === 'longoran' ? 0 : Math.sin(state.phase * Math.PI * 2); // Longoran do not recoil backward each step; other Maskbound retain their existing pulse.
      state.runLean = isGaiting && lurch
        ? (lurch.lurchDegrees + 5 * lurchBeat) * Math.PI / 180 * Math.min(1, Math.sqrt(speedRatio))
        : isGaiting ? 30 * Math.PI / 180 * state.runBlend * Math.min(1, Math.sqrt(speedRatio)) || 0 : 0; // Existing torso lean composer consumes this for both players and NPCs.
      const stanceFraction = lurch ? lurch.stance : STANCE_FRACTION + (0.38 - STANCE_FRACTION) * state.runBlend; // Lurching feet keep one planted longer than an ordinary runner.
      const strideCurve = 0.85 + 0.45 * Math.sqrt(speedRatio); // Walking reach stays proportional to leg anatomy instead of stretching the bones to sprite-height strides.
      const worldToLocalStride = state.bodyScaleY / state.bodyScaleX; // Convert rendered vertical leg length into the body's X/Z walking-travel frame.
      const naturalStride = strideCurve * spineStride * (lurch ? 0.82 : 1 + state.runBlend * 0.5); // Existing animation proportions; measured anatomy determines absolute size.
      const fullStride = gaitLegLength * Math.min(MAX_STRIDE_LEG_RATIO, worldToLocalStride * Math.min(MAX_STRIDE_LEG_RATIO, naturalStride)); // Respect both local two-bone IK reach and the scaled world's leg reach.
      const strideLength = fullStride * state.gaitStrength;
      const worldStrideLength = strideLength * state.bodyScaleX; // Cadence measures travel in world units, matching the speed argument (not local foot travel).
      const baseCadenceHz = isGaiting && worldStrideLength > 0.001
        ? Math.max(0.55, Math.min(3.2, (speed * stanceFraction) / Math.max(0.001, worldStrideLength)))
        : 0;
      const cadenceHz = lurch ? baseCadenceHz * lurch.cadence : baseCadenceHz; // Uneven gait cadence, tuned per troop without changing physical movement speed.
      state.gaitLegLength = gaitLegLength;
      state.gaitFullStride = fullStride;
      state.gaitStrideLength = strideLength;
      state.gaitCadenceHz = cadenceHz;
      const liftHeight = (radius * (0.35 + 1.35 * Math.sqrt(speedRatio)) + modelHeight * 0.012 * speedRatio) * state.gaitStrength + gaitLegLength * 0.38 * state.runBlend * state.gaitStrength;
      if (cadenceHz > 0.001) state.phase = (state.phase + dt * cadenceHz) % 1;

      const leftPose = stridePoseAtPhase(state.phase, strideLength, liftHeight, stanceFraction);
      const rightPose = stridePoseAtPhase(state.phase + (lurch ? 0.53 : 0.5), strideLength, liftHeight, stanceFraction);
      if (lurch) {
        const dragging = lurch.dragSide === 'left' ? leftPose : rightPose; // One leg scrapes the ground while its partner awkwardly lifts.
        const supporting = lurch.dragSide === 'left' ? rightPose : leftPose; // The opposing leg overcompensates with an uneven recovery.
        dragging.lift *= lurch.dragLift;
        dragging.travel *= 0.83;
        supporting.lift *= 0.82;
      }
      const response = isGaiting ? (lurch ? 9 + cadenceHz * 2 : 18 + cadenceHz * 3) : 11; // Extra inertia gives each step a late, jolting recovery.
      applyPose('left', state.leftContactY, state.idleLeftX, leftPose, response, dt);
      applyPose('right', state.rightContactY, state.idleRightX, rightPose, response, dt);
      publishSolvedLegPose(); // Walking and idle end with the same canonical IK pose publication.
    }

    function dispose() {
      if (state.disposed) return;
      state.disposed = true;
      unregisterScaleHandle(handle); // Remove all registrations on despawn or editor exit.
      externalFootTargets = null;
      externalFootDeepFold = false;
      state.kickStart = null;
      state.kickBodyRotation = null;
      portraitGuides?.dispose();
      parent.remove(root);
      disposeObjectResources(root);
    }

    function footBoundsInRoot(foot) {
      if (!foot) return null;
      root.updateMatrixWorld(true);
      const inverseRoot = new THREE.Matrix4().copy(root.matrixWorld).invert(); // Converts rendered mesh bounds back into the floor-relative feet-root space used by both game and rigger.
      const bounds = new THREE.Box3().makeEmpty();
      foot.traverse(child => {
        if (!child?.isMesh || !child.geometry) return;
        if (!child.geometry.boundingBox) child.geometry.computeBoundingBox();
        if (!child.geometry.boundingBox) return;
        const meshToRoot = new THREE.Matrix4().multiplyMatrices(inverseRoot, child.matrixWorld);
        bounds.union(child.geometry.boundingBox.clone().applyMatrix4(meshToRoot));
      });
      return bounds.isEmpty() ? null : bounds;
    }

    function getStandingPoseDebug() {
      const leftBounds = footBoundsInRoot(state.left);
      const rightBounds = footBoundsInRoot(state.right);
      const currentLegLength = standingLegLength(); // Shown in mobile-facing diagnostics so stride scaling can be verified without a console.
      return {
        lastChange: 'Kicks reach full leg extension at strike/hold and restore authored bend through recovery',
        kick: { active: state.motionMode === 'kick', side: state.kickStart?.side || null, progress: state.kickStart?.progress ?? null, bodyRotationDeg: state.kickBodyRotation ? { pitch: state.kickBodyRotation.pitch * 180 / Math.PI, yaw: state.kickBodyRotation.yaw * 180 / Math.PI, roll: state.kickBodyRotation.roll * 180 / Math.PI } : null }, // Existing mobile-visible pose diagnostics.
        motionMode: state.motionMode,
        instancePosteriorFixed: fixedPosterior, gaitReachLimit: Number.isFinite(gaitReachLimit)?gaitReachLimit:null, stanceDropMax: Number.isFinite(stanceDropMax)?stanceDropMax:null, // Mobile diagnostics for short-legged actors.
        footOrientation: {
          kickShinFollow: { left: kickShinFollow('left'), right: kickShinFollow('right') }, // 0 = floor-level, 1 = calf-local neutral.
          rootYawDeg: root.rotation.y * 180 / Math.PI,
          kickHipAnchors: state.kickHipsRotated ? { left: { ...legChains.left.hip.position }, right: { ...legChains.right.hip.position } } : null, // Mobile-readable moving pelvis socket positions.
          leftHipYawDeg: legChains.left.hip.rotation.y * 180 / Math.PI,
          rightHipYawDeg: legChains.right.hip.rotation.y * 180 / Math.PI,
          leftLocalQuaternion: state.left && [state.left.quaternion.x, state.left.quaternion.y, state.left.quaternion.z, state.left.quaternion.w],
          rightLocalQuaternion: state.right && [state.right.quaternion.x, state.right.quaternion.y, state.right.quaternion.z, state.right.quaternion.w],
        }, // Captures any persistent half-turn in the existing mobile leg-pose diagnostics.
        externalContact: { active: !!externalFootTargets, extendedReach: externalFootExtendedReach, pantsDepthPushSuppressed: !!externalFootTargets && externalFootExtendedReach }, // Mobile-visible reason for a normally occluded foot to be rendered on the victim.
        lungeLead: state.lungeLead?.side || null,
        lungeReach: {
          leftMax: Math.max(0.001, posteriorY - state.leftContactY) * 0.65,
          rightMax: Math.max(0.001, posteriorY - state.rightContactY) * 0.65,
          left: Math.hypot(state.leftTarget.x - state.idleLeftX, state.leftTarget.z),
          right: Math.hypot(state.rightTarget.x - state.idleRightX, state.rightTarget.z),
        }, // Existing mobile diagnostics expose the applied reach and its anatomical limits.
        coordinateSpace: 'avatar-floor-relative',
        floorY: 0,
        groundSupport: { left: { offsetY: state.left?.userData.groundSoleOffsetY ?? 0, depthFactor: state.left?.userData.groundDepthFactor ?? 1 }, right: { offsetY: state.right?.userData.groundSoleOffsetY ?? 0, depthFactor: state.right?.userData.groundDepthFactor ?? 1 } }, // Per-foot support and projection correction for mobile checks.
        posteriorY,
        hover: {
          enabled: state.hoverEnabled,
          strength: state.hoverStrength,
          phase: state.hoverPhase,
        },
        gait: {
          runLeanDegrees: state.runLean * 180 / Math.PI,
          runBlend: state.runBlend,
          legLength: currentLegLength,
          legLengthFractionOfModel: currentLegLength / Math.max(0.001, modelHeight),
          bodyScaleX: state.bodyScaleX, bodyScaleY: state.bodyScaleY, uniformFootSize: (state.bodyScaleX + state.bodyScaleY) * 0.5,
          worldLegLength: currentLegLength * state.bodyScaleY, worldStrideLength: state.gaitStrideLength * state.bodyScaleX, // Diagnostic compares cadence and reach in consistent world units.
          fullStride: state.gaitFullStride,
          strideLength: state.gaitStrideLength,
          cadenceHz: state.gaitCadenceHz,
          style: state.gaitStyle, // Exposed through getStandingPoseDebug for mobile verification of puppet-only locomotion.
          dragSide: lurch?.dragSide || null,
          referenceLegFraction: STRIDE_REFERENCE_LEG_FRACTION,
        },
        left: { targetX: state.leftTarget.x, targetZ: state.leftTarget.z, targetY: state.leftTarget.y, contactY: state.leftContactY, bottomY: leftBounds?.min.y ?? null },
        right: { targetX: state.rightTarget.x, targetZ: state.rightTarget.z, targetY: state.rightTarget.y, contactY: state.rightContactY, bottomY: rightBounds?.min.y ?? null },
      }; // Gives mobile-facing author diagnostics the rendered geometry bottoms instead of asking the user to infer the floor from camera perspective.
    }

    // Writes an already-solved leg pose straight onto this side's thigh/calf
    // chain and foot mesh, bypassing solveTwoBoneLeg entirely — for
    // docs/js/combat/impact-ragdoll-playback.js, which samples pre-recorded
    // impact/ragdoll clips (docs/tools/procedural-animation-editor/index.html
    // exports) whose frames already carry each leg's thighQuaternion/
    // calfLocalQuaternion/upperLength/lowerLength in this exact shape (see
    // that tool's own IK solve, which this mirrors). Quaternions are plain
    // {x,y,z,w}; lengths are the same "distance along local -Y" convention
    // applyLegChain uses for chain.calf.position/mesh.position above, so a
    // recorded pose composites into this rig with zero remapping. Caller
    // owns interpolation between clip frames — this only ever applies one
    // already-resolved instant.
    function applyRecordedLegPose(side, record) {
      if (record) prepareLegSolve(side); // Ragdoll interpolations never start from an additive-shifted older joint.
      const mesh = state[side];
      const chain = legChains[side];
      if (!mesh || !chain || !record) return;
      const upperLength = Number(record.upperLength) || 0;
      const lowerLength = Number(record.lowerLength) || 0;
      chain.thigh.quaternion.set(record.thighQuaternion.x, record.thighQuaternion.y, record.thighQuaternion.z, record.thighQuaternion.w);
      chain.calf.position.set(0, -upperLength, 0);
      chain.calf.quaternion.set(record.calfLocalQuaternion.x, record.calfLocalQuaternion.y, record.calfLocalQuaternion.z, record.calfLocalQuaternion.w);
      mesh.position.set(0, -lowerLength, 0);
      applyFootRollOnly(mesh, Number(record.roll) || 0);
      applyBoneGuideTransforms(chain, upperLength, lowerLength);
      publishSolvedLegPose(side); // Recorded ragdoll samples share the authoritative solved baseline.
    }

    const handle = {
      group: root, update, dispose, applyRecordedLegPose, setLegLengthMultiplier, setFootScaleMultiplier, setAgeFootScaleMultiplier,
      syncPreviewFootContact: () => syncFootBodyScale(true, true), // Static editor rigs need current contact without advancing or resetting their gait.
      get standingPosteriorY() { return posteriorY; }, // Consumers such as chair/pants positioning read the live hip, not an outdated creation-time value.
      restPosteriorY, // Preview and game diagnostics can compare current leg length with its original source anatomy.
      get standingFootContactY() { return (state.leftContactY + state.rightContactY) * .5; }, // Author height/beltline conversion measures real sole-contact height; no scene traversal or extra update pass.
      get legLengthMultiplier() { return legLengthMultiplier; },
      get footScaleMultiplier() { return footSizeScale; },
 getStandingPoseDebug, beginLunge, motionAnatomy, applyWorldFootTargets, setExternalFootTargets, releaseExternalFootTargets,
      hasExternalFootTargets: () => !!externalFootTargets, // Cliff crawl must not overwrite a live grapple/mount/paired-action leg contact.
      captureMotionState: () => ({ // Render-scoped cliff IK must not persist its temporary foot targets into the next gait solve.
        leftTarget: state.leftTarget.clone(), rightTarget: state.rightTarget.clone(),
        motionMode: state.motionMode, runLean: state.runLean,
      }),
      restoreMotionState: previous => {
        if (!previous || state.disposed) return;
        state.leftTarget.copy(previous.leftTarget);
        state.rightTarget.copy(previous.rightTarget);
        state.motionMode = previous.motionMode;
        state.runLean = previous.runLean;
      },
      getKickFootTargetWorld, worldToKickFootTarget, // Editor gizmo round-trips the same solved ankle in species-independent units.
      getKickBodyRotation: () => state.motionMode === 'kick' && !externalFootTargets && !state.disposed ? state.kickBodyRotation : null, // Borrowed radians sample, read-only for portrait renderers.
      getRunLean: () => state.runLean, // Allocation-free body-composition input independent of debug mesh scans.
      // Weapon-stance lowering: the caller asks for a hip drop in root-local units (fraction of height × modelHeight, see weapon-stance-drop-runtime.js);
      // update() eases toward it and getStanceDrop() reports what is really applied so the body channel lowers by exactly the same amount.
      setStanceDrop: (units, immediate = false) => { state.stanceDropTarget = Math.max(0, Number(units) || 0); if (immediate && !state.disposed && state.stanceDropAllowed) applyStanceDrop(state.stanceDropTarget); },
      setStanceDropLimitFraction: fraction => { // Reversible per-handle deep-kneel allowance; does not change weapon stance defaults.
        const previous = state.stanceDropLimitFraction;
        state.stanceDropLimitFraction = Number.isFinite(Number(fraction)) ? Math.max(.55, Math.min(.95, Number(fraction))) : .55;
        if (state.stanceDrop > standingLegLength() * state.stanceDropLimitFraction) applyStanceDrop(state.stanceDropTarget);
        return previous;
      },
      getStanceDropLimitFraction: () => state.stanceDropLimitFraction,
      getStanceDrop: () => state.stanceDrop,
      setPantsFootOcclusion: (next,expected) => { if (!next && expected && state.pantsFootOcclusion!==expected) return false; state.pantsFootOcclusion=next||null; return true; },
      setFootDepthPush: distance => { state.footDepthPush = Math.max(0, Number(distance) || 0); },
      setStanceSplitBias: bias => { const next = Math.max(-1, Math.min(1, Number(bias) || 0)); if (Math.abs(next - state.stanceSplitBias) > 1e-6) { state.stanceSplitBias = next; if (!state.disposed && state.stanceDrop > 1e-6) applyStanceSplit(); } },
      setStanceYawDeg: deg => { // One call for both consequences of the body's twist: which leg leads, and the lead leg's counter-rotation.
        const bias = Math.max(-1, Math.min(1, -(0.35 + (Number(deg) || 0) / 15))), yaw = (Number(deg) || 0) * Math.PI / 180;
        if (Math.abs(bias - state.stanceSplitBias) < 1e-6 && Math.abs(yaw - state.stanceYawRad) < 1e-6) return;
        state.stanceSplitBias = bias; state.stanceYawRad = yaw;
        if (!state.disposed && state.stanceDrop > 1e-6) applyStanceSplit();
      },
      stanceSplitBiasForYawDeg: yawDeg => Math.max(-1, Math.min(1, -(0.35 + (Number(yawDeg) || 0) / 15))), // Continuous: -0.35 at yaw 0 (left foot leads by default), flips smoothly as the body turns the other way. The leg on the side AWAY from the turn leads.
      modelHeight,
      // The legs' standing stance (hip and idle-foot positions, group-local), independent of whatever pose they are in right now:
      // the Pants garment binds to this so it fits the same whether the avatar is seated, mid-stride or just spawned.
      getRestStance: () => {
        const stance = {};
        for (const side of ['left', 'right']) {
          // Never bind pants against a moving kick socket, even if its GLB finishes loading mid-strike.
          const hip = state.kickHipsRotated ? { x: side === 'left' ? state.idleLeftX : state.idleRightX, y: posteriorY - state.stanceDrop, z: 0 } : legChains[side].hip.position;
          stance[side] = { hip: { x: hip.x, y: hip.y, z: hip.z }, ankle: { x: side === 'left' ? state.idleLeftX : state.idleRightX, y: (side === 'left' ? state.leftContactY : state.rightContactY) - state.stanceDrop, z: 0 } }; // Minus the sink: the group is raised by it, so in the body's frame the standing ankle (and the pants' rest bind) never moves.
        }
        return stance;
      },
      setHoverMode, isHoverMode,
      anatomyRevision: () => state.anatomyRevision,
      getTorsoBeltBounds: () => state.torsoBeltBounds || null,
      getFootWidthScaleX: () => state.extremityXRatio, // O(1) read of the existing leg-scale sync, no profile lookup or ancestor walk.
      getFootWidthX: side => { // Neutral leg-root units; never inspect animated world-space bounds.
        const foot = state[side];
        const width = Number(foot?.userData?.cuffWidthX) || 0;
        return width * Math.abs(Number(foot?.scale?.x) || 1) * state.extremityXRatio;
      },
      getSeatedPoseDebug: () => lastSeatedPoseDebug,
    };
    handlesByLegRoot.set(root, handle);
    registerScaleHandle(handle); // Once per new rig, no per-frame/scale global loop.
    alignPortraitWithLegs(parent, handle); // Spawn with an already-authored independent leg length leaves portrait and hips attached immediately.
    return handle;
  }

  window.ProceduralLegAnimation = {
    attach,
    handleForGroup: group => {
      let node = group?.getObjectByName?.('left_thigh') || group; // Walk the actual leg ancestry, even if the author supplied its enclosing avatar.
      while (node) {
        const handle = handlesByLegRoot.get(node);
        if (handle) return handle;
        node = node.parent;
      }
      return null;
    },
    syncScaleForParent, // Shared scale runtime notifies already-attached feet when portrait/leg ratios diverge.
    alignPortraitWithLegs, // Preview and game use exactly the same floor-relative hip/portrait reconnection.
    worldQuaternionWithoutScale, // Scale-independent orientation shared with the climb renderer.
    counterKickHeadRotation, // Shared camera/target-facing neck counter-rotation for kick previews and live hostile portraits.
    kickDefaultAngleDeg, // Authoring UI displays the exact runtime defaults without duplicating the mirrored values.
    setShowBones: (visible) => { showLegBoneGuides = !!visible; },
    get showBones() { return showLegBoneGuides; },
  };
})();
