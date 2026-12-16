// Isolated Camera Geometry Lab experiment. The real portrait compositor
// supplies fitted, tinted slices; the live skeleton and torso wrap are shared.
(function (global) {
  'use strict';

  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  const finite = (x, fallback) => Number.isFinite(Number(x)) ? Number(x) : fallback;

  // Padded chamfer distance to transparent pixels, including canvas borders
  // and holes. Cached once per garment face, not recalculated while orbiting.
  // With `seamLuma` (0-255) the result is an INK field instead: only opaque
  // pixels darker than it (black outlines) seed distance 0; transparency does
  // not, so the silhouette edge is never mistaken for a seam. Combined with the
  // silhouette field at depth time, seams rise less than the colored regions
  // between them, which each inflate on their own ("quilt" mode).
  function distanceField(rgba, width, height, alphaThreshold = 0.35, seamLuma = 0) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
        rgba?.length !== width * height * 4) throw new Error('Invalid overwear alpha image');
    const stride = width + 2, rows = height + 2; // Transparent guard band.
    const d = new Float32Array(stride * rows);
    const inkMode = finite(seamLuma, 0) > 0;
    if (inkMode) d.fill(width + height); // No ink anywhere means unbounded distance.
    const cutoff = clamp(finite(alphaThreshold, 0.35), 0, 1) * 255;
    let count = 0, seams = 0; // Occupied / black-ink pixels, for lab diagnostics.
    const inkCut = clamp(finite(seamLuma, 0), 0, 255);
    for (let y = 1; y <= height; y++) for (let x = 1; x <= width; x++) {
      const p = ((y - 1) * width + x - 1) * 4;
      if (rgba[p + 3] > cutoff) {
        count++;
        if (inkCut > 0 && 0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2] < inkCut) {
          seams++;
          d[y * stride + x] = 0;
        }
        else if (!inkMode) d[y * stride + x] = width + height;
      }
    }
    const diagonal = Math.SQRT2;
    for (let y = 1; y <= height; y++) for (let x = 1; x <= width; x++) {
      const i = y * stride + x;
      d[i] = Math.min(d[i], d[i - 1] + 1, d[i - stride] + 1,
        d[i - stride - 1] + diagonal, d[i - stride + 1] + diagonal);
    }
    for (let y = height; y >= 1; y--) for (let x = width; x >= 1; x--) {
      const i = y * stride + x;
      d[i] = Math.min(d[i], d[i + 1] + 1, d[i + stride] + 1,
        d[i + stride - 1] + diagonal, d[i + stride + 1] + diagonal);
    }
    return {d, stride, width, height, count, seams};
  }

  // Continuous sampling in the texture's unflipped pixel coordinates. The
  // first opaque pixel stays flat, so the painted outline is not inflated.
  function sampleDistance(field, u, v) {
    const {d, stride, width, height} = field;
    const x = clamp(u * width + 0.5, 0, width + 1);
    const y = clamp((1 - v) * height + 0.5, 0, height + 1);
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const x1 = Math.min(width + 1, x0 + 1), y1 = Math.min(height + 1, y0 + 1);
    const a = x - x0, b = y - y0;
    const t = d[y0 * stride + x0] * (1 - a) + d[y0 * stride + x1] * a;
    const bottom = d[y1 * stride + x0] * (1 - a) + d[y1 * stride + x1] * a;
    return Math.max(0, t * (1 - b) + bottom * b - 1);
  }

  function inflationWeight(distance, falloffPixels) {
    const t = clamp(distance / Math.max(1, finite(falloffPixels, 1)), 0, 1);
    return t * t * (3 - 2 * t); // Smooth at the outline and the plump interior.
  }

  const SEAM_LUMA = 56; // Rec.709 luma below which an opaque pixel counts as black outline ink.

  function makeSlices(make) {
    return {below: make(), garment: make(), above: make(), ready: false};
  }

  function prepareFace(split, rear, api, THREE, name, alphaThreshold) {
    if (!split?.ready) throw new Error('Portrait did not return overwear slices');
    // Keep the head/hood/pauldrons in their original picture plane. Clip
    // garment pixels covered by these higher layers, rather than bulging them.
    const base = api.makeVariantCanvas(split.below);
    base.getContext('2d').drawImage(split.above, 0, 0);
    const garment = api.makeVariantCanvas(split.garment);
    const ctx = garment.getContext('2d');
    ctx.globalCompositeOperation = 'destination-out';
    ctx.drawImage(split.above, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    const baseArt = rear ? api.makeVariantCanvas(base, {flipX:true}) : base;
    const garmentArt = rear ? api.makeVariantCanvas(garment, {flipX:true}) : garment;
    const pixels = garmentArt.getContext('2d').getImageData(0, 0, garmentArt.width, garmentArt.height);
    // Both fields are baked once per outfit so toggling quilt mode is free.
    const field = distanceField(pixels.data, pixels.width, pixels.height, alphaThreshold);
    const quilt = distanceField(pixels.data, pixels.width, pixels.height, alphaThreshold, SEAM_LUMA);
    const face = rear ? 'back' : 'front';
    return {
      base: api.makePortraitTexture(THREE, baseArt, name + '_base', face),
      garment: api.makePortraitTexture(THREE, garmentArt, name + '_garment', face),
      field, quilt,
    };
  }

  function attach(THREE, avatar, slices) {
    const source = avatar.userData?.neckRig?.skinnedPlane;
    const api = global.PNGPlaneAvatar;
    if (!source?.isSkinnedMesh || !Array.isArray(source.material) || source.material.length !== 2) {
      throw new Error('Overwear inflation needs the lab’s skinned front/back portrait');
    }
    const height = avatar.userData.portraitModelHeight; // World depth is expressed as a fraction of this height.
    if (!(height > 0 && Number.isFinite(height))) throw new Error('Invalid portrait height');
    const originals = source.material.map(mat => mat.map);
    const faces = [], materials = []; // Owned textures/materials; never dispose the shared skeleton.
    let mesh = null, geometry = null, lastSourceGeometry = null, lastShape = null, active = false, disposed = false;
    let weights = null, inkWeights = null, bridged = 0, peak = [0, 0], hasGarment = false; // Bind-space samples and measured peak depths for the live readout.

    function dispose() {
      if (disposed) return;
      disposed = true;
      for (let i = 0; i < originals.length; i++) source.material[i].map = originals[i];
      mesh?.removeFromParent();
      geometry?.dispose();
      for (const material of materials) material.dispose();
      for (const face of faces) {face.base.dispose(); face.garment.dispose();}
    }

    function rebuildGeometry() {
      geometry?.dispose();
      lastSourceGeometry = source.geometry;
      geometry = source.geometry.clone();
      mesh.geometry = geometry;
      const uv = geometry.getAttribute('uv'), normal = geometry.getAttribute('normal');
      weights = new Float32Array(uv.count);
      inkWeights = new Float32Array(uv.count);
      // The rear source canvas has already been flipped once just like the
      // normal avatar; honor the live global portrait UV flip as well.
      const mapU = (i, u) => u * faces[i].garment.repeat.x + faces[i].garment.offset.x;
      for (let i = 0; i < uv.count; i++) {
        const side = normal.getZ(i) < 0 ? 1 : 0, u = mapU(side, uv.getX(i)), v = uv.getY(i);
        weights[i] = sampleDistance(faces[side].field, u, v);
        inkWeights[i] = sampleDistance(faces[side].quilt, u, v);
      }
      // Seam-bridge diagnostic: a mesh edge whose endpoints both rise but
      // whose midpoint lies on a seam would pull the seam up with it.
      const index = geometry.getIndex();
      const tris = (index ? index.count : uv.count) / 3;
      const at = k => index ? index.getX(k) : k;
      bridged = 0;
      for (let t = 0; t < tris; t++) for (let e = 0; e < 3; e++) {
        const a = at(t * 3 + e), b = at(t * 3 + (e + 1) % 3);
        if (inkWeights[a] <= 0 || inkWeights[b] <= 0) continue;
        const side = normal.getZ(a) < 0 ? 1 : 0;
        const mid = sampleDistance(faces[side].quilt, mapU(side, (uv.getX(a) + uv.getX(b)) / 2), (uv.getY(a) + uv.getY(b)) / 2);
        if (mid <= 0) bridged++;
      }
      lastShape = null;
    }

    function update(settings) {
      if (disposed) return;
      active = settings.enabled === true && hasGarment;
      mesh.visible = active && settings.portraitVisible !== false;
      for (let i = 0; i < originals.length; i++) {
        const next = active ? faces[i].base : originals[i];
        if (source.material[i].map !== next) source.material[i].map = next;
      }
      if (!active) return;
      const front = clamp(finite(settings.front, 0), 0, 0.35), rear = clamp(finite(settings.rear, 0), 0, 0.35);
      const falloff = clamp(finite(settings.falloff, 16), 1, 80);
      const gap = clamp(finite(settings.gap, 0.002), 0.0005, 0.03);
      const quilt = settings.quilt === true, seam = clamp(finite(settings.seam, 0.25), 0, 1);
      const flip = faces[0].garment.repeat.x; // Retessellate if the portrait flip or source grid changed.
      if (source.geometry !== lastSourceGeometry || lastShape?.flip !== flip) rebuildGeometry();
      if (lastShape && lastShape.front === front && lastShape.rear === rear &&
          lastShape.falloff === falloff && lastShape.gap === gap && lastShape.quilt === quilt && lastShape.seam === seam) return;
      lastShape = {front, rear, falloff, gap, flip, quilt, seam};
      peak = [0, 0];
      const pos = geometry.getAttribute('position'), normal = geometry.getAttribute('normal');
      const bindPos = source.geometry.getAttribute('position');
      // No UV or x/y displacement, no cumulative edits. The two authored
      // faces bulge in opposite directions and share the live spine skin.
      for (let i = 0; i < pos.count; i++) {
        const side = normal.getZ(i) < 0 ? 1 : 0;
        const fraction = side ? rear : front;
        const fp = falloff * faces[side].field.height / 200;
        // Silhouette edge stays flat; near a seam the rise is only `seam` of full.
        const rise = inflationWeight(weights[i], fp) *
          (quilt ? seam + (1 - seam) * inflationWeight(inkWeights[i], fp) : 1);
        const depth = height * (gap + fraction * rise);
        pos.setZ(i, bindPos.getZ(i) + (side ? -depth : depth));
        if (weights[i] > 0) peak[side] = Math.max(peak[side], depth / height);
      }
      pos.needsUpdate = true;
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
    }

    try {
      for (let i = 0; i < 2; i++) {
        faces.push(prepareFace(slices[i], i === 1, api, THREE, 'lab_overwear_' + i, source.material[i].alphaTest));
        // Clones retain the torso-wrap shader and its live source state.
        const material = source.material[i].clone();
        material.map = faces[i].garment;
        material.skinning = true;
        material.name = 'lab_inflated_overwear_' + i;
        materials.push(material);
      }
      hasGarment = faces.some(face => face.field.count > 0);
      // One geometry, two independent face groups (only front-facing art is
      // drawn). Child transform is identity; its bind matrix matches the source.
      mesh = new THREE.SkinnedMesh(source.geometry.clone(), materials);
      geometry = mesh.geometry;
      mesh.name = 'LabInflatedOverwear';
      mesh.userData.noOutline = true;
      mesh.userData.labInflatedOverwear = true;
      mesh.frustumCulled = false;
      mesh.renderOrder = source.renderOrder + 1;
      mesh.raycast = () => {};
      mesh.visible = false;
      source.add(mesh);
      mesh.bind(source.skeleton, source.bindMatrix);
      rebuildGeometry();
    } catch (error) {
      dispose();
      throw error;
    }
    return {update, dispose, get active() {return active;}, snapshot: () => ({
      active, opaquePixels: faces.map(face => face.field.count), seamPixels: faces.map(face => face.quilt.seams), bridgedEdges: bridged, peak: [...peak],
      triangles: geometry.getAttribute('position').count / 3,
    })};
  }

  const api = {distanceField, sampleDistance, inflationWeight, makeSlices, attach};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else global.HobunjiOverwearInflation = api;
})(typeof window !== 'undefined' ? window : globalThis);
