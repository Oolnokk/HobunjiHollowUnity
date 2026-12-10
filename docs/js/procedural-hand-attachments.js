// Direct 3D hand attachments for PNG-plane characters.
//
// There is deliberately NO arm skeleton, IK, shoulder tracking, elbow, reach clamp,
// forearm solve, or portrait arm weighting here. Each GLB keeps its authored origin.
// The right hand is placed directly from the held tool's primary grip frame; the
// left hand either rests at the avatar hand attachment or follows an optional
// tool-authored secondary grip frame supplied by hand-tool-grips.js.
(function (global) {
  'use strict';

  const profiles = global.HobunjiHandModelProfiles;
  if (!profiles) return;

  const activeRigs = new Set();
  const glbCache = new Map();
  const selfUrl = document.currentScript?.src ? new URL(document.currentScript.src, location.href) : null;
  const docsBase = selfUrl ? new URL('../', selfUrl) : new URL('./', location.href);
  const IDLE_MEDIAL_YAW_DEG = 90;
  const RIGHT_SHOULDER_AXIS_TWIST_DEG = 180; // Applied around the local Y axis line. Source hand GLBs point fingers along local -Y, so local +Y is the wrist/proximal direction used by elbow targeting.
  // Centers of the actual proximal cap triangle fans in the four shipped GLBs.
  // Coordinates are in source mesh units; height normalizes the fallback and
  // the loaded visual uses its exact measured height. Never recenter the grip.
  const HAND_WRIST_LANDMARKS = Object.freeze({
    feline: Object.freeze({ x:-.08720, y:2.09401, z:-.00724, height:3.0746830105781555 }),
    sloth: Object.freeze({ x:-.05503, y:1.24819, z:-.30787, height:1.4271922558546066 }),
    parrot: Object.freeze({ x:.07548, y:3.21670, z:-.45405, height:4.031635046005249 }),
    pachyderm: Object.freeze({ x:-.00011, y:1.04653, z:.34029, height:1.8114672899246216 }),
  });
  function modelWristPoint(modelKey, scale, mirrorSign, side, out) {
    const cap = HAND_WRIST_LANDMARKS[modelKey];
    if (!cap) return out.set(0,0,0);
    const twist = side === 'right' ? -1 : 1; // Exact existing right-hand half-turn about Y.
    return out.set(cap.x * scale * mirrorSign * twist, cap.y * scale, cap.z * scale * twist);
  }
  const OUTLINE_OCCLUDER_DEPTH_LAYER = globalThis.HobunjiRenderLayers?.PNG_OCCLUDER ?? 4; // Used by the game's pre-shell depth replay so the depthWrite-disabled parrot body primitive can still produce a clean shell.
  const PARROT_BODY_SHELL_Y_PADDING = 0.02; // Keeps the body-coloured shell just beyond the highest keratin digit, before the continuous mesh becomes the portrait-covered wing.
  let showGripGuides = false;
  let showPaperHandGuide = false; // Editor-only by use: no geometry is created until the Attack Animation Editor explicitly enables the locked reference.
  let gameDeps = null;

  function normalizeKey(value) {
    return String(value || '').trim().toLowerCase().replace(/[’']/g, '').replace(/_/g, '-').replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  }

  function normalizeGender(value) {
    const gender = String(value || '').trim().toLowerCase();
    return gender === 'female' || gender === 'f' ? 'female' : 'male';
  }

  function resolveAssetPath(path) {
    const raw = String(path || '');
    if (!raw) return raw;
    if (/^(?:https?:|data:|blob:|file:)/i.test(raw)) return raw;
    if (raw.startsWith('/')) return raw;
    if (raw.startsWith('assets/')) return new URL(raw, docsBase).href;
    return new URL(`assets/${raw.replace(/^\.\//, '')}`, docsBase).href;
  }

  function bodyColorHex(speciesId, bodyColors) {
    const reference = typeof global._dyeReferenceHexForSlot === 'function'
      ? global._dyeReferenceHexForSlot('A', speciesId)
      : '#7dc89a';
    const descriptor = bodyColors?.A;
    if (descriptor?.hex) return descriptor.hex;
    if (typeof global._resolveTargetRgbColor === 'function') {
      const rgb = global._resolveTargetRgbColor(descriptor, reference);
      if (Array.isArray(rgb)) {
        return '#' + rgb.slice(0, 3).map(value => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0')).join('');
      }
    }
    return reference;
  }

  function roleColor(role, speciesId, bodyColors) {
    const override = global.HobunjiBipedalMonsterAssembler?.materialForSpecies?.(speciesId, role); // Actor-only palette; preserves all ordinary hand defaults.
    if (override?.color) return override.color;
    const colors = profiles.data?.colors || {};
    if (role === 'bone') return colors.bone || '#D8C7A3';
    if (role === 'keratin') return colors.keratin || '#44484D';
    return bodyColorHex(speciesId, bodyColors);
  }

  const handSurfaceTextureCache = new Map(); // role/species/color -> shared authored CanvasTexture
  const handSurfaceSourcePromises = new Map(); // resolved PNG URL -> Promise<HTMLImageElement>

  function bodyReferenceHex(speciesId) {
    return typeof global._dyeReferenceHexForSlot === 'function'
      ? global._dyeReferenceHexForSlot('A', speciesId)
      : '#7dc89a';
  }

  function flatTintCanvas(hex) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 4;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = hex || '#808080';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return canvas;
  }

  function localHandPatternTintCanvas(img, targetHex) {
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
      console.warn('[ProceduralHandAttachments] local patterned tint fallback failed; using authored PNG unchanged:', error);
      return img;
    }
  }

  function loadHandSurfaceSource(sourcePath) {
    const resolvedPath = resolveAssetPath(sourcePath);
    if (handSurfaceSourcePromises.has(resolvedPath)) return handSurfaceSourcePromises.get(resolvedPath);
    const promise = new Promise((resolve, reject) => {
      const image = new Image();
      // Must be set before src: tinting reads the decoded PNG through getImageData().
      image.crossOrigin = 'anonymous';
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error(`Failed to load ${sourcePath} for procedural hands`));
      image.src = resolvedPath;
    }).catch(error => {
      handSurfaceSourcePromises.delete(resolvedPath);
      throw error;
    });
    handSurfaceSourcePromises.set(resolvedPath, promise);
    return promise;
  }

  function ensureHandSurfaceUvs(THREE, geometry) {
    if (!geometry?.getAttribute) return;
    const position = geometry.getAttribute('position');
    if (!position?.count) return;
    geometry.computeBoundingBox?.();
    const box = geometry.boundingBox;
    if (!box) return;

    // Stretch one copy of the authored PNG over the WHOLE mesh, rather than
    // box-projecting a fresh 0..1 copy onto every face. Pick the two largest
    // object-space dimensions so a thin hand/foot uses its broad silhouette.
    const axes = [
      { key: 'x', min: box.min.x, size: Math.max(1e-6, box.max.x - box.min.x) },
      { key: 'y', min: box.min.y, size: Math.max(1e-6, box.max.y - box.min.y) },
      { key: 'z', min: box.min.z, size: Math.max(1e-6, box.max.z - box.min.z) },
    ].sort((a, b) => b.size - a.size);
    const uAxis = axes[0], vAxis = axes[1];
    const read = (axis, i) => axis.key === 'x' ? position.getX(i) : axis.key === 'y' ? position.getY(i) : position.getZ(i);
    const uvs = new Float32Array(position.count * 2);
    for (let i = 0; i < position.count; i++) {
      uvs[i * 2] = Math.max(0, Math.min(1, (read(uAxis, i) - uAxis.min) / uAxis.size));
      uvs[i * 2 + 1] = Math.max(0, Math.min(1, (read(vAxis, i) - vAxis.min) / vAxis.size));
    }
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.userData = { ...(geometry.userData || {}), hobunjiStretchFitUvAxes: `${uAxis.key}${vAxis.key}` };
  }

  function handSurfaceTexture(THREE, role, speciesId, bodyColors) {
    if (role !== 'body' && role !== 'bone') return null;
    const referenceHex = bodyReferenceHex(speciesId);
    const isBody = role === 'body';
    const materialOverride = global.HobunjiBipedalMonsterAssembler?.materialForSpecies?.(speciesId, role); // Unique bipedal-monster surfaces when authored, otherwise the existing shared materials.
    const sourcePath = materialOverride?.texture || (isBody
      ? 'assets/textures/wavy_surface.png'
      : 'assets/textures/carved_smooth.png');
    const descriptor = materialOverride?.color
      ? { hex: materialOverride.color }
      : isBody
        ? (bodyColors?.A || { hex: referenceHex })
        : { hex: profiles.data?.colors?.bone || '#D8C7A3' };
    const resolvedHex = materialOverride?.color || (isBody ? bodyColorHex(speciesId, bodyColors) : descriptor.hex);
    const tintSpeciesId = materialOverride ? '' : isBody ? speciesId : '';
    const spriteTintMode = isBody && typeof global.bodyTintModeForSpecies === 'function'
      ? global.bodyTintModeForSpecies(speciesId)
      : 'shadeFill';
    const cacheKey = `${role}:${normalizeKey(speciesId)}:${sourcePath}:${spriteTintMode}:${String(resolvedHex).toLowerCase()}`; // Texture paths must not share caches across different monster materials.
    if (handSurfaceTextureCache.has(cacheKey)) return handSurfaceTextureCache.get(cacheKey);

    const textureName = `${normalizeKey(speciesId) || 'avatar'}_hand_${role}_${sourcePath.split('/').pop().replace(/\.png$/i, '')}`;
    const spritePngSurface = global.HobunjiSpritePngSurface || global.HobunjiPngPlaneUnlit;
    const texture = spritePngSurface?.configureTexture
      ? spritePngSurface.configureTexture(THREE, new THREE.CanvasTexture(flatTintCanvas(resolvedHex)), textureName)
      : new THREE.CanvasTexture(flatTintCanvas(resolvedHex));
    if (!spritePngSurface?.configureTexture) {
      texture.name = textureName;
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.needsUpdate = true;
    }
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.offset.set(0, 0);
    texture.repeat.set(1, 1);
    texture.userData = Object.assign({}, texture.userData, {
      hobunjiAuthoredSurfacePath: sourcePath,
      hobunjiAuthoredSurfaceState: 'flat-loading',
      hobunjiAuthoredSurfaceImageSize: 'none',
      hobunjiAuthoredSurfaceError: null,
    });
    handSurfaceTextureCache.set(cacheKey, texture);

    loadHandSurfaceSource(sourcePath).then(image => {
      let source = null;
      let sourceState = 'authored-png-raw-fallback';
      let sourceError = null;
      const spritePng = global.HobunjiSpritePngSurface;
      const tintSurfaceCanvas = spritePng?.tintSurfaceCanvas || spritePng?.tintBodyCanvas || global.getBodyTintedCanvas;
      if (typeof tintSurfaceCanvas === 'function') {
        try {
          source = tintSurfaceCanvas(image, sourcePath, descriptor, tintSpeciesId, 'A') || null;
          if (source) sourceState = 'authored-png-tinted';
        } catch (error) { sourceError = error; }
      }
      if (!source) {
        source = localHandPatternTintCanvas(image, resolvedHex);
        sourceState = source === image ? 'authored-png-raw-fallback' : 'authored-png-local-tint';
      }
      texture.image = source;
      texture.userData = Object.assign({}, texture.userData, {
        hobunjiAuthoredSurfaceState: sourceState,
        hobunjiAuthoredSurfaceImageSize: `${image.naturalWidth || image.width}x${image.naturalHeight || image.height}`,
        hobunjiAuthoredSurfaceError: sourceError ? String(sourceError?.message || sourceError) : null,
      });
      texture.needsUpdate = true;
    }).catch(error => {
      texture.userData = Object.assign({}, texture.userData, {
        hobunjiAuthoredSurfaceState: 'flat-load-failure',
        hobunjiAuthoredSurfaceError: String(error?.message || error),
      });
      console.warn('[ProceduralHandAttachments] authored hand surface PNG failed to load; flat fallback remains visible:', sourcePath, error);
    });
    return texture;
  }
  function markOutline(root) {
    root?.traverse?.(child => {
      if (!child.isMesh) return;
      if (child.userData?.noOutline === true) return;
      child.layers.enable(1);
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      for (const material of materials) {
        if (!material) continue;
        material.side = child.material?.constructor?.DoubleSide || material.side;
      }
      global.HobunjiOutlines?.markMaterialSeamId?.(child);
    });
  }

  function disposeObjectResources(root) {
    root?.traverse?.(child => {
      child.geometry?.dispose?.();
      const materials = Array.isArray(child.material) ? child.material : (child.material ? [child.material] : []);
      for (const material of materials) material?.dispose?.();
    });
  }

  function meshHandRoles(mesh) {
    const materials = Array.isArray(mesh?.material) ? mesh.material : [mesh?.material]; // Used to classify GLTFLoader's one-mesh-per-material parrot primitives.
    return materials.filter(Boolean).map(material => material.userData?.hobunjiHandRole || null);
  }

  function trimmedShellIndexBelowY(THREE, geometry, maxY) {
    const position = geometry?.getAttribute?.('position'); // Supplies model-local Y values for separating the hand end of the continuous body/wing primitive.
    const sourceIndex = geometry?.getIndex?.(); // Preserves the full index for colour and portrait-aware depth draws.
    if (!position?.count || !sourceIndex?.array?.length || !Number.isFinite(maxY)) return null;

    const kept = []; // Becomes the shell-only triangle list used during the inverted-hull render pass.
    const source = sourceIndex.array;
    for (let offset = 0; offset + 2 < source.length; offset += 3) {
      const a = source[offset], b = source[offset + 1], c = source[offset + 2];
      const triangleMaxY = Math.max(position.getY(a), position.getY(b), position.getY(c)); // Rejects shell triangles that cross upward into the portrait-covered arm/wing continuation.
      if (triangleMaxY <= maxY) kept.push(a, b, c);
    }
    if (kept.length === 0 || kept.length === source.length) return null;

    const IndexArray = source.constructor; // Retains the GLB's existing Uint16/Uint32 index width.
    const shellIndex = new THREE.BufferAttribute(new IndexArray(kept), 1); // Swapped in only for this mesh's shell draw by procedural-hand-outline-parity.js.
    geometry.setAttribute('hobunjiShellIndexStorage', shellIndex); // Keeps the alternate GPU buffer owned by/disposable with this cloned geometry.
    return shellIndex;
  }

  function configureParrotBodyShell(THREE, root) {
    let keratinMaxY = -Infinity; // Derives the hand/wing boundary from the highest modeled keratin digit instead of a hard-coded export coordinate.
    root?.traverse?.(child => {
      if (!child?.isMesh || !meshHandRoles(child).includes('keratin')) return;
      child.geometry?.computeBoundingBox?.();
      keratinMaxY = Math.max(keratinMaxY, Number(child.geometry?.boundingBox?.max?.y));
    });
    if (!Number.isFinite(keratinMaxY)) return null;

    const maxShellY = keratinMaxY + PARROT_BODY_SHELL_Y_PADDING; // Leaves a small overlap above the digits so the hand shell closes beneath the portrait art.
    let sourceTriangles = 0; // Diagnostic total for the continuous body/wing primitive before shell trimming.
    let shellTriangles = 0; // Diagnostic total retained around the visible hand after trimming.
    let trimmedMeshes = 0; // Diagnostic count; the current parrot export contains one body/wing primitive per hand.
    root?.traverse?.(child => {
      if (!child?.isMesh || !meshHandRoles(child).includes('body')) return;
      const sourceIndex = child.geometry?.getIndex?.(); // Counts and preserves the full body/wing colour geometry.
      const shellIndex = trimmedShellIndexBelowY(THREE, child.geometry, maxShellY); // Contains only the exposed hand end for shell rendering.
      if (!sourceIndex || !shellIndex) return;
      child.userData = { ...child.userData, hobunjiShellIndex: shellIndex };
      sourceTriangles += sourceIndex.count / 3;
      shellTriangles += shellIndex.count / 3;
      trimmedMeshes++;
    });
    return trimmedMeshes > 0 ? { axis: 'local-y', maxShellY, sourceTriangles, shellTriangles, trimmedMeshes } : null;
  }

  function loaderForThree(THREE) {
    if (typeof THREE?.GLTFLoader === 'function') return Promise.resolve(new THREE.GLTFLoader());
    if (/\/tools\/animation-author\//.test(location.pathname)) {
      const configuredThreeUrl = global.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar?.threeModuleUrl || 'https://esm.sh/three@0.128.0'; // Keeps the author's GLTF loader on the exact Three.js module version used by its preview scene.
      const version = configuredThreeUrl.match(/three@([0-9.]+)/)?.[1] || '0.128.0';
      return import(`https://esm.sh/three@${version}/examples/jsm/loaders/GLTFLoader.js?deps=three@${version}`)
        .then(module => new module.GLTFLoader());
    }
    return import('three/addons/loaders/GLTFLoader.js').then(module => new module.GLTFLoader());
  }

  function loadGlbScene(THREE, path) {
    const quality = global.GeometryQuality; // Gameplay quality settings choose a baked hand model without changing any rig transforms.
    const key = resolveAssetPath(path) + '|geometry:' + (quality?.getTier?.() || 'original'); // Isolate cached scenes by quality tier.
    if (glbCache.has(key)) return glbCache.get(key);
    const load = requested => loaderForThree(THREE).then(loader => new Promise((resolve, reject) => {
      loader.load(resolveAssetPath(requested), gltf => resolve(gltf?.scene || gltf), undefined, reject);
    }));
    const promise = (quality?.loadWithFallback ? quality.loadWithFallback(path, load) : load(path)).catch(error => {
      glbCache.delete(key);
      throw error;
    });
    glbCache.set(key, promise);
    return promise;
  }

  function cloneSceneWithOwnedResources(THREE, source, modelKey, model, speciesId, bodyColors) {
    const clone = source.clone(true);
    const remapped = new Map();
    clone.traverse(child => {
      if (!child.isMesh) return;
      if (child.geometry) {
        child.geometry = child.geometry.clone();
        ensureHandSurfaceUvs(THREE, child.geometry);
      }
      const replaceMaterial = material => {
        if (remapped.has(material)) return remapped.get(material);
        const role = model?.materialRoles?.[material?.name] || 'body';
        const isParrotWingLayer = modelKey === 'parrot' && role === 'body'; // Lets the portrait's opaque wing/clothing pixels cover the modeled wing continuation.
        const surfaceTexture = (role === 'body' || role === 'bone') ? handSurfaceTexture(THREE, role, speciesId, bodyColors) : null; // Body uses canvas.png; pachyderm/sloth bone-role claws/nails use carved_smooth.png.
        const materialName = material?.name || `${role}_hand_material`;
        const spritePngSurface = global.HobunjiSpritePngSurface || global.HobunjiPngPlaneUnlit;
        const next = spritePngSurface?.makeMaterial
          ? spritePngSurface.makeMaterial(THREE, surfaceTexture, materialName, {
              color: surfaceTexture ? 0xffffff : roleColor(role, speciesId, bodyColors),
              side: THREE.DoubleSide, // closed/turned hand geometry needs both sides; all other plane flags stay canonical
              depthWrite: !isParrotWingLayer,
            })
          : new THREE.MeshBasicMaterial({
              color: surfaceTexture ? 0xffffff : roleColor(role, speciesId, bodyColors),
              map: surfaceTexture,
              transparent: true,
              alphaTest: 0.001,
              side: THREE.DoubleSide,
              depthTest: true,
              depthWrite: !isParrotWingLayer,
              opacity: 1,
            });
        next.name = materialName;
        next.userData.hobunjiHandRole = role;
        next.userData.hobunjiHandSurfaceTexture = surfaceTexture ? (global.HobunjiBipedalMonsterAssembler?.materialForSpecies?.(speciesId, role)?.texture?.split('/').pop() || (role === 'bone' ? 'carved_smooth.png' : 'wavy_surface.png')) : null; // Mobile diagnostics report the actual species texture.
        next.userData.hobunjiPortraitOccludedWingLayer = isParrotWingLayer;
        remapped.set(material, next);
        return next;
      };
      child.material = Array.isArray(child.material) ? child.material.map(replaceMaterial) : replaceMaterial(child.material);
      const ownedMaterials = Array.isArray(child.material) ? child.material : [child.material]; // Used here to tag the already-split GLTFLoader primitive for render-pass routing.
      const isParrotWingMesh = modelKey === 'parrot'
        && ownedMaterials.length > 0
        && ownedMaterials.every(material => material?.userData?.hobunjiHandRole === 'body');
      if (isParrotWingMesh) {
        // The export combines the visible body-coloured hand and its portrait-covered
        // wing continuation in one primitive. Keep the colour draw depthWrite-disabled
        // so clothing wins, but replay that primitive into depth immediately before the
        // shell pass. Portrait depth blocks the hidden continuation while the exposed
        // hand writes the depth its inverted shell needs to remain a border, not a fill.
        child.userData = {
          ...child.userData,
          hobunjiHandRole: 'body-wing',
          hobunjiPortraitOccludedWingLayer: true,
          hobunjiOutlineOccluderDepthReplay: true,
        };
        child.layers.enable(OUTLINE_OCCLUDER_DEPTH_LAYER);
        // Joining layer 4 alone also repaints colour during its replay. Register
        // this material for the same temporary depth-only state as the portraits.
        global.PngPlaneOutlineOccluder?.registerDepthMesh?.(child);
      }
      child.castShadow = true;
      child.receiveShadow = true;
      if (child.userData?.noOutline !== true) child.layers.enable(1);
    });
    const parrotBodyShellTrim = modelKey === 'parrot' ? configureParrotBodyShell(THREE, clone) : null; // Used by runtime diagnostics to confirm geometry-level clothing protection.
    if (parrotBodyShellTrim) clone.userData.parrotBodyShellTrim = parrotBodyShellTrim;
    return clone;
  }

  async function buildGlbHand(THREE, modelKey, model, options, side) {
    const source = await loadGlbScene(THREE, model.glb);
    if (!source) throw new Error(`Hand GLB had no scene: ${model.glb}`);
    const clone = cloneSceneWithOwnedResources(THREE, source, modelKey, model, options.speciesId, options.bodyColors);

    // Measure only to preserve the existing hand-height normalization. Do NOT
    // recenter the clone: the GLB's own 0,0,0 is the authored grip/origin and is
    // therefore the point that must land on the tool socket.
    clone.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(clone);
    const size = bounds.getSize(new THREE.Vector3());
    const rawHeight = Math.max(0.000001, size.y);
    const modelScale = Number(model.scale) > 0 ? Number(model.scale) : 1;
    const speciesScale = Number(options.speciesScale) > 0 ? Number(options.speciesScale) : 1;
    const canonicalFit = options.baseTargetHeight / rawHeight;
    const finalScale = canonicalFit * modelScale * speciesScale;

    // mirrorX=true means the source is the authored LEFT hand: left keeps the
    // source geometry and right mirrors it across local X. false reverses that.
    const sourceIsLeft = model.mirrorX !== false;
    const mirrorSign = side === 'right'
      ? (sourceIsLeft ? -1 : 1)
      : (sourceIsLeft ? 1 : -1);
    clone.scale.set(finalScale * mirrorSign, finalScale, finalScale);

    const group = new THREE.Group();
    group.name = `${side}_hand_visual`;
    group.add(clone);
    if (side === 'right') group.rotation.y = THREE.MathUtils.degToRad(RIGHT_SHOULDER_AXIS_TWIST_DEG);
    group.userData.handModelKey = modelKey;
    group.userData.modelScale = modelScale;
    group.userData.speciesScale = speciesScale;
    group.userData.canonicalFit = canonicalFit;
    group.userData.authoredOriginPreserved = true;
    group.userData.wristPoint = modelWristPoint(modelKey, finalScale, mirrorSign, side, new THREE.Vector3()); // Actual proximal cap, not the GLB/palm origin.
    group.userData.shoulderAxisTwistDeg = side === 'right' ? RIGHT_SHOULDER_AXIS_TWIST_DEG : 0;
    group.userData.parrotBodyShellTrim = clone.userData.parrotBodyShellTrim || null;
    markOutline(group);
    return group;
  }

  function buildPaperHandReference(THREE) {
    const root = new THREE.Group(); // Stable hand-local scaffold for visually describing poses without depending on a particular GLB's topology.
    root.name = 'right_hand_paper_reference';
    root.userData.lockedReference = true;
    root.userData.referenceShape = 'folded-paper-grasp';
    root.userData.editable = false;

    function plane(name, width, height) {
      const geometry = new THREE.PlaneGeometry(width, height);
      const material = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        wireframe: true,
        transparent: true,
        opacity: 0.92,
        depthTest: false,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      material.name = 'paper_hand_xray_wire';
      material.toneMapped = false;
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = name;
      mesh.renderOrder = 10000;
      mesh.frustumCulled = false;
      return mesh;
    }

    const gripOrb = new THREE.Mesh( // Blue origin marker belongs to the paper rig itself so calibration never depends on the hidden weapon marker.
      new THREE.SphereGeometry(0.16, 14, 10),
      new THREE.MeshBasicMaterial({
        color: 0x60a5fa,
        transparent: true,
        opacity: 0.98,
        depthTest: false,
        depthWrite: false,
      }),
    );
    gripOrb.name = 'paperHandGripOrb';
    gripOrb.userData.paperHandCalibrationOrigin = true;
    gripOrb.renderOrder = 10001;
    gripOrb.frustumCulled = false;
    root.add(gripOrb); // Local 0,0,0 is the exact neutral paper-hand socket/origin the GLB is calibrated against.

    // Match the real hand-model convention exactly: wrist/origin is at the
    // upper-middle edge of the palm and fingers extend local -Y. The previous
    // paper guide extended +Y and falsely suggested the opposite proximal axis.
    const palm = plane('paperPalm', 0.54, 0.46);
    palm.position.set(0, -0.23, 0);
    root.add(palm);

    const finger1Pivot = new THREE.Group();
    finger1Pivot.name = 'paperFinger1Pivot';
    finger1Pivot.position.set(0, -0.46, 0.01);
    finger1Pivot.rotation.x = THREE.MathUtils.degToRad(-18);
    const finger1 = plane('paperFinger1', 0.36, 0.18);
    finger1.position.y = -0.09;
    finger1Pivot.add(finger1);
    root.add(finger1Pivot);

    const finger2Pivot = new THREE.Group();
    finger2Pivot.name = 'paperFinger2Pivot';
    finger2Pivot.position.set(0, -0.18, 0);
    finger2Pivot.rotation.x = THREE.MathUtils.degToRad(-28);
    const finger2 = plane('paperFinger2', 0.33, 0.16);
    finger2.position.y = -0.08;
    finger2Pivot.add(finger2);
    finger1Pivot.add(finger2Pivot);

    const finger3Pivot = new THREE.Group();
    finger3Pivot.name = 'paperFinger3Pivot';
    finger3Pivot.position.set(0, -0.16, 0);
    finger3Pivot.rotation.x = THREE.MathUtils.degToRad(-34);
    const finger3 = plane('paperFinger3', 0.29, 0.13);
    finger3.position.y = -0.065;
    finger3Pivot.add(finger3);
    finger2Pivot.add(finger3Pivot);

    const thumb1Pivot = new THREE.Group();
    thumb1Pivot.name = 'paperThumb1Pivot';
    thumb1Pivot.position.set(0.28, -0.18, 0.015); // Canonical source-left thumb; right-hand mirroring is applied to the whole reference below.
    thumb1Pivot.rotation.x = THREE.MathUtils.degToRad(-20);
    thumb1Pivot.rotation.z = THREE.MathUtils.degToRad(-52);
    const thumb1 = plane('paperThumb1', 0.16, 0.17);
    thumb1.position.y = -0.085;
    thumb1Pivot.add(thumb1);
    root.add(thumb1Pivot);

    const thumb2Pivot = new THREE.Group();
    thumb2Pivot.name = 'paperThumb2Pivot';
    thumb2Pivot.position.set(0, -0.17, 0);
    thumb2Pivot.rotation.x = THREE.MathUtils.degToRad(-34);
    thumb2Pivot.rotation.z = THREE.MathUtils.degToRad(-12);
    const thumb2 = plane('paperThumb2', 0.14, 0.13);
    thumb2.position.y = -0.065;
    thumb2Pivot.add(thumb2);
    thumb1Pivot.add(thumb2Pivot);

    root.visible = false;
    return root;
  }

  function buildFallbackHand(THREE, size, color, side, sourceIsLeft, speciesId, bodyColors) {
    const geometry = new THREE.SphereGeometry(size * 0.42, 14, 10);
    geometry.scale(0.72, 1, 0.55);
    ensureHandSurfaceUvs(THREE, geometry); // Fallback hands use the same single-copy stretch projection as GLB hands.
    const bodyTexture = handSurfaceTexture(THREE, 'body', speciesId, bodyColors); // Generated fallback hands use the same canvas.png body surface as GLB hands.
    const materialName = `${normalizeKey(speciesId) || 'avatar'}_hand_body`;
    const spritePngSurface = global.HobunjiSpritePngSurface || global.HobunjiPngPlaneUnlit;
    const material = spritePngSurface?.makeMaterial
      ? spritePngSurface.makeMaterial(THREE, bodyTexture, materialName, {
          color: bodyTexture ? 0xffffff : color,
          side: THREE.DoubleSide,
        })
      : new THREE.MeshBasicMaterial({
          color: bodyTexture ? 0xffffff : color,
          map: bodyTexture,
          transparent: true,
          alphaTest: 0.001,
          side: THREE.DoubleSide,
          depthTest: true,
          depthWrite: true,
          opacity: 1,
        });
    material.name = materialName;
    material.userData.hobunjiHandRole = 'body';
    material.userData.hobunjiHandSurfaceTexture = 'canvas.png';
    const mesh = new THREE.Mesh(geometry, material);
    const sign = side === 'right' ? (sourceIsLeft ? -1 : 1) : (sourceIsLeft ? 1 : -1);
    mesh.scale.x = sign;
    const group = new THREE.Group();
    group.add(mesh);
    markOutline(group);
    return group;
  }

  function attach(THREE, parent, options = {}) {
    if (!THREE || !parent) return null;
    const speciesId = normalizeKey(options.speciesId);
    if (!speciesId || !profiles.modelKeyForSpecies?.(speciesId)) return null;
    const gender = normalizeGender(options.gender);
    const modelHeight = Number(options.modelHeight) || 0.9;
    const limbModelHeight = Number(options.avatarRoot?.userData?.limbModelHeight) || modelHeight; // Geometry is calibrated independently of child height and arm reach.
    const handAttachX = Number.isFinite(Number(options.handAttachX)) ? Number(options.handAttachX) : -modelHeight * 0.28;
    const handAttachY = Number.isFinite(Number(options.handAttachY)) ? Number(options.handAttachY) : modelHeight * 0.45;

    const root = new THREE.Group();
    root.name = `${options.name || 'avatar'}_procedural_hands`;
    parent.add(root);

    const sockets = {};
    for (const side of ['left', 'right']) {
      const socket = new THREE.Group();
      socket.name = `${side}_hand_socket`;
      const guide = new THREE.AxesHelper(Math.max(0.035, modelHeight * 0.09));
      guide.name = `${side}_hand_grip_axes`;
      guide.visible = showGripGuides;
      guide.renderOrder = 60;
      guide.traverse?.(child => {
        if (child.material) {
          child.material.depthTest = false;
          child.material.depthWrite = false;
        }
      });
      socket.add(guide);

      const calibration = new THREE.Group(); // Owns ONLY the per-GLB handFromTool transform so shoulder-follow can never overwrite model calibration.
      calibration.name = `${side}_hand_calibration`;
      socket.add(calibration);
      root.add(socket);
      const partScale = global.HobunjiCharacterRigScale; // The visual follows live axis edits around the original grip.
      partScale?.installPartScaleAxes?.(THREE, socket, parent, () => partScale.partScaleAxesFor?.(speciesId, gender, 'hand'), true);
      sockets[side] = { socket, calibration, guide, visual: null, wristPoint:new THREE.Vector3(), toolCalibrationEnabled: false }; // Cached model-specific cap in calibrated visual-local units.
    }

    const paperReferenceSocket = new THREE.Group(); // Raw primary-grip target frame. Unlike the GLB hand socket, hand-model calibration must never move this.
    paperReferenceSocket.name = 'right_hand_paper_reference_socket';
    root.add(paperReferenceSocket);
    let paperGuide = null; // Created lazily only when the standalone editor enables the reference.
    let paperGuidePlaced = false; // Prevents a newly-enabled guide flashing at the avatar origin before the frame driver supplies the raw target.

    const state = {
      disposed: false,
      loadGeneration: 0,
      modelKey: null,
      modelScale: 1,
      speciesScale: 1,
      effectiveScale: 1,
      glb: null,
      loadError: null,
    };

    const idlePositions = { // Reused authored attachment points copied into free-hand sockets every fallback frame.
      left: new THREE.Vector3(-handAttachX, handAttachY, 0),
      right: new THREE.Vector3(handAttachX, handAttachY, 0),
    };
    const idleQuaternion = new THREE.Quaternion().setFromEuler( // Reused authored medial frame composed with each fallback rotation below.
      new THREE.Euler(0, THREE.MathUtils.degToRad(IDLE_MEDIAL_YAW_DEG), 0, 'YXZ'),
    );
    const fallbackOffset = new THREE.Vector3(); // Reused local position offset keeps free-hand animation allocation-free.
    const fallbackEuler = new THREE.Euler(0, 0, 0, 'YXZ'); // Reused temporary Euler converts procedural degrees to a quaternion.
    const fallbackQuaternion = new THREE.Quaternion(); // Reused locomotion rotation composed after idleQuaternion.

    function setSideIdle(side, fallbackPose = null) {
      const rec = sockets[side];
      applyToolCalibration(side, null); // handFromTool calibration belongs only to a held-item attachment, never the free-hand idle pose.
      const position = fallbackPose?.position || {}; // Optional local locomotion offset applied only while this side has no attachment owner.
      const rotation = fallbackPose?.rotationDeg || {}; // Optional idle/walk rotation composed after the authored medial hand frame.
      fallbackOffset.set(
        Number(position.x) || 0,
        Number(position.y) || 0,
        Number(position.z) || 0,
      );
      fallbackEuler.set(
        THREE.MathUtils.degToRad(Number(rotation.pitch) || 0),
        THREE.MathUtils.degToRad(Number(rotation.yaw) || 0),
        THREE.MathUtils.degToRad(Number(rotation.roll) || 0),
        'YXZ',
      );
      fallbackQuaternion.setFromEuler(fallbackEuler);
      rec.socket.position.copy(idlePositions[side]).add(fallbackOffset);
      rec.socket.quaternion.copy(idleQuaternion).multiply(fallbackQuaternion);
      rec.socket.scale.set(1, 1, 1); // Calibration workspace may counter parent scale; ordinary idle/runtime ownership always returns sockets to unit local scale.
      rec.socket.visible = true;
      rec.socket.updateMatrix?.();
      rec.socket.updateMatrixWorld?.(true);
    }

    function useIdlePose(fallbackPoses = null) {
      setSideIdle('left', fallbackPoses?.left || null);
      setSideIdle('right', fallbackPoses?.right || null);
    }

    function installVisual(side, visual) {
      const rec = sockets[side];
      if (rec.visual) {
        rec.calibration.remove(rec.visual);
        disposeObjectResources(rec.visual);
      }
      rec.visual = visual;
      if (visual?.userData?.wristPoint) rec.wristPoint.copy(visual.userData.wristPoint);
      else rec.wristPoint.set(0,0,0);
      if (visual) {
        visual.name = `${side}_hand_visual`; // Fallback and GLB visuals share the same stable name for outline rescans.
        rec.calibration.add(visual); // The visual is downstream of model calibration; socket orientation remains owned by grip/shoulder systems.
        markOutline(visual); // Reassert layer 1 after every visual replacement, including the left hand.
        if (typeof options.onHandVisualReplaced === 'function') {
          try { options.onHandVisualReplaced(side, visual); } // Handles async fallback-to-GLB swaps without a permanent preview polling loop.
          catch (error) { console.warn('[ProceduralHandAttachments] visual replacement callback failed:', error); }
        }
      }
      rec.guide.visible = showGripGuides;
    }

    function profileValues() {
      const modelKey = profiles.modelKeyForSpecies(speciesId);
      const model = modelKey ? profiles.data?.models?.[modelKey] || null : null;
      const modelScale = Number(model?.scale) > 0 ? Number(model.scale) : 1;
      const speciesScale = Number(profiles.speciesScaleFor?.(speciesId, gender)) || 1;
      return { modelKey, model, modelScale, speciesScale, effectiveScale: modelScale * speciesScale };
    }

    function applyToolCalibration(side, authored = null) {
      const rec = sockets[side];
      if (!rec?.calibration) return false;
      if (!authored) {
        rec.toolCalibrationEnabled = false;
        rec.calibration.position.set(0, 0, 0);
        rec.calibration.quaternion.identity();
      } else {
        const p = authored.position || {};
        const q = authored.rotationQuaternion || null;
        rec.toolCalibrationEnabled = true;
        rec.calibration.position.set(
          Number(p.x) || 0,
          Number(p.y) || 0,
          Number(p.z) || 0,
        );
        if (q && [q.x, q.y, q.z, q.w].every(value => Number.isFinite(Number(value)))) {
          rec.calibration.quaternion.set(Number(q.x), Number(q.y), Number(q.z), Number(q.w)).normalize();
        } else {
          const r = authored.rotationDeg || {};
          rec.calibration.quaternion.setFromEuler(new THREE.Euler(
            THREE.MathUtils.degToRad(Number(r.pitch) || 0),
            THREE.MathUtils.degToRad(Number(r.yaw) || 0),
            THREE.MathUtils.degToRad(Number(r.roll) || 0),
            'YXZ',
          ));
        }
      }
      rec.calibration.updateMatrix?.();
      rec.calibration.updateMatrixWorld?.(true);
      return true;
    }

    function syncPaperHandGuide(values = profileValues()) {
      if (!showPaperHandGuide && !paperGuide) return; // Zero gameplay geometry/cost while the editor-only toggle has never been used.
      if (!paperGuide) {
        paperGuide = buildPaperHandReference(THREE);
        paperGuide.rotation.y = THREE.MathUtils.degToRad(RIGHT_SHOULDER_AXIS_TWIST_DEG); // Matches the rendered right-hand visual's fixed source-hand twist.
        paperReferenceSocket.add(paperGuide);
      }
      const calibrationMode = global.HobunjiAttackEditorHandCalibrationMode?.active === true;
      const targetHeight = limbModelHeight
        * (Number(profiles.data?.handHeightFraction) || 0.12)
        * (calibrationMode ? (Number(values.speciesScale) || 1) : (Number(values.effectiveScale) || 1)); // Calibration reference excludes GLB model scale so model scale can actually be judged against it.
      const sourceIsLeft = values.model?.mirrorX !== false;
      const mirrorSign = calibrationMode ? -1 : (sourceIsLeft ? -1 : 1); // Calibration paper is a fixed canonical right hand; GLB handedness/mirroring changes only the model.
      paperGuide.scale.set(targetHeight * mirrorSign, targetHeight, targetHeight);
      paperGuide.visible = showPaperHandGuide && paperGuidePlaced;
      paperGuide.updateMatrix?.();
    }

    function setPaperHandGuideVisible(value) {
      showPaperHandGuide = !!value;
      syncPaperHandGuide(profileValues());
    }

    function hidePaperHandGuideTarget() {
      paperGuidePlaced = false;
      if (paperGuide) paperGuide.visible = false;
    }

    function installFallback(values) {
      const baseTargetHeight = limbModelHeight * (Number(profiles.data?.handHeightFraction) || 0.12);
      const sourceIsLeft = values.model?.mirrorX !== false;
      const color = bodyColorHex(speciesId, options.bodyColors);
      for (const side of ['left', 'right']) {
        const visual=buildFallbackHand(THREE, baseTargetHeight * values.effectiveScale, color, side, sourceIsLeft, speciesId, options.bodyColors);
        const cap=HAND_WRIST_LANDMARKS[values.modelKey];
        const mirrorSign=side==='right'?(sourceIsLeft?-1:1):(sourceIsLeft?1:-1);
        // Pre-load and loaded reach agree; the placeholder sphere never changes anatomy.
        visual.userData.wristPoint=modelWristPoint(values.modelKey,baseTargetHeight*values.effectiveScale/(cap?.height||1),mirrorSign,side,new THREE.Vector3());
        installVisual(side,visual);
      }
    }

    async function refreshModelProfile() {
      const generation = ++state.loadGeneration;
      const values = profileValues();
      state.modelKey = values.modelKey;
      state.modelScale = values.modelScale;
      state.speciesScale = values.speciesScale;
      state.effectiveScale = values.effectiveScale;
      state.glb = values.model?.glb || null;
      state.loadError = null;
      installFallback(values);
      syncPaperHandGuide(values); // Profile/model-scale changes keep the locked scaffold aligned without animating its folded segments.
      if (!values.model?.glb) return;

      const baseTargetHeight = limbModelHeight * (Number(profiles.data?.handHeightFraction) || 0.12);
      try {
        const built = await Promise.all(['left', 'right'].map(async side => [
          side,
          await buildGlbHand(THREE, values.modelKey, values.model, {
            speciesId,
            bodyColors: options.bodyColors,
            baseTargetHeight,
            speciesScale: values.speciesScale,
          }, side),
        ]));
        if (state.disposed || generation !== state.loadGeneration) {
          for (const [, visual] of built) disposeObjectResources(visual);
          return;
        }
        for (const [side, visual] of built) installVisual(side, visual);
      } catch (error) {
        if (state.disposed || generation !== state.loadGeneration) return;
        state.loadError = error?.message || String(error);
        console.warn(`[ProceduralHandAttachments] model load failed for ${speciesId}:`, error);
      }
    }

    const wristRotationScratch = new THREE.Quaternion(); // Reused by predictive grip queries and live wrist diagnostics.
    const wristInverseScratch = new THREE.Quaternion();
    const wristEulerScratch = new THREE.Euler(0,0,0,'YXZ');
    function calibrationRotation(calibration, out) {
      const q=calibration?.rotationQuaternion;
      if(q&&[q.x,q.y,q.z,q.w].every(Number.isFinite))return out.set(q.x,q.y,q.z,q.w).normalize();
      const r=calibration?.rotationDeg||{};
      return out.setFromEuler(wristEulerScratch.set(THREE.MathUtils.degToRad(Number(r.pitch)||0),THREE.MathUtils.degToRad(Number(r.yaw)||0),THREE.MathUtils.degToRad(Number(r.roll)||0),'YXZ'));
    }
    // Returns the wrist's displacement from the palm/grip socket in the
    // socket parent's local coordinates. Includes the model alignment and
    // the same matrix-only nonuniform part-size correction as the visible GLB.
    // Undefined calibration = current visual; null = a neutral free hand.
    function copyWristOffsetLocal(side, out, rotation = null, calibration = undefined) {
      const rec=sockets[side];
      if(!rec||!out)return null;
      const socket=rec.socket;
      out.copy(rec.wristPoint);
      if(calibration===undefined){
        rec.calibration.updateMatrix();
        out.applyMatrix4(rec.calibration.matrix);
      }else if(calibration){
        out.applyQuaternion(calibrationRotation(calibration,wristRotationScratch));
        const p=calibration.position||{};
        out.x+=Number(p.x)||0;out.y+=Number(p.y)||0;out.z+=Number(p.z)||0;
      }
      socket.updateMatrix(); // Publishes the same body/part-axis compensation used for rendering.
      if(rotation){
        // M = C * R * S; recover C through the current socket matrix, then
        // evaluate C * R_candidate * S without moving the actual grip node.
        out.multiply(socket.scale).applyQuaternion(rotation).applyQuaternion(wristInverseScratch.copy(socket.quaternion).invert());
        out.x/=socket.scale.x||1;out.y/=socket.scale.y||1;out.z/=socket.scale.z||1;
      }
      const e=socket.matrix.elements,x=out.x,y=out.y,z=out.z;
      return out.set(e[0]*x+e[4]*y+e[8]*z,e[1]*x+e[5]*y+e[9]*z,e[2]*x+e[6]*y+e[10]*z);
    }
    const rightWristBasis = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(RIGHT_SHOULDER_AXIS_TWIST_DEG)); // Fixed visual twist used by the wrist constraint.
    const tempParentQuaternion = new THREE.Quaternion();
    function placePaperHandGuideWorld(worldPosition, worldQuaternion) {
      if (!showPaperHandGuide || !worldPosition || !worldQuaternion) {
        hidePaperHandGuideTarget();
        return false;
      }
      syncPaperHandGuide(profileValues());
      if (!paperGuide) return false;
      parent.updateWorldMatrix?.(true, false);
      const localPosition = worldPosition.clone();
      parent.worldToLocal(localPosition);
      parent.getWorldQuaternion(tempParentQuaternion);
      const localQuaternion = tempParentQuaternion.clone().invert().multiply(worldQuaternion);
      paperReferenceSocket.position.copy(localPosition);
      paperReferenceSocket.quaternion.copy(localQuaternion);
      paperReferenceSocket.visible = true;
      paperReferenceSocket.updateMatrix?.();
      paperReferenceSocket.updateMatrixWorld?.(true);
      paperGuidePlaced = true;
      paperGuide.visible = true;
      return true;
    }

    function placeHandWorld(side, worldPosition, worldQuaternion, modelCalibration = null) {
      const rec = sockets[side];
      if (!rec || !worldPosition || !worldQuaternion) return false;
      applyToolCalibration(side, modelCalibration); // Uses the frame driver's exact selected-model calibration; this rig never resolves a second model identity.
      parent.updateWorldMatrix?.(true, false);
      const localPosition = worldPosition.clone();
      parent.worldToLocal(localPosition);
      parent.getWorldQuaternion(tempParentQuaternion);
      const localQuaternion = tempParentQuaternion.clone().invert().multiply(worldQuaternion);
      rec.socket.position.copy(localPosition);
      rec.socket.quaternion.copy(localQuaternion);
      rec.socket.scale.set(1, 1, 1); // Ordinary held-item placement must clear calibration-workspace scale cancellation.
      rec.socket.visible = true;
      rec.socket.updateMatrix?.();
      rec.socket.updateMatrixWorld?.(true);
      return true;
    }

    const calibrationParentWorldQuaternion = new THREE.Quaternion(); // Scale-free parent orientation used only by the isolated editor calibration workspace.
    const calibrationParentWorldScale = new THREE.Vector3(); // Cancels avatar/species/world scaling so the GLB and paper reference share one neutral visual frame.
    function hierarchyWorldQuaternionScaleFree(node, target) {
      const chain = []; // Avoids matrix decomposition under non-uniform ancestor scale.
      for (let cursor = node; cursor?.isObject3D; cursor = cursor.parent) chain.push(cursor);
      target.identity();
      for (let i = chain.length - 1; i >= 0; i -= 1) target.multiply(chain[i].quaternion);
      return target.normalize();
    }

    function placeCalibrationPreviewWorld(worldPosition, worldQuaternion, modelCalibration = null) {
      const rec = sockets.right;
      if (!rec || !worldPosition || !worldQuaternion) return false;
      showPaperHandGuide = true; // Calibration mode has exactly one invariant reference and never allows it to disappear.
      syncPaperHandGuide(profileValues());
      if (!paperGuide) return false;

      parent.updateWorldMatrix?.(true, false);
      const localPosition = worldPosition.clone();
      parent.worldToLocal(localPosition);
      hierarchyWorldQuaternionScaleFree(parent, calibrationParentWorldQuaternion);
      const localQuaternion = calibrationParentWorldQuaternion.clone().invert().multiply(worldQuaternion).normalize();

      parent.getWorldScale(calibrationParentWorldScale);
      const invX = Math.abs(calibrationParentWorldScale.x) > 1e-8 ? 1 / Math.abs(calibrationParentWorldScale.x) : 1;
      const invY = Math.abs(calibrationParentWorldScale.y) > 1e-8 ? 1 / Math.abs(calibrationParentWorldScale.y) : 1;
      const invZ = Math.abs(calibrationParentWorldScale.z) > 1e-8 ? 1 / Math.abs(calibrationParentWorldScale.z) : 1;

      rec.socket.position.copy(localPosition);
      rec.socket.quaternion.copy(localQuaternion);
      rec.socket.scale.set(invX, invY, invZ); // Keeps the calibration view independent of avatar/species parent scale.
      rec.socket.visible = true;
      applyToolCalibration('right', modelCalibration);

      sockets.left.socket.visible = false; // Calibration is a single selected-GLB workflow, not a two-hand animation preview.
      paperReferenceSocket.position.copy(localPosition);
      paperReferenceSocket.quaternion.copy(localQuaternion);
      paperReferenceSocket.scale.set(invX, invY, invZ);
      paperReferenceSocket.visible = true;
      paperGuidePlaced = true;
      paperGuide.visible = true;

      rec.socket.updateMatrix?.();
      rec.socket.updateMatrixWorld?.(true);
      paperReferenceSocket.updateMatrix?.();
      paperReferenceSocket.updateMatrixWorld?.(true);
      return true;
    }

    function setSideVisible(side, visible) {
      if (sockets[side]) sockets[side].socket.visible = !!visible;
    }

    useIdlePose();
    installFallback(profileValues());
    refreshModelProfile();

    const unsubscribe = profiles.subscribe?.((_data, change) => {
      if (change?.kind === 'hand-transform') {
        syncPaperHandGuide(profileValues()); // Calibration itself is applied authoritatively by the next frame-driver sync.
        return;
      }
      refreshModelProfile();
    });

    let poseOwner=null, poseProvider=null; // Scoped procedural actions share the normal hand driver and its render-time synchronization.
    const api = {
      setPoseProvider(owner, provider) { if(provider || poseOwner===owner){poseOwner=provider?owner:null;poseProvider=provider||null;} },
      applyOwnedPose() { if(!poseProvider)return false;poseProvider(api);return true; },
      group: root,
      parent,
      avatarRoot: options.avatarRoot || null,
      speciesId,
      gender,
      armLengthForSide(side) {
        const anatomy = options.avatarRoot?.userData; // Cached rendered reach shared by player and NPC dance poses.
        const reach = Number(anatomy?.armLengthBySide?.[side] ?? anatomy?.scaledArmLength); // Already in the sockets' local units; never multiply by portrait height again.
        return Number.isFinite(reach) && reach > 0 ? reach : modelHeight * 0.29;
      },
      placeHandWorld,
      copyWristOffsetLocal,
      copyNeutralWristOffsetLocal(side,out) {
        return copyWristOffsetLocal(side,out,idleQuaternion,null); // The reference pose is the authored relaxed hand, not any live combat rotation.
      },
      copyWristLocal(side,out) {
        const rec=sockets[side];
        return rec&&copyWristOffsetLocal(side,out) ? out.add(rec.socket.position) : null;
      },
      copyPredictedWristBasis(side,out,calibration) {
        if(!sockets[side]||!out)return null;
        calibrationRotation(calibration,out);
        if(side==='right')out.multiply(rightWristBasis);
        return out;
      },
      placeCalibrationPreviewWorld,
      setSideIdle,
      setSideVisible,
      useIdlePose,
      applyToolCalibration,
      copyGripWristBasis(side, out, calibrationSide = side) {
        // The rendered hand includes model alignment and the right-hand half-turn.
        // Expose its rotational basis read-only; grip/model calibration remain separately owned.
        const rec = sockets[calibrationSide]; // Both hands use the same selected model calibration; the source side can already be placed.
        if (!rec || !out) return null;
        out.copy(rec.calibration.quaternion);
        if (side === 'right') out.multiply(rightWristBasis);
        return out;
      },
      refreshModelProfile,
      setPaperHandGuideVisible, // Public only so the standalone editor can lazily toggle its locked x-ray reference.
      placePaperHandGuideWorld, // Frame driver supplies the UNCALIBRATED primary-grip frame so calibration sliders move the GLB against this fixed scaffold.
      hidePaperHandGuideTarget,
      dispose() {
        if (state.disposed) return;
        state.disposed = true;
        state.loadGeneration++;
        unsubscribe?.();
        activeRigs.delete(api);
        parent.remove(root);
        disposeObjectResources(root);
      },
      getDebug() {
        const activeVisual = sockets.right.visual || sockets.left.visual; // Surfaces the currently installed GLB's shell trim in mobile-readable hand diagnostics.
        return {
          speciesId,
          gender,
          mode: 'direct-tool-attachments',
          poseOwner,
          noArmIK: true,
          authoredGlbOriginPreserved: true,
          wristLandmarkSource: 'measured-proximal-cap',
          wristLandmarks: Object.fromEntries(['left','right'].map(side=>[side,{...sockets[side].wristPoint}])), // On-demand editor/mobile diagnostics only.
          modelKey: state.modelKey,
          modelScale: state.modelScale,
          speciesScale: state.speciesScale,
          effectiveScale: state.effectiveScale,
          glb: state.glb,
          loadError: state.loadError,
          fallbackPoseInput: 'per-side-local-offset',
          toolCalibrationOwner: 'dedicated-child-node',
          toolCalibration: Object.fromEntries(['left', 'right'].map(side => {
            const rec = sockets[side];
            return [side, {
              enabled: !!rec.toolCalibrationEnabled,
              node: rec.calibration?.name || null,
              position: rec.calibration ? { x: rec.calibration.position.x, y: rec.calibration.position.y, z: rec.calibration.position.z } : null,
              quaternion: rec.calibration ? { x: rec.calibration.quaternion.x, y: rec.calibration.quaternion.y, z: rec.calibration.quaternion.z, w: rec.calibration.quaternion.w } : null,
            }];
          })),
          rightShoulderAxisTwistDeg: RIGHT_SHOULDER_AXIS_TWIST_DEG,
          parrotBodyLayerPortraitOcclusion: 'depthWrite-disabled+pre-shell-depth-replay',
          latestChange: 'Dance punches follow each arm reach; parrot body meshes register for colorless outline depth replay.',
          parrotBodyShellTrim: activeVisual?.userData?.parrotBodyShellTrim || null,
          bodySurfaceTexture: 'wavy_surface.png',
          paperHandGuide: {
            visible: !!paperGuide?.visible,
            created: !!paperGuide,
            placed: paperGuidePlaced,
            locked: true,
            lockedTo: 'raw-primary-grip-frame-before-grip-mode-and-hand-model-calibration',
            shape: 'blue origin orb + palm + 3 folded finger planes + 2 folded thumb planes',
          },
        };
      },
    };
    activeRigs.add(api);
    return api;
  }

  // Same GLB handFromTool calibration used by ProceduralHandFrameDriver.
  // Share it with authoring tools so the hand's native GLB origin/rotation is
  // identical in the preview and runtime, including asymmetric/mirrored hands.
  function modelCalibrationForSpecies(speciesId, gender, modelHeight) {
    const modelKey = profiles.modelKeyForSpecies?.(speciesId);
    const raw = profiles.normalizeHandTransform?.(profiles.data?.models?.[modelKey]?.handFromTool)
      || profiles.data?.models?.[modelKey]?.handFromTool || {};
    const p = raw.position || {}, r = raw.rotationDeg || {}, q = raw.rotationQuaternion || null;
    const modelScale = Number(profiles.data?.models?.[modelKey]?.scale) || 1;
    const speciesScale = Number(profiles.speciesScaleFor?.(speciesId, gender)) || 1;
    const unit = (Number(modelHeight) || .9) * (Number(profiles.data?.handHeightFraction) || .12) * modelScale * speciesScale;
    return {
      modelKey, position:{x:(Number(p.x)||0)*unit,y:(Number(p.y)||0)*unit,z:(Number(p.z)||0)*unit},
      rotationDeg:{pitch:Number(r.pitch)||0,yaw:Number(r.yaw)||0,roll:Number(r.roll)||0},
      rotationQuaternion:q && [q.x,q.y,q.z,q.w].every(v=>Number.isFinite(Number(v)))
        ?{x:Number(q.x),y:Number(q.y),z:Number(q.z),w:Number(q.w)}:null,
    };
  }
  const publicApi = {
    attach,
    modelCalibrationForSpecies,
    wristLandmarks: HAND_WRIST_LANDMARKS, // Measured source-asset landmarks exposed for regression verification.
    modelWristPoint,
    installGameRuntime(injectedDeps) { gameDeps = injectedDeps || null; },
    get gameDeps() { return gameDeps; },
    setShowGripGuides(value) {
      showGripGuides = !!value;
      for (const rig of activeRigs) {
        for (const side of ['left', 'right']) {
          const guide = rig.group?.getObjectByName?.(`${side}_hand_grip_axes`);
          if (guide) guide.visible = showGripGuides;
        }
      }
    },
    setShowPaperHandGuide(value) {
      showPaperHandGuide = !!value;
      for (const rig of activeRigs) rig.setPaperHandGuideVisible?.(showPaperHandGuide);
    },
    get showPaperHandGuide() { return showPaperHandGuide; },
    getActiveDebug() { return [...activeRigs].map(rig => rig.getDebug()); },
    refreshAllProfiles() { for (const rig of activeRigs) rig.refreshModelProfile?.(); },
    idleMedialYawDeg: IDLE_MEDIAL_YAW_DEG,
    rightShoulderAxisTwistDeg: RIGHT_SHOULDER_AXIS_TWIST_DEG,
  };

  global.ProceduralHandAttachments = publicApi;
  // Temporary name bridge for the existing hand authoring adapters. It aliases
  // the direct hand system only; no arm implementation is loaded or retained.
  global.ProceduralArmAnimation = publicApi;
})(window);
