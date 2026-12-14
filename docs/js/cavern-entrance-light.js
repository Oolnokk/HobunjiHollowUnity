// Runtime-bound authored exit locale: the procedural rock shell owns the
// vestibule; a den-sized wilderness arch frames a stationary daylight mote.
(() => {
  'use strict';

  const SIDE = Object.freeze({ north: [0, -1, 0], east: [1, 0, -Math.PI / 2], south: [0, 1, Math.PI], west: [-1, 0, Math.PI / 2] }); // Outward X/Z and inward-facing plane yaw.
  const RADIUS_TILES = 2.8; // Existing daylight radius times the common indoor multiplier is seven tiles, matching the old entrance light.

  const RECESS_TILES = 0.28; // Visible depth of the rock nook before the pane, never the full sculpted vestibule.
  const ROCK_OVERLAP = 0.16; // Embed the pane perimeter in the rock rather than leaving hairline gaps.
  const SECTION_MARGIN = 0.75; // Search only the nearby rock around the doorway, not unrelated cave chambers.

  // Intersect the actual shell triangles with the pane's plane. Vertex-only
  // proximity tests miss long diagonal facets that cross the entire mouth.
  // Called once at scene construction, not from the daylight update loop.
  function sampleMouthSection(positions, indices, plane, normalOffset, tangentOffset, minT, maxT, include, indexCount = indices?.length || 0) {
    if (!indices?.length) return;
    for (let i = 0; i + 2 < Math.min(indexCount,indices.length); i += 3) {
      const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3; // Triangle vertex offsets.
      const da = positions[a + normalOffset] - plane, db = positions[b + normalOffset] - plane, dc = positions[c + normalOffset] - plane;
      if (Math.min(da, db, dc) > 0 || Math.max(da, db, dc) < 0) continue;
      const ta = positions[a + tangentOffset], tb = positions[b + tangentOffset], tc = positions[c + tangentOffset]; // Tangential extent rejects unrelated triangles.
      if (Math.min(ta, tb, tc) > maxT || Math.max(ta, tb, tc) < minT) continue;
      const hits = []; // At most three distinct intersection points, including coplanar triangles.
      const edgeHit = (u, v, du, dv) => {
        if (du === 0) hits.push([positions[u + tangentOffset], positions[u + 1]]);
        if ((du < 0 && dv > 0) || (du > 0 && dv < 0)) {
          const t = du / (du - dv);
          hits.push([positions[u + tangentOffset] + (positions[v + tangentOffset] - positions[u + tangentOffset]) * t,
            positions[u + 1] + (positions[v + 1] - positions[u + 1]) * t]);
        }
      };
      edgeHit(a, b, da, db); edgeHit(b, c, db, dc); edgeHit(c, a, dc, da);
      for (const [t, y] of hits) if (t >= minT && t <= maxT) include(t, y);
      // A long section can pass through the doorway even when both of its
      // endpoints lie outside the search band. Clip it before taking bounds.
      for (let j = 0; j < hits.length; j++) for (let k = j + 1; k < hits.length; k++) {
        const [t0, y0] = hits[j], [t1, y1] = hits[k];
        for (const limit of [minT, maxT]) {
          if ((t0 < limit && t1 > limit) || (t1 < limit && t0 > limit)) include(limit, y0 + (y1 - y0) * (limit - t0) / (t1 - t0));
        }
      }
    }
  }

  function mouthBounds(entranceTiles, mapData, surfaceYAt) {
    const exterior = (mapData?.exits || []).filter(exit => !exit.puzzleCaveStoneExit && !exit.targetMap && !exit.requiresKeyItem && !exit.hiddenUntilKeyItem); // Secret doors and returns to another underground map cannot emit outdoor light.
    const exit = exterior.find(record => (record.tiles || []).some(tile => entranceTiles.has(tile.join(','))));
    if (!exit) return null;
    const carved = mapData.mesh?.exteriorMouth; // Actual sculpted opening; a recarve need not have the original transition width.
    const carvedKeys = carved ? new Set(carved.tiles.map(tile => tile.join(','))) : null;
    const floorKeys = new Set((mapData.floor || []).map(tile => tile.join(','))); // Prevent the backing from spilling into another playable tunnel.
    const [dx, dz, yaw] = SIDE[String(carved?.side || exit.side || 'south').toLowerCase()] || SIDE.south;
    const tiles = (exit.tiles || []).filter(tile => entranceTiles.has(tile.join(',')) && tile.length === 2 && tile.every(Number.isFinite) &&
      (!carvedKeys || carvedKeys.has(tile.join(','))) && !floorKeys.has((tile[0]+dx)+','+(tile[1]+dz)));
    if (!tiles.length) return null;
    const normalAxis = dx ? 0 : 1, tangentAxis = 1 - normalAxis; // Coordinates are col,row before conversion to world X,Z.
    const sign = dx || dz;
    const edgeTile = tiles.reduce((best, tile) => sign * tile[normalAxis] > sign * best ? tile[normalAxis] : best, tiles[0][normalAxis]);
    const edge = edgeTile + (sign > 0 ? 1 : 0);
    const boundaryTiles = tiles.filter(tile => tile[normalAxis] === edgeTile);
    const min = Math.min(...boundaryTiles.map(tile => tile[tangentAxis]));
    const max = Math.max(...boundaryTiles.map(tile => tile[tangentAxis])) + 1;
    const floorSamples = boundaryTiles.map(([c,r]) => Number(surfaceYAt?.(c,r))).filter(Number.isFinite);
    const floor = floorSamples.length ? Math.min(...floorSamples) : (Number(mapData.floorSurfaceY) || 0); // Actual walkable shell floor, including nonzero cave elevations.
    const plane = edge + sign * RECESS_TILES; // Just inside the carved nook, past the playable threshold.
    let left = min, right = max, bottom = floor, top = -Infinity; // Seal the full threshold even if some shell samples are missing.
    const positions = mapData.mesh?.positions || []; // Original shell, before UV splitting.
    const indices = mapData.mesh?.indices;
    const heightScale = Math.max(1, Number(mapData.mesh?.wallHeightScale) || 1);
    const heightBase = Number(mapData.mesh?.wallHeightBaseY) || 0;
    const normalOffset = dx ? 0 : 2, tangentOffset = dx ? 2 : 0; // Convert tile-axis indices to packed XYZ offsets.
    let leftLimit = -Infinity, rightLimit = Infinity; // A nearby walkable tile is a hard lateral limit on the recessed pane.
    for (const tile of mapData.floor || []) {
      if (tile[normalAxis] !== edgeTile + sign) continue;
      const t = tile[tangentAxis];
      if (t+1 <= min) leftLimit = Math.max(leftLimit,t+1);
      if (t >= max) rightLimit = Math.min(rightLimit,t);
    }
    const minT = Math.max(min - SECTION_MARGIN,leftLimit), maxT = Math.min(max + SECTION_MARGIN,rightLimit); // Search only the rock between neighboring playable tiles.
    const indexCount = carved?.shellIndexCount ?? indices?.length ?? 0; // Size from the original sculpted rock.
    const positionCount = carved?.shellPositionCount ?? positions.length; // Same bound for the vertex-only compatibility path.
    const include = (tangent, rawY) => {
      if (!Number.isFinite(tangent) || !Number.isFinite(rawY)) return;
      const y = rawY > heightBase ? heightBase + (rawY - heightBase) * heightScale : rawY;
      left = Math.min(left, tangent); right = Math.max(right, tangent);
      bottom = Math.min(bottom, y); top = Math.max(top, y);
    };
    sampleMouthSection(positions, indices, plane, normalOffset, tangentOffset, minT, maxT, include, indexCount);
    // Also sample the throat itself for roof/floor continuity and simplified
    // legacy meshes that have vertices but no usable triangle index.
    sampleMouthSection(positions, indices, edge, normalOffset, tangentOffset, minT, maxT, include, indexCount);
    if (!indexCount || !(top > floor + 0.5)) {
      for (let i = 0; i + 2 < Math.min(positionCount,positions.length); i += 3) {
        const normal = positions[i + normalOffset], tangent = positions[i + tangentOffset];
        if (Math.min(Math.abs(normal - edge), Math.abs(normal - plane)) > 0.06 || tangent < minT || tangent > maxT) continue;
        include(tangent, positions[i + 1]);
      }
    }
    // Embed all four sides past the real shell. Depth testing lets the
    // irregular rock cut the silhouette, including when viewed diagonally.
    top = top > floor + 0.5 ? top : floor + 2.4;
    left = Math.max(left - ROCK_OVERLAP,leftLimit); right = Math.min(right + ROCK_OVERLAP,rightLimit); // Embed in rock, never extend into a walkable neighbor.
    bottom -= ROCK_OVERLAP; top += ROCK_OVERLAP;
    const tangentCenter = (left + right) / 2;
    return { x: dx ? plane : tangentCenter, z: dz ? plane : tangentCenter,
      y: (bottom + top) / 2, width: right - left, height: top - bottom, yaw, floor, dx, dz, edge, boundaryTiles };
  }

  function exitPlan(entranceTiles, mapData, surfaceYAt) {
    const bounds = mouthBounds(entranceTiles, mapData, surfaceYAt);
    if (!bounds) return null;
    const {dx,dz,edge,yaw,floor,boundaryTiles} = bounds;
    const floorKeys = new Set((mapData.floor || []).map(tile => tile.join(',')));
    const footprint = mapData.mesh?.exteriorMouth?.footprint ??
      boundaryTiles.flatMap(([c,r]) => [1,2].map(n => [c+dx*n,r+dz*n]));
    const recess = new Set(footprint.filter(tile => !floorKeys.has(tile.join(','))).map(tile=>tile.join(','))); // Real carved cells, excluding all playable neighbors.
    const cells = []; // A rectangle extending straight outward from the selected throat, not a lopsided recess bounding box.
    for (let step=1; ; step++) {
      const strip = boundaryTiles.map(([c,r])=>[c+dx*step,r+dz*step]);
      if (!strip.every(tile=>recess.has(tile.join(',')))) break;
      cells.push(...strip);
    }
    if (!cells.length) return null;
    const minX=Math.min(...cells.map(t=>t[0])), maxX=Math.max(...cells.map(t=>t[0]))+1;
    const minZ=Math.min(...cells.map(t=>t[1])), maxZ=Math.max(...cells.map(t=>t[1]))+1;
    const x=(minX+maxX)/2, z=(minZ+maxZ)/2; // Center of the actual authored exit footprint.
    return { x,z,floor,yaw,footprint:cells,width:dx?maxZ-minZ:maxX-minX,
      depth:dx?maxX-minX:maxZ-minZ,height:bounds.height,
      frontX:dx?edge+dx*.06:x, frontZ:dz?edge+dz*.06:z };
  }

  async function build({ THREE, scene, entranceTiles, surfaceYAt, mapData, ensureCurrent }) {
    if (!THREE || !scene || !entranceTiles?.size || !mapData) return null;
    const runtime = window.DaylightWindowRuntime;
    const furniture = window.AuthoredFurniture; // Lich-heart stationary radial particle renderer.
    if (!runtime?.registerCavernEntrance || !furniture?.createEmitterVisual) return null;
    const existing = runtime.getCavernEntrance?.(scene);
    if (existing) return existing.mesh;
    const plan = exitPlan(entranceTiles,mapData,surfaceYAt);
    if (!plan) return null;
    const features = window.ZoneDenTotemFeatures;
    const locale = await features?.loadCavernExitLocale?.();
    ensureCurrent?.();
    const oldFacade = scene.getObjectByName?.('CavernExitFacade');
    const facade = oldFacade || await features?.buildInteriorCaveFacade?.(plan,locale);
    try { ensureCurrent?.(); }
    catch (error) {
      if (facade && !oldFacade) facade.geometry?.dispose?.(); // A cancelled build never handed this private clone to the room owner.
      throw error;
    }
    const concurrent = runtime.getCavernEntrance?.(scene);
    if (concurrent) {
      if (facade && !oldFacade) facade.geometry?.dispose?.();
      return concurrent.mesh;
    }
    const light = locale?.meta?.cavernExit?.light || {};
    const radius = Math.max(.2, Math.min(plan.depth*.48, Math.max(plan.width,plan.depth)*.5*(Number(light.radiusScale)||.9)));
    const glow = furniture.createEmitterVisual(scene, {
      id:'cavernExteriorDaylight', type:'glowingSphere', enabled:true, rate:0, speed:0,
      size:radius*2, colorA:'#ffffff', colorB:'#ffffff',
      position:{x:plan.x,y:plan.floor+Math.max(radius,Number(light.height)||1.15),z:plan.z}
    }); // Same static two-sprite mote as Lich-hearts; no new particle loop.
    const mote = glow.points.parent; // The emitter anchor is the scene-owned daylight source and visibility handle.
    mote.name = 'CavernExteriorDaylight';
    mote.userData.cavernExteriorDaylight = true;
    // Three sprites share a quad by default; interior teardown disposes every
    // geometry it traverses, so these sprites need scene-owned geometry.
    for (const sprite of mote.children) sprite.geometry = sprite.geometry.clone();
    // Scene.clear() also dispatches removed. Release private resources,
    // never the shared Lich-heart radial texture.
    mote.addEventListener('removed', () => {
      for (const sprite of mote.children) sprite.geometry.dispose();
      glow.dispose();
    });
    if (facade && !oldFacade) scene.add(facade);
    runtime.registerCavernEntrance(scene,mote,Number(light.radiusTiles)||RADIUS_TILES,radius,mote.children);
    scene.userData.cavernExitLocale = { localeId:'locale_cavern_exit',footprint:plan.footprint,
      center:[mote.position.x,mote.position.y,mote.position.z],radius,facadeReady:!!facade,
      facadeScale:facade?.scale.toArray() || null, effect:'glowingSphere' };
    window.__farmLog?.('[cavern exit] '+JSON.stringify(scene.userData.cavernExitLocale),facade?'info':'warn');
    return mote;
  }

  window.CavernEntranceLight = Object.freeze({ installed: true, build, __test: Object.freeze({ mouthBounds, exitPlan }) });
})();
