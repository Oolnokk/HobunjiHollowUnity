// Runtime furniture geometry/loading corrections shared by authored vessels.
// Loaded by zone-den-totem-features during normal game boot, after
// ProceduralFurniture + AuthoredFurniture are available and before game.js
// starts building world furniture.
//
// Two narrow corrections live here:
// - `cup` must be a genuinely hollow vessel rather than a capped cylinder,
//   and a linked `liquidSurface` must not fall back to an opaque solid puck.
// - the game's authored-furniture preload is asynchronous. If a scene builds
//   before a JSON finishes loading, buildFurnitureVisual intentionally uses
//   ProceduralFurniture as a temporary fallback. Historically that temporary
//   model stayed forever. We now upgrade only those fallback children in place
//   as soon as the existing AuthoredFurniture.load(key) promise resolves.
(() => {
  'use strict';

  const THREE = window.THREE;
  const furniture = window.ProceduralFurniture;
  if (!THREE || !furniture?.buildPartMesh) {
    window.FurnitureVesselRuntime = { installed: false, reason: 'missing ProceduralFurniture/THREE' };
    return;
  }

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v) || 0));
  const existingPartBuilder = furniture.buildPartMesh;
  const originalBuildPartMesh = existingPartBuilder.__hobunjiVesselRuntimeOriginal || existingPartBuilder.bind(furniture);

  const BED_FOOTPRINT_INSET_TILES = 0.5; // Leaves 0.25 tile of clear floor at both ends of each bed axis.
  const BED_FURNITURE_KEYS = new Set(['basicBed', 'doubleBed']); // Real beds only; bedroll keeps its existing footprint.
  const FLOOR_ROOTED_SURFACE_KEYS = new Set([
    'tableSmall', 'tableLong', 'tableRound', 'servingTable',
    'counter', 'desk', 'nightstand', 'dresser',
  ]); // Low, floor-supported horizontal work/display surfaces; seating and tall storage stay untouched.
  const SPLIT_SURFACE_FIXTURES = Object.freeze({
    candleTable: { tablePart: /^Candle Table (?:Box|Leg)/, topPart: 'Candle Table Box' },
    standingLamp: { tablePart: /^Lantern Table /, topPart: 'Lantern Table Top' },
  }); // Used to shorten only the table assembly while preserving the candle/lantern assembly's own scale.

  function cloneFurnitureData(data) {
    return JSON.parse(JSON.stringify(data)); // Authored definitions are JSON data; clone before applying visual-only proportions.
  }

  function finiteTransformNumber(transform, field) {
    const value = Number(transform?.[field]); // Keeps missing optional transform fields out of proportion math.
    return Number.isFinite(value) ? value : null;
  }

  function scalePartAboutFloor(part, factor) {
    const transform = part?.transform;
    if (!transform) return;
    const y = finiteTransformNumber(transform, 'y');
    const sy = finiteTransformNumber(transform, 'sy');
    if (y != null) transform.y = y * factor;
    if (sy != null) transform.sy = sy * factor;
  }

  function partHalfExtent(part, axis) {
    const transform = part?.transform || {};
    const sizeField = axis === 'x' ? 'sx' : 'sz';
    const topField = axis === 'x' ? 'topScaleX' : 'topScaleZ';
    const bottomField = axis === 'x' ? 'bottomScaleX' : 'bottomScaleZ';
    const size = finiteTransformNumber(transform, sizeField);
    if (size == null) return 0;
    const position = finiteTransformNumber(transform, axis) ?? 0;
    const top = Number.isFinite(Number(part?.[topField])) ? Math.abs(Number(part[topField])) : 1;
    const bottom = Number.isFinite(Number(part?.[bottomField])) ? Math.abs(Number(part[bottomField])) : 1;
    return Math.abs(position) + Math.abs(size) * 0.5 * Math.max(top, bottom);
  }

  function insetBedFootprint(data) {
    const parts = Array.isArray(data.parts) ? data.parts : [];
    const width = Number(data.footprint?.w);
    const depth = Number(data.footprint?.d);
    if (!Number.isFinite(width) || !Number.isFinite(depth) || width <= BED_FOOTPRINT_INSET_TILES || depth <= BED_FOOTPRINT_INSET_TILES) return false;

    const halfWidth = Math.max(0, ...parts.map(part => partHalfExtent(part, 'x')));
    const halfDepth = Math.max(0, ...parts.map(part => partHalfExtent(part, 'z')));
    if (halfWidth <= 0 || halfDepth <= 0) return false;

    const scaleX = (width - BED_FOOTPRINT_INSET_TILES) / (halfWidth * 2);
    const scaleZ = (depth - BED_FOOTPRINT_INSET_TILES) / (halfDepth * 2);
    if (![scaleX, scaleZ].every(Number.isFinite) || scaleX <= 0 || scaleZ <= 0) return false;

    for (const part of parts) {
      const transform = part?.transform;
      if (!transform) continue;
      const x = finiteTransformNumber(transform, 'x');
      const sx = finiteTransformNumber(transform, 'sx');
      const z = finiteTransformNumber(transform, 'z');
      const sz = finiteTransformNumber(transform, 'sz');
      if (x != null) transform.x = x * scaleX;
      if (sx != null) transform.sx = sx * scaleX;
      if (z != null) transform.z = z * scaleZ;
      if (sz != null) transform.sz = sz * scaleZ;
    }
    return true;
  }

  function shortenSplitSurfaceFixture(data, rule) {
    const parts = Array.isArray(data.parts) ? data.parts : [];
    const tableParts = parts.filter(part => rule.tablePart.test(String(part?.name || '')));
    const topPart = parts.find(part => String(part?.name || '') === rule.topPart);
    const transform = topPart?.transform;
    const y = finiteTransformNumber(transform, 'y');
    const sy = finiteTransformNumber(transform, 'sy');
    if (!tableParts.length || y == null || sy == null) return false;

    const originalTop = y + Math.abs(sy) * 0.5;
    const newTop = originalTop * SURFACE_FURNITURE_Y_SCALE;
    const accessoryDrop = originalTop - newTop;
    const tablePartSet = new Set(tableParts);
    for (const part of parts) {
      const partTransform = part?.transform;
      if (!partTransform) continue;
      if (tablePartSet.has(part)) {
        scalePartAboutFloor(part, SURFACE_FURNITURE_Y_SCALE);
        continue;
      }
      const accessoryY = finiteTransformNumber(partTransform, 'y');
      if (accessoryY != null) partTransform.y = accessoryY - accessoryDrop; // Accessories stay full-size and move with the lowered tabletop.
    }
    // Part-bound particle emitters intentionally retain their local offsets: their attached candle mesh moves with the accessory.
    return true;
  }

  function applyFurnitureProportions(data) {
    if (!data || typeof data !== 'object') return data;
    const key = String(data.key || '');
    const isBed = BED_FURNITURE_KEYS.has(key);
    const splitRule = SPLIT_SURFACE_FIXTURES[key];
    const isFloorRootedSurface = FLOOR_ROOTED_SURFACE_KEYS.has(key);
    if (!isBed && !splitRule && !isFloorRootedSurface) return data;

    const adjusted = cloneFurnitureData(data); // Cached authoring JSON is never mutated or persisted by this display-only adjustment.
    if (isBed) insetBedFootprint(adjusted);
    else if (splitRule) shortenSplitSurfaceFixture(adjusted, splitRule);
    else for (const part of adjusted.parts || []) scalePartAboutFloor(part, SURFACE_FURNITURE_Y_SCALE);
    return adjusted;
  }

  const SURFACE_FURNITURE_Y_SCALE = 0.5; // Shared vertical proportion for floor-rooted surface furniture.
  const authoredRuntime = window.AuthoredFurniture;
  const existingAuthoredBuildGroup = authoredRuntime?.buildGroup;
  if (typeof existingAuthoredBuildGroup === 'function' && !existingAuthoredBuildGroup.__hobunjiFurnitureProportionsWrapped) {
    function buildGroupWithFurnitureProportions(data, ...args) {
      const group = existingAuthoredBuildGroup.call(this, applyFurnitureProportions(data), ...args);
      if (data?.key === 'nest' || data?.key === 'nestBranch') {
        const body = data.parts?.find(part => part.kind === 'cup');
        const rim = data.parts?.find(part => part.kind === 'hoop');
        applyWovenNest(group, data.key, body, group?.userData?.meshById?.get(body?.id), group?.userData?.meshById?.get(rim?.id));
      }
      return group;
    }
    buildGroupWithFurnitureProportions.__hobunjiFurnitureProportionsWrapped = true;
    buildGroupWithFurnitureProportions.__hobunjiFurnitureProportionsOriginal = existingAuthoredBuildGroup;
    authoredRuntime.buildGroup = buildGroupWithFurnitureProportions;
  }

  function mapper(part) {
    const t = part?.transform || {};
    const sx = Math.max(0.001, Number(t.sx) || 0.001);
    const sy = Math.max(0.001, Number(t.sy) || 0.001);
    const sz = Math.max(0.001, Number(t.sz) || 0.001);
    const axis = part?.taperAxis || 'y';
    return (x, y, z) => {
      if (axis === 'x') return [y * sx, x * sy, z * sz];
      if (axis === 'z') return [x * sx, z * sy, y * sz];
      return [x * sx, y * sy, z * sz];
    };
  }

  function cupProfile(part, t01, inner = false) {
    const t = clamp(t01, 0, 1);
    const outerX = THREE.MathUtils.lerp(Math.max(0.01, Number(part.bottomScaleX ?? 1)), Math.max(0.01, Number(part.topScaleX ?? 1)), t);
    const outerZ = THREE.MathUtils.lerp(Math.max(0.01, Number(part.bottomScaleZ ?? 1)), Math.max(0.01, Number(part.topScaleZ ?? 1)), t);
    const innerScale = inner ? clamp(part.innerScale ?? 0.78, 0.05, 0.95) : 1;
    return {
      y: -0.5 + t,
      cx: (Number(part.topSkewX) || 0) * t,
      cz: (Number(part.topSkewZ) || 0) * t,
      rx: 0.5 * outerX * innerScale,
      rz: 0.5 * outerZ * innerScale,
    };
  }

  // Keep authored boards/stone textures working on the replacement geometry.
  // This mirrors ProceduralFurniture's dominant-axis UV projection, but stays
  // local so the runtime correction does not need private module helpers.
  function ensureUvs(geometry) {
    if (geometry.getAttribute('uv')) return geometry;
    const projected = geometry.index ? geometry.toNonIndexed() : geometry;
    const pos = projected.getAttribute('position');
    if (!pos?.count) return projected;
    projected.computeBoundingBox();
    const box = projected.boundingBox;
    const sizeX = Math.max(1e-6, box.max.x - box.min.x);
    const sizeY = Math.max(1e-6, box.max.y - box.min.y);
    const sizeZ = Math.max(1e-6, box.max.z - box.min.z);
    const uv = new Float32Array(pos.count * 2);
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), n = new THREE.Vector3();
    for (let first = 0; first + 2 < pos.count; first += 3) {
      a.fromBufferAttribute(pos, first);
      b.fromBufferAttribute(pos, first + 1);
      c.fromBufferAttribute(pos, first + 2);
      e1.subVectors(b, a);
      e2.subVectors(c, a);
      n.crossVectors(e1, e2).normalize();
      const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
      const dominant = ax >= ay && ax >= az ? 'x' : ay >= az ? 'y' : 'z';
      for (let corner = 0; corner < 3; corner++) {
        const v = corner === 0 ? a : corner === 1 ? b : c;
        let u, vv;
        if (dominant === 'x') {
          u = (v.z - box.min.z) / sizeZ;
          vv = (v.y - box.min.y) / sizeY;
          if (n.x < 0) u = 1 - u;
        } else if (dominant === 'y') {
          u = (v.x - box.min.x) / sizeX;
          vv = (v.z - box.min.z) / sizeZ;
          if (n.y > 0) vv = 1 - vv;
        } else {
          u = (v.x - box.min.x) / sizeX;
          vv = (v.y - box.min.y) / sizeY;
          if (n.z > 0) u = 1 - u;
        }
        const offset = (first + corner) * 2;
        uv[offset] = u;
        uv[offset + 1] = vv;
      }
    }
    projected.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    return projected;
  }

  function createCupGeometry(part) {
    const segments = Math.max(3, Math.min(64, Math.round(Number(part?.segments) || 16)));
    const basinT = clamp(part?.basinDepth ?? 0.18, 0.03, 0.8);
    const at = mapper(part);
    const positions = [];
    const indices = [];
    const add = (x, y, z) => {
      const p = at(x, y, z);
      positions.push(p[0], p[1], p[2]);
      return positions.length / 3 - 1;
    };
    const ring = (profile) => {
      const ids = [];
      for (let i = 0; i < segments; i++) {
        const a = i / segments * Math.PI * 2;
        ids.push(add(profile.cx + Math.cos(a) * profile.rx, profile.y, profile.cz + Math.sin(a) * profile.rz));
      }
      return ids;
    };

    const outerBottom = ring(cupProfile(part, 0, false));
    const outerTop = ring(cupProfile(part, 1, false));
    const innerTop = ring(cupProfile(part, 1, true));
    const innerFloor = ring(cupProfile(part, basinT, true));
    const bottomCenter = add(0, -0.5, 0);
    const floorProfile = cupProfile(part, basinT, true);
    const floorCenter = add(floorProfile.cx, floorProfile.y, floorProfile.cz);

    for (let i = 0; i < segments; i++) {
      const n = (i + 1) % segments;

      // Outer wall: same outward winding as ProceduralFurniture's cylinder.
      indices.push(outerBottom[i], outerTop[n], outerBottom[n]);
      indices.push(outerBottom[i], outerTop[i], outerTop[n]);

      // Top rim annulus, facing upward. Crucially: no center/top cap exists.
      indices.push(outerTop[i], innerTop[n], outerTop[n]);
      indices.push(outerTop[i], innerTop[i], innerTop[n]);

      // Inner wall, reversed so FrontSide faces into the vessel cavity.
      indices.push(innerFloor[i], innerTop[n], innerTop[i]);
      indices.push(innerFloor[i], innerFloor[n], innerTop[n]);

      // Solid basin floor at authored basinDepth, facing upward.
      indices.push(floorCenter, innerFloor[n], innerFloor[i]);

      // Closed underside, facing downward.
      indices.push(bottomCenter, outerBottom[i], outerBottom[n]);
    }

    let geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    geometry = ensureUvs(geometry);
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.userData.hobunjiHollowCup = true;
    geometry.userData.basinDepth = basinT;
    geometry.userData.innerScale = clamp(part?.innerScale ?? 0.78, 0.05, 0.95);
    return geometry;
  }

  function createHoopGeometry(part) {
    const t = part?.transform || {};
    const segments = Math.max(3, Math.min(64, Math.round(Number(part?.segments) || 16)));
    const outerRadius = 0.5 * Math.max(Number(t.sx) || 0.001, Number(t.sz) || 0.001);
    const tubeRadius = Math.max(0.001, (Number(t.sy) || 0.05) * 0.5);
    const geometry = new THREE.TorusGeometry(
      Math.max(0.001, outerRadius - tubeRadius),
      tubeRadius,
      Math.max(4, Math.round(segments / 2)),
      segments,
    );
    geometry.rotateX(Math.PI / 2);
    return geometry;
  }

  function createEmptyLiquidGeometry() {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
    geometry.userData.hobunjiLinkedLiquidPlaceholder = true;
    return geometry;
  }

  function buildPartMesh(part, baseColor) {
    const mesh = originalBuildPartMesh(part, baseColor);
    if (!part || !mesh) return mesh;
    if(part.rockShape?.enabled)return mesh; // Stone conversion already owns the final geometry/finish, including cup and liquid-shaped components.

    if (part.kind === 'cup') {
      const replacement = createCupGeometry(part);
      mesh.geometry?.dispose?.();
      mesh.geometry = replacement;
      for (const material of (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).filter(Boolean)) {
        material.side = THREE.DoubleSide;
        material.needsUpdate = true;
      }
      mesh.userData.hobunjiHollowCup = true;
      mesh.userData.hobunjiOpenVessel = true;
    } else if (part.kind === 'liquidSurface') {
      // AuthoredFurniture replaces this with a disc derived from the linked cup.
      // Leaving the old cylinder here is dangerous: if the relationship is broken,
      // the fallback becomes an opaque/full-looking puck using normal furniture material.
      mesh.geometry?.dispose?.();
      mesh.geometry = createEmptyLiquidGeometry();
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.userData.hobunjiLinkedLiquidPlaceholder = true;
      mesh.userData.liquidContainerId = part.liquidContainerId || null;
    }
    return mesh;
  }

  if (!existingPartBuilder.__hobunjiVesselRuntimeWrapped) {
    buildPartMesh.__hobunjiVesselRuntimeWrapped = true;
    buildPartMesh.__hobunjiVesselRuntimeOriginal = originalBuildPartMesh;
    furniture.buildPartMesh = buildPartMesh;
  }

  // ── Async authored-furniture fallback upgrade ───────────────────────
  // game.js deliberately does not block scene construction on 36 JSON fetches.
  // Preserve that responsiveness, but make the crude procedural visual genuinely
  // temporary instead of permanently snapshotting whichever side won the race.
  const existingGroupBuilder = furniture.buildFurnitureGroup;
  const originalBuildFurnitureGroup = existingGroupBuilder?.__hobunjiAuthoredLiveUpgradeOriginal || existingGroupBuilder?.bind(furniture);

  function disposeFallbackVisual(root) {
    root?.traverse?.((object) => {
      if (object.userData?.hobunjiSharedWallTorchArt) return; // Several wall torches reuse one cached PNG geometry/material; an upgrade must not dispose the other torches' GPU resources.
      object.geometry?.dispose?.();
      for (const material of (Array.isArray(object.material) ? object.material : [object.material]).filter(Boolean)) {
        // Textures in ProceduralFurniture are cached/shared; disposing a material
        // is safe, disposing material.map here would invalidate other furniture.
        material.dispose?.();
      }
    });
  }

  // Preserve the existing cup transform, authored part IDs and furniture
  // root: nest-content placement, branch elevation and collision stay unchanged.
  function applyWovenNest(group, key, bodyPart, bodyMesh, rimMesh) {
    if (!group || !bodyMesh || !bodyPart || group.userData?.wovenNest) return false;
    const build = window.LiveRootGrowth?.buildWovenNest; // Completed branch-only geometry, not an animated growth instance.
    if (typeof build !== 'function') {
      group.userData.wovenNestError = 'LiveRootGrowth.buildWovenNest unavailable';
      return false;
    }
    try {
      const woven = build(THREE, bodyPart, key);
      if (!woven) return false;
      bodyMesh.geometry?.dispose?.();
      for (const material of (Array.isArray(bodyMesh.material) ? bodyMesh.material : [bodyMesh.material]).filter(Boolean)) material.dispose?.();
      bodyMesh.geometry = woven.geometry;
      bodyMesh.material = woven.material;
      bodyMesh.layers?.enable?.(1);
      Object.assign(bodyMesh.userData, woven.userData);
      // Retain the rim's authored transform/identity but remove it from both
      // rendering and mesh raycasts. Only the actual wood tubes are visible.
      if (rimMesh) {
        rimMesh.visible = false;
        rimMesh.geometry?.setDrawRange?.(0, 0);
        rimMesh.layers?.disable?.(1);
        rimMesh.userData.noOutline = true;
      }
      group.userData.wovenNest = true;
      delete group.userData.wovenNestError;
      group.userData.wovenNestBranchCount = woven.userData.wovenNestBranchCount;
      group.userData.wovenNestTriangles = woven.userData.wovenNestTriangles;
      return true;
    } catch (error) {
      // Leave the original hollow cup usable if a renderer dependency failed.
      group.userData.wovenNestError = String(error?.message || error);
      console.warn('[woven nest]', group.userData.wovenNestError);
      return false;
    }
  }

  function upgradeProceduralNestToOpenCup(group, key) {
    if (!group || (key !== 'nest' && key !== 'nestBranch')) return group;
    const recipe = furniture.CATALOG?.[key] || [];
    const bodyPart = recipe[0];
    const rimPart = recipe[1];
    const bodyMesh = group.children?.[0];
    const rimMesh = group.children?.[1];
    if (!bodyPart || !bodyMesh) return group;

    // The old nest borrowed Bucket's capped cylinder + top disc, which visually
    // covered most of the clutch. Reuse the Furniture Editor/Open Barrel cup
    // proportions instead: a real cavity with no top cap, while preserving the
    // existing nest diameter, taper, height, color, and footprint.
    const cupPart = {
      ...bodyPart,
      kind: 'cup',
      innerScale: 0.78,
      basinDepth: 0.12,
    };
    bodyMesh.geometry?.dispose?.();
    bodyMesh.geometry = createCupGeometry(cupPart);
    for (const material of (Array.isArray(bodyMesh.material) ? bodyMesh.material : [bodyMesh.material]).filter(Boolean)) {
      material.side = THREE.DoubleSide;
      material.needsUpdate = true;
    }
    bodyMesh.userData.hobunjiHollowCup = true;
    bodyMesh.userData.hobunjiOpenVessel = true;
    bodyMesh.userData.hobunjiOpenNestBody = true;

    // Keep the brighter woven rim from the previous nest silhouette, but make
    // it a ring instead of a solid disc so eggs/babies remain visible through it.
    if (rimPart && rimMesh) {
      rimMesh.geometry?.dispose?.();
      rimMesh.geometry = createHoopGeometry(rimPart);
      rimMesh.userData.hobunjiOpenNestRim = true;
    }

    group.userData = group.userData || {};
    group.userData.hobunjiOpenNest = true;
    group.userData.hobunjiOpenNestSource = 'furniture-cup-preset';
    applyWovenNest(group, key, cupPart, bodyMesh, rimMesh);
    return group;
  }

  function isDescendantOf(node, ancestor) {
    for (let current = node; current; current = current.parent) if (current === ancestor) return true;
    return false;
  }

  function adoptAuthoredVisual(target, fallbackChildren, data, baseColor) {
    const authoredRuntime = window.AuthoredFurniture;
    if (!target || !data || !authoredRuntime?.buildGroup || target.userData?.authoredFurnitureUpgraded) return false;
    const replacement = authoredRuntime.buildGroup(data, baseColor);
    if (!replacement) return false;

    // Remove ONLY children that belonged to the original procedural fallback.
    // Callers are free to have attached lights, particle helpers, interaction
    // markers, etc. after buildFurnitureGroup returned; those must survive.
    // A caller may also have re-parented the fallback deeper inside `target`
    // (HouseWindowLinkage mounts a window's single visual root under its
    // sheared wall-aperture group). That fallback is still stale and must go,
    // and a one-for-one replacement takes over its parent and local
    // transform — otherwise the authored copy lands unmounted on the root
    // next to a leftover placeholder.
    let adoptedSlot = null;
    for (const child of fallbackChildren) {
      const parent = child?.parent;
      if (!parent || !isDescendantOf(parent, target)) continue;
      if (parent !== target && fallbackChildren.length === 1 && replacement.children.length === 1) {
        adoptedSlot = { parent, position: child.position.clone(), quaternion: child.quaternion.clone(), scale: child.scale.clone() };
      }
      parent.remove(child);
      disposeFallbackVisual(child);
    }
    for (const child of [...replacement.children]) {
      if (!adoptedSlot) { target.add(child); continue; }
      adoptedSlot.parent.add(child);
      child.position.copy(adoptedSlot.position);
      child.quaternion.copy(adoptedSlot.quaternion);
      child.scale.copy(adoptedSlot.scale);
    }

    target.name = replacement.name || target.name;
    Object.assign(target.userData, replacement.userData || {}, {
      authoredFurnitureKey: data.key || target.userData?.pendingAuthoredFurnitureKey || null,
      authoredFurnitureUpgraded: true,
      authoredFurnitureUpgradeSource: 'async-fallback-upgrade',
      pendingAuthoredFurnitureKey: null,
    });
    // A failed fallback must not leave a stale success/error on the authored result.
    if (data.key === 'nest' || data.key === 'nestBranch') {
      target.userData.wovenNest = replacement.userData?.wovenNest === true;
      target.userData.wovenNestBranchCount = replacement.userData?.wovenNestBranchCount || 0;
      target.userData.wovenNestTriangles = replacement.userData?.wovenNestTriangles || 0;
      target.userData.wovenNestError = replacement.userData?.wovenNestError || null;
    }
    target.updateMatrixWorld?.(true);
    window.FestivalProps?.onAuthoredFurnitureReady?.(target); // Applies intrinsic arch span only after final authored mesh ownership is known.
    if (target.userData.instanceSurfacePlacements) authoredRuntime.setItemPlacements(target, data, target.userData.instanceSurfacePlacements); // Instance arrangements survive the same asynchronous upgrade as authored furniture.
    window.FurniturePatternSurfaces?.applyOverrides?.(target, target.userData?.patternOverrides); // Instance decorations survive asynchronous replacement of the procedural placeholder.
    window.InteriorEnvironmentRuntime?.fitCeilingFurniture?.(target); // Asynchronously upgraded ladders reach the correct ceiling, even if the scene was already built.
    window.InteriorFireFloorRuntime?.onAuthoredFurnitureReady?.(target, data, data.key || target.userData?.authoredFurnitureKey); // Reattaches part-bound ambient VFX only after the real authored mesh map exists.
    window.FurnitureTableSystem?.refreshPlayerGeometry?.(target); // Refresh registered player bounds after the authored geometry replaces the placeholder.
    return true;
  }

  function buildFurnitureGroup(key, baseColor) {
    const authoredRuntime = window.AuthoredFurniture;
    const cached = authoredRuntime?.peek?.(key);
    if (cached && authoredRuntime?.buildGroup) {
      const ready = authoredRuntime.buildGroup(cached, baseColor);
      if (ready?.userData) {
        ready.userData.authoredFurnitureUpgraded = true;
        ready.userData.authoredFurnitureUpgradeSource = 'ready-at-build';
      }
      window.InteriorFireFloorRuntime?.onAuthoredFurnitureReady?.(ready, cached, cached.key || key); // Keeps cached authored furniture on the same ambient-VFX readiness path as async upgrades.
      return ready;
    }

    const group = originalBuildFurnitureGroup ? originalBuildFurnitureGroup(key, baseColor) : new THREE.Group();
    upgradeProceduralNestToOpenCup(group, key);
    if (!group || !key || !authoredRuntime?.load || !authoredRuntime?.buildGroup) return group;

    const fallbackChildren = [...group.children];
    group.userData = group.userData || {};
    group.userData.pendingAuthoredFurnitureKey = key;
    group.userData.authoredFurnitureFallback = true;

    Promise.resolve(authoredRuntime.load(key))
      .then((data) => {
        if (group.userData.authoredFurnitureDisposed) return; // A removed festival structure must not allocate a fresh mesh/material set after its async load finishes.
        if (!data) {
          group.userData.pendingAuthoredFurnitureKey = null;
          group.userData.authoredFurnitureFallbackMissing = true;
          return;
        }
        if (adoptAuthoredVisual(group, fallbackChildren, data, baseColor)) {
          group.userData.authoredFurnitureFallback = false;
        }
      })
      .catch((error) => {
        group.userData.pendingAuthoredFurnitureKey = null;
        group.userData.authoredFurnitureFallbackError = String(error?.message || error || 'load failed');
      });

    return group;
  }

  if (existingGroupBuilder && !existingGroupBuilder.__hobunjiAuthoredLiveUpgradeWrapped) {
    buildFurnitureGroup.__hobunjiAuthoredLiveUpgradeWrapped = true;
    buildFurnitureGroup.__hobunjiAuthoredLiveUpgradeOriginal = originalBuildFurnitureGroup;
    furniture.buildFurnitureGroup = buildFurnitureGroup;
  }

  function loadInteriorFireFloorCompanions() {
    if (typeof document === 'undefined') return;
    const currentSrc = document.currentScript?.src || ''; // Resolves sibling scripts correctly in both docs/index.html and the nested Interior Editor bridge.
    const coreSrc = currentSrc ? new URL('interior-fire-floor-runtime.js?v=20261119visualauth2', currentSrc).href : 'js/interior-fire-floor-runtime.js?v=20261119visualauth2';
    const integrationSrc = currentSrc ? new URL('interior-fire-floor-integration.js?v=20261115ikmcLadderAlias1', currentSrc).href : 'js/interior-fire-floor-integration.js?v=20261115ikmcLadderAlias1';
    const hasScript = fileName => [...document.scripts].some(script => script.src && script.src.includes('/' + fileName)); // Avoids duplicate requests if another dev surface explicitly loaded the companions.
    if (document.readyState === 'loading') {
      if (!window.InteriorFireFloorRuntime?.installed && !hasScript('interior-fire-floor-runtime.js')) document.write(`<script src="${coreSrc}"><\/script>`);
      if (!window.InteriorFireFloorIntegration?.installed && !hasScript('interior-fire-floor-integration.js')) document.write(`<script src="${integrationSrc}"><\/script>`);
      return;
    }
    if (!window.InteriorFireFloorRuntime?.installed && !hasScript('interior-fire-floor-runtime.js')) {
      const script = document.createElement('script'); // Dynamic path used by the Interior Editor's post-parse furniture bridge.
      script.src = coreSrc;
      script.async = false;
      document.head.appendChild(script);
    }
    if (!window.InteriorFireFloorIntegration?.installed && !hasScript('interior-fire-floor-integration.js')) {
      const script = document.createElement('script'); // The integration waits for the core runtime if dynamic execution ordering differs by browser.
      script.src = integrationSrc;
      script.async = false;
      document.head.appendChild(script);
    }
  }

  window.FurnitureVesselRuntime = {
    installed: true,
    createCupGeometry,
    createEmptyLiquidGeometry,
    adoptAuthoredVisual,
    applyFurnitureProportions,
    latestChange: 'Ground and branch nests use static woven LiveRootGrowth branch geometry; authored transforms and open clutch basin are preserved.',
    liveAuthoredUpgrade: !!furniture.buildFurnitureGroup?.__hobunjiAuthoredLiveUpgradeWrapped,
  };
  loadInteriorFireFloorCompanions();
})();
