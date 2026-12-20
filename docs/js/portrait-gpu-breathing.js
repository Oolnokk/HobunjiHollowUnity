// GPU breathing for in-world skinned portrait planes.
//
// The breathing animation (js/portrait-breathing.js, config/animations/
// breathing-*.json) is a 4x6 control-grid warp of the body/clothing/hood
// layers. Drawn in 2D it forced a full portrait recomposite (~96 drawImage
// calls plus a texture upload) about six times a second for the player and
// every nearby NPC, only to move the lower torso by about two percent.
//
// Off by default (portrait.worldLife.gpuBreathing: true enables it; see
// world-portrait-life.js for what breathes without it).
//
// Here the same warp becomes a per-vertex offset on the already-skinned
// portrait plane (png-plane-avatar.js buildSkinnedPlaneGeometry, 28x36 cells):
//   offset(vertex) = amount(t) * field(vertex)
// field is the warp grid's displacement at the vertex's portrait pixel, built
// once per geometry from the layer rects the composite actually drew
// (portrait-utils.js records them with recordBreathingRects); amount(t) is the
// pose timeline's scalar, evaluated on the CPU once per frame per avatar.
// The GLSL patch (WebGLRenderer) adds the offset before skinning
// (#include <begin_vertex>); the TSL twin (js/node-material-ports.js) adds it
// to positionLocal before the node material's own skinning step.
//
// Only animations whose poses are all multiples of one displacement field can
// be expressed this way (the default breathing is neutral/inhale/neutral/
// exhale with inhale === exhale). decompose() returns null for anything else
// and world-portrait-life.js keeps the 2D path for that portrait.
//
// Known approximations, all well under a pixel at the default amplitude:
// - The whole composite moves, not only the breathing layers. Head pixels are
//   held still through their head/neck skin weights; anything else drawn over
//   the torso (hair falling over it, a beard) rides along.
// - Back faces take the front face's offset at the same position, so both
//   faces of the plane stay together.
// - Frozen portraits (render-optimization option, off by default) draw a baked
//   copy without the offset attribute and do not breathe.
(() => {
  'use strict';
  if (window.PortraitGpuBreathing) return;

  const ATTRIBUTE = 'hobunjiBreath';
  const PROPORTIONAL_TOLERANCE = 1e-4; // Normalised grid units; authored JSON carries three decimals.
  const decompositions = new WeakMap(); // anim data -> decomposition (or false)
  const installed = new WeakSet(); // materials carrying the patch
  const stats = { fieldBuilds: 0, installs: 0, rejectedAnims: 0 };

  function neutralGrid(cols, rows) {
    const out = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      out.push([cols > 1 ? c / (cols - 1) : 0.5, rows > 1 ? r / (rows - 1) : 0.5]);
    }
    return out;
  }

  // anim -> { cols, rows, field: Float32Array(2*cols*rows), scalars, durations, total } | null
  function decompose(anim) {
    if (!anim || typeof anim !== 'object') return null;
    if (decompositions.has(anim)) return decompositions.get(anim) || null;
    let result = null;
    const cols = Number(anim.gridCols), rows = Number(anim.gridRows);
    const poses = Array.isArray(anim.poses) ? anim.poses : [];
    const count = cols * rows;
    if (cols >= 2 && rows >= 2 && poses.length >= 2 && poses.every(p => Array.isArray(p?.points) && p.points.length === count)) {
      const neutral = neutralGrid(cols, rows);
      const deltas = poses.map(p => p.points.map(([x, y], i) => [x - neutral[i][0], y - neutral[i][1]]));
      let best = -1, bestNorm = 0;
      deltas.forEach((d, k) => {
        const norm = d.reduce((sum, [dx, dy]) => sum + dx * dx + dy * dy, 0);
        if (norm > bestNorm) { bestNorm = norm; best = k; }
      });
      const field = new Float32Array(count * 2);
      const scalars = new Float32Array(poses.length);
      let ok = true;
      if (best >= 0) {
        deltas[best].forEach(([dx, dy], i) => { field[i * 2] = dx; field[i * 2 + 1] = dy; });
        deltas.forEach((d, k) => {
          const dot = d.reduce((sum, [dx, dy], i) => sum + dx * field[i * 2] + dy * field[i * 2 + 1], 0);
          const s = dot / bestNorm;
          scalars[k] = s;
          for (let i = 0; i < count && ok; i++) {
            if (Math.abs(d[i][0] - s * field[i * 2]) > PROPORTIONAL_TOLERANCE
              || Math.abs(d[i][1] - s * field[i * 2 + 1]) > PROPORTIONAL_TOLERANCE) ok = false;
          }
        });
      }
      if (ok) {
        const durations = poses.map((_, k) => Number(anim.poseDurations?.[k]) || 0.8); // Same default as _interpolatePoses.
        const total = durations.reduce((a, b) => a + b, 0);
        if (total > 0) result = { cols, rows, field, scalars, durations, total, still: best < 0 };
      }
    }
    if (!result) stats.rejectedAnims++;
    decompositions.set(anim, result || false);
    return result;
  }

  // Same looping timeline and smoothstep as portrait-breathing.js _interpolatePoses.
  function amountAt(decomp, timeMs) {
    if (!decomp || decomp.still) return 0;
    const { durations, scalars, total } = decomp;
    const n = durations.length;
    const cycleT = ((timeMs / 1000) % total + total) % total;
    let elapsed = 0, from = n - 1;
    for (let i = 0; i < n; i++) {
      if (elapsed + durations[i] > cycleT) { from = i; break; }
      elapsed += durations[i];
    }
    const t = Math.max(0, Math.min(1, (cycleT - elapsed) / durations[from]));
    const st = t * t * (3 - 2 * t);
    return scalars[from] + (scalars[(from + 1) % n] - scalars[from]) * st;
  }

  // The rect most layers were drawn with (body, arms and fitted clothing share
  // one portrait preset); ties go to the larger rect.
  function dominantRect(rects) {
    if (!Array.isArray(rects) || !rects.length) return null;
    const groups = new Map();
    for (const r of rects) {
      if (![r?.x, r?.y, r?.w, r?.h].every(Number.isFinite) || r.w <= 0 || r.h <= 0) continue;
      const key = [r.x, r.y, r.w, r.h].map(v => Math.round(v)).join(',');
      const g = groups.get(key) || { rect: r, n: 0 };
      g.n++;
      groups.set(key, g);
    }
    let best = null;
    for (const g of groups.values()) {
      if (!best || g.n > best.n || (g.n === best.n && g.rect.w * g.rect.h > best.rect.w * best.rect.h)) best = g;
    }
    return best ? { x: best.rect.x, y: best.rect.y, w: best.rect.w, h: best.rect.h } : null;
  }

  // Bilinear sample of the displacement field at normalised layer coords.
  function sampleField(decomp, nx, ny, out) {
    const { cols, rows, field } = decomp;
    const fx = nx * (cols - 1), fy = ny * (rows - 1);
    const c0 = Math.min(cols - 2, Math.max(0, Math.floor(fx))), r0 = Math.min(rows - 2, Math.max(0, Math.floor(fy)));
    const tx = fx - c0, ty = fy - r0;
    const i00 = (r0 * cols + c0) * 2, i10 = i00 + 2, i01 = i00 + cols * 2, i11 = i01 + 2;
    for (let a = 0; a < 2; a++) {
      const top = field[i00 + a] + (field[i10 + a] - field[i00 + a]) * tx;
      const bottom = field[i01 + a] + (field[i11 + a] - field[i01 + a]) * tx;
      out[a] = top + (bottom - top) * ty;
    }
    return out;
  }

  // Writes the per-vertex model-space offset attribute (unit amount). The
  // vertex -> canvas-pixel map comes from the geometry's own uv/position
  // pairs, so it holds for cropped and LOD-rebuilt grids alike.
  // headBones: skeleton indices whose skin weight marks head pixels (neck,
  // head offset, head scale); the 2D warp never moved head layers, so the
  // offset fades out by that weight.
  function buildField(THREE, geometry, decomp, rect, canvasWidth, canvasHeight, headBones = null) {
    const pos = geometry?.attributes?.position, uv = geometry?.attributes?.uv, normal = geometry?.attributes?.normal;
    if (!pos || !uv || !decomp || !rect || !(canvasWidth > 0) || !(canvasHeight > 0)) return false;
    const reverse = geometry.userData?.portraitReverseU === true;
    // Fit px = ax*x + bx and py = ay*y + by from the front-face extremes.
    let minX = null, maxX = null, minY = null, maxY = null;
    for (let i = 0; i < pos.count; i++) {
      if (normal && normal.getZ(i) < 0) continue;
      const x = pos.getX(i), y = pos.getY(i);
      if (!minX || x < minX.x) minX = { x, i };
      if (!maxX || x > maxX.x) maxX = { x, i };
      if (!minY || y < minY.y) minY = { y, i };
      if (!maxY || y > maxY.y) maxY = { y, i };
    }
    if (!minX || maxX.x - minX.x < 1e-6 || maxY.y - minY.y < 1e-6) return false;
    const pxOf = i => (reverse ? 1 - uv.getX(i) : uv.getX(i)) * canvasWidth;
    const pyOf = i => (1 - uv.getY(i)) * canvasHeight;
    const ax = (pxOf(maxX.i) - pxOf(minX.i)) / (maxX.x - minX.x), bx = pxOf(minX.i) - ax * minX.x;
    const ay = (pyOf(maxY.i) - pyOf(minY.i)) / (maxY.y - minY.y), by = pyOf(minY.i) - ay * minY.y;
    if (!Number.isFinite(ax) || !Number.isFinite(ay) || Math.abs(ax) < 1e-9 || Math.abs(ay) < 1e-9) return false;
    const data = new Float32Array(pos.count * 2), d = [0, 0];
    const skinIndex = headBones?.size ? geometry.attributes.skinIndex : null, skinWeight = skinIndex ? geometry.attributes.skinWeight : null;
    for (let i = 0; i < pos.count; i++) {
      const nx = (ax * pos.getX(i) + bx - rect.x) / rect.w, ny = (ay * pos.getY(i) + by - rect.y) / rect.h;
      if (nx < -1e-4 || nx > 1 + 1e-4 || ny < -1e-4 || ny > 1 + 1e-4) continue; // Float slack keeps the rect's own edge vertices.
      sampleField(decomp, Math.min(1, Math.max(0, nx)), Math.min(1, Math.max(0, ny)), d);
      let body = 1;
      if (skinWeight) for (let k = 0; k < 4; k++) if (headBones.has(skinIndex.array[i * 4 + k])) body -= skinWeight.array[i * 4 + k];
      body = Math.max(0, Math.min(1, body));
      data[i * 2] = d[0] * rect.w / ax * body; // Canvas px back to model units (ay is negative: y grows upward).
      data[i * 2 + 1] = d[1] * rect.h / ay * body;
    }
    const attribute = new THREE.BufferAttribute(data, 2);
    geometry.setAttribute(ATTRIBUTE, attribute);
    stats.fieldBuilds++;
    return true;
  }

  const amountByMesh = new WeakMap(); // mesh -> { value } (GLSL uniform object, shared by its front/back materials)

  function patchMaterial(THREE, material, uniform) {
    if (!material || installed.has(material)) return;
    installed.add(material);
    const previousCompile = material.onBeforeCompile;
    const previousKey = material.customProgramCacheKey;
    material.onBeforeCompile = function gpuBreathingCompile(shader, renderer) {
      previousCompile?.call(this, shader, renderer);
      shader.uniforms.hobunjiBreathAmount = uniform;
      shader.vertexShader = `attribute vec2 ${ATTRIBUTE};\nuniform float hobunjiBreathAmount;\n` + shader.vertexShader.replace('#include <begin_vertex>',
        `#include <begin_vertex>\ntransformed.xy += ${ATTRIBUTE} * hobunjiBreathAmount;`);
    };
    material.customProgramCacheKey = function gpuBreathingKey() {
      return 'hobunji-gpu-breathing|' + (previousKey?.call(this) || '');
    };
    // WebGPURenderer: the same offset in positionLocal, before the node
    // material's skinning step reads it (three's setupPosition order).
    const ports = window.HobunjiNodePorts;
    ports?.extend(material, 'setupPosition', 'gpu-breathing', function gpuBreathingNode(builder, base) {
      const { attribute, positionLocal, vec3 } = THREE.TSL;
      const amount = ports.fromDrawn(0, ({ object }) => object?.userData?.hobunjiBreathAmount ?? 0);
      const offset = attribute(ATTRIBUTE, 'vec2').mul(amount);
      positionLocal.addAssign(vec3(offset.x, offset.y, 0));
      return base();
    });
    material.needsUpdate = true;
  }

  // Ensures the mesh carries the patch and a field matching `rect`/`decomp`.
  // Cheap when nothing changed; rebuilds the attribute after geometry swaps
  // (coverage growth, mesh-budget LOD).
  function prepare(THREE, mesh, decomp, rect, canvasWidth, canvasHeight) {
    if (!THREE || !mesh?.isSkinnedMesh || !mesh.geometry || !decomp || !rect) return false;
    let uniform = amountByMesh.get(mesh);
    if (!uniform) {
      uniform = { value: 0 };
      amountByMesh.set(mesh, uniform);
    }
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of materials) if (!installed.has(material)) { patchMaterial(THREE, material, uniform); stats.installs++; }
    const geometry = mesh.geometry;
    const key = `${rect.x},${rect.y},${rect.w},${rect.h},${canvasWidth},${canvasHeight}`;
    const state = geometry.userData || (geometry.userData = {});
    if (state.hobunjiBreathKey !== key || state.hobunjiBreathDecomp !== decomp || !geometry.attributes[ATTRIBUTE]) {
      const headBones = new Set();
      (mesh.skeleton?.bones || []).forEach((bone, index) => { if (/_(neck|head_offset|head_scale)_bone$/.test(bone?.name || '')) headBones.add(index); });
      if (!buildField(THREE, geometry, decomp, rect, canvasWidth, canvasHeight, headBones)) return false;
      state.hobunjiBreathKey = key;
      state.hobunjiBreathDecomp = decomp;
    }
    return true;
  }

  function setAmount(mesh, amount) {
    if (!mesh) return;
    const value = Number.isFinite(amount) ? amount : 0;
    mesh.userData.hobunjiBreathAmount = value; // TSL reads the drawn object.
    const uniform = amountByMesh.get(mesh);
    if (uniform) uniform.value = value;
  }

  function isPrepared(mesh) {
    return !!(mesh && amountByMesh.has(mesh) && mesh.geometry?.attributes?.[ATTRIBUTE]);
  }

  // A combat ghost already copied the bind-space displacement attribute;
  // install the same shader on its independent material and freeze one scalar.
  // Never keep a reference to the live breathing uniform or rebuild the field.
  function freezePose(THREE, source, ghost) {
    if (!isPrepared(source) || !ghost?.geometry?.getAttribute?.(ATTRIBUTE)) return false;
    let uniform = amountByMesh.get(ghost);
    if (!uniform) { uniform = { value: 0 }; amountByMesh.set(ghost, uniform); }
    for (const material of [].concat(ghost.material || [])) if (!installed.has(material)) patchMaterial(THREE, material, uniform);
    setAmount(ghost, source.userData?.hobunjiBreathAmount ?? amountByMesh.get(source)?.value ?? 0);
    return true;
  }

  window.PortraitGpuBreathing = { ATTRIBUTE, decompose, amountAt, dominantRect, buildField, prepare, setAmount, isPrepared, freezePose, snapshot: () => ({ ...stats }) };
})();
