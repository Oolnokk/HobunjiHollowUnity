// Southern Cloud Forest runtime: generated-wilderness entry repair, north-cliff
// removal and karst towers (generator side), plus the tree-wall / original-cliff
// boundary setting, which thins border-terrain.js's Shadewood wall to 25% and
// gives it shell outlines (scenery side). Loaded from temporary-locales.js after
// wilderness-map-generator.js and before border-terrain.js. The entrance road
// bricks are paved by border-terrain.js (paveAuthoredRoad).
(function (root) {
  'use strict';

  const CLOUD_ID = 'map_southern_cloud_forest';

  const TREE_WALL_KEY = 'hobunji_cloud_forest_tree_wall_v1';
  const DENSITY_KEEP = 0.25;
  const OUTLINE_LAYER = globalThis.HobunjiRenderLayers?.SHELL_OUTLINE ?? 1; // Named in js/render-layers.js.
  const readStorage = (key, fallback = null) => {
    try { const v = root.localStorage?.getItem(key); return v == null ? fallback : v; }
    catch (_) { return fallback; }
  };
  const writeStorage = (key, value) => {
    try { root.localStorage?.setItem(key, String(value)); } catch (_) {}
  };
  const log = (message, level = 'info', category = 'world') => {
    if (typeof root.__farmLog === 'function') root.__farmLog(message, level, category);
    else if (level === 'warn' || level === 'error') console.warn(message);
  };
  const treeWallEnabled = () => readStorage(TREE_WALL_KEY, '1') !== '0';

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function hash01(a, b, salt = 0) {
    let h = (2166136261 ^ (Math.round(a * 8) * 374761393) ^ (Math.round(b * 8) * 668265263) ^ (salt * 2246822519)) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    return (h >>> 0) / 4294967296;
  }

  function workspaceRoot(workspace) {
    return workspace?.maps?.find(m => !m?.isSubmap) || workspace?.maps?.[0] || null;
  }

  function transitionSide(transition, map) {
    const label = String(transition?.label || '').toLowerCase();
    for (const side of ['north', 'south', 'west', 'east']) if (label.includes(side)) return side;
    const c = Number(transition?.col), r = Number(transition?.row);
    if (!Number.isFinite(c) || !Number.isFinite(r) || !map) return null;
    const distances = [
      ['north', r], ['south', Math.max(0, map.rows - 1 - r)],
      ['west', c], ['east', Math.max(0, map.cols - 1 - c)],
    ];
    distances.sort((a, b) => a[1] - b[1]);
    return distances[0][0];
  }

  function edgeAxisLimit(map, side) {
    return side === 'north' || side === 'south' ? map.cols : map.rows;
  }

  function edgeCoords(side, axis, inward, map) {
    if (side === 'north') return [axis, inward];
    if (side === 'south') return [axis, map.rows - 1 - inward];
    if (side === 'west') return [inward, axis];
    return [map.cols - 1 - inward, axis];
  }

  function mapTile(map, c, r) {
    return map?.tiles?.[`${c},${r}`] || null;
  }

  function isPathTile(map, c, r) {
    return String(mapTile(map, c, r)?.type || '').toLowerCase() === 'path';
  }

  function edgePathRuns(map, side) {
    if (!map || !side) return [];
    const limit = edgeAxisLimit(map, side);
    const out = [];
    let start = -1;
    for (let axis = 0; axis <= limit; axis++) {
      let hit = false;
      if (axis < limit) {
        const [c, r] = edgeCoords(side, axis, 0, map);
        hit = isPathTile(map, c, r);
      }
      if (hit && start < 0) start = axis;
      if (!hit && start >= 0) {
        out.push({ start, end: axis - 1, width: axis - start, center: (start + axis - 1) * 0.5 });
        start = -1;
      }
    }
    return out;
  }

  function findEntryRun(map, side, transition) {
    const runs = edgePathRuns(map, side);
    if (!runs.length) return null;
    const axis = side === 'north' || side === 'south' ? Number(transition?.col) : Number(transition?.row);
    if (Number.isFinite(axis)) {
      const containing = runs.find(run => axis >= run.start && axis <= run.end);
      if (containing) return containing;
      runs.sort((a, b) => Math.abs(a.center - axis) - Math.abs(b.center - axis) || b.width - a.width);
      return runs[0];
    }
    runs.sort((a, b) => b.width - a.width);
    return runs[0];
  }

  function setTransitionOnEdge(transition, side, axis, map) {
    if (!transition || !map) return;
    if (side === 'north') { transition.col = axis; transition.row = 0; }
    else if (side === 'south') { transition.col = axis; transition.row = map.rows - 1; }
    else if (side === 'west') { transition.col = 0; transition.row = axis; }
    else { transition.col = map.cols - 1; transition.row = axis; }
  }

  // The old entry gate used the same wide rectangle both to flatten a safe
  // opening through boundary cliffs and to paint the visible road. Keep the
  // wide, walkable clearance but turn only a narrow center strip back into
  // visible path. This is a post-export repair so all generated wilderness
  // maps benefit without duplicating the 400 KB generator.
  function repairGeneratedEntryWorkspace(workspace) {
    const map = workspaceRoot(workspace);
    if (!map?.tiles || !map.cols || !map.rows) return { repaired: false, reason: 'no-root-map' };
    const transition = (map.transitions || []).find(t => t?.id === 'sp_generated_entry')
      || (map.transitions || []).find(t => /^Entry\s/i.test(String(t?.label || '')));
    if (!transition) return { repaired: false, reason: 'no-entry-transition' };
    const side = transitionSide(transition, map);
    if (!side) return { repaired: false, reason: 'no-entry-side' };
    const run = findEntryRun(map, side, transition);
    if (!run) return { repaired: false, reason: 'no-edge-path', side };

    const centerAxis = clamp(Math.round(run.center), 0, edgeAxisLimit(map, side) - 1);
    const corridorHalf = 1; // three final tiles wide after the generator's 2x density scale.
    const narrowStart = centerAxis - corridorHalf;
    const narrowEnd = centerAxis + corridorHalf;
    let trimmed = 0;
    let repairedSlices = 0;

    // Only trim a genuinely over-wide gate. Once the broad rectangle stops and
    // the ordinary generated route takes over, two consecutive low-fill slices
    // end the repair so downstream path bends/branches are untouched.
    if (run.width > 4) {
      const inwardLimit = Math.min(side === 'north' || side === 'south' ? map.rows : map.cols, 48);
      const minimumBroadCount = Math.max(4, Math.ceil(run.width * 0.55));
      let misses = 0;
      for (let inward = 0; inward < inwardLimit; inward++) {
        let pathCount = 0;
        for (let axis = run.start; axis <= run.end; axis++) {
          const [c, r] = edgeCoords(side, axis, inward, map);
          if (isPathTile(map, c, r)) pathCount++;
        }
        if (pathCount < minimumBroadCount) {
          misses++;
          if (misses >= 2) break;
          continue;
        }
        misses = 0;
        repairedSlices++;
        for (let axis = run.start; axis <= run.end; axis++) {
          if (axis >= narrowStart && axis <= narrowEnd) continue;
          const [c, r] = edgeCoords(side, axis, inward, map);
          const tile = mapTile(map, c, r);
          if (!tile || String(tile.type || '').toLowerCase() !== 'path') continue;
          tile.type = 'grass';
          trimmed++;
        }
      }
    }

    setTransitionOnEdge(transition, side, centerAxis, map);
    const marker = (map.routes || []).find(route => route?.id === 'route_map_entry_marker');
    if (marker) {
      const [c, r] = edgeCoords(side, centerAxis, 0, map);
      marker.nodes = [[c, r]];
    }
    map.generatedFrom = {
      ...(map.generatedFrom || {}),
      entryPathSwatheTrimmed: trimmed,
      entryPathRepairSlices: repairedSlices,
      entryTransferAligned: true,
      entryTransferSide: side,
      entryTransferAxis: centerAxis,
    };
    return { repaired: true, side, centerAxis, trimmed, repairedSlices, originalWidth: run.width };
  }

  function plateauElevationMap(workspace) {
    return new Map((workspace?.plateauGroups || []).map(group => [group.id, Number(group.elevation) || 0]));
  }

  function modeNumber(values) {
    if (!values.length) return 0;
    const counts = new Map();
    for (const value of values) {
      const key = Number(value) || 0;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
  }

  // Cloud Forest is supposed to continue uphill beyond the north edge, not
  // terminate in the generic wilderness escarpment. Preserve each generated
  // boundary plateau's own footprint/submap identity, but normalize its tier to
  // the first real inland terrain at that column and remove cliff semantics.
  function removeCloudForestNorthCliffs(workspace) {
    const map = workspaceRoot(workspace);
    if (!map?.tiles) return { removed: 0, groups: 0 };
    const elevations = plateauElevationMap(workspace);
    const targetTiersByGroup = new Map();
    let removed = 0;

    for (const [key, tile] of Object.entries(map.tiles)) {
      if (!tile?.borderEscarpment || tile.borderEscarpmentSide !== 'north') continue;
      const [c, r] = key.split(',').map(Number);
      let inlandTier = 0;
      for (let d = 1; d <= 24 && r + d < map.rows; d++) {
        const candidate = map.tiles[`${c},${r + d}`];
        if (!candidate || candidate.borderEscarpment || candidate.distantBoundaryLandscape) continue;
        inlandTier = candidate.plateau ? (elevations.get(candidate.plateau) || 0) : 0;
        break;
      }
      if (tile.plateau) {
        let values = targetTiersByGroup.get(tile.plateau);
        if (!values) targetTiersByGroup.set(tile.plateau, values = []);
        values.push(inlandTier);
        // Prevent runtime's plateau-ring classifier from turning the retained
        // boundary footprint back into an impassable cliff face.
        tile.borderEntryGate = true;
      }
      if (String(tile.type || '').toLowerCase() === 'rock') tile.type = 'grass';
      delete tile.borderEscarpment;
      delete tile.generatedBorderEscarpment;
      delete tile.borderEscarpmentDepth;
      delete tile.borderEscarpmentSide;
      delete tile.borderEscarpmentHeightBonus;
      removed++;
    }

    for (const [groupId, values] of targetTiersByGroup) {
      const tier = modeNumber(values);
      const group = (workspace.plateauGroups || []).find(item => item.id === groupId);
      if (group) group.elevation = tier;
      for (const mapOut of (workspace.maps || [])) {
        if (mapOut?.plateauGroupId === groupId) mapOut.elevation = tier;
      }
    }
    if (removed) {
      map.generatedFrom = { ...(map.generatedFrom || {}), northBoundaryCliffsRemoved: removed };
      workspace.generatorPreset = { ...(workspace.generatorPreset || {}), northBoundaryCliffsRemoved: true };
    }
    return { removed, groups: targetTiersByGroup.size };
  }

  // The entrance-road bricks are paved by js/border-terrain.js (paveAuthoredRoad)
  // with the shared js/path-brick-builder.js builder, once this module's
  // incline reshape and road centre (authoredCloudForestScenery) are in place.

  // Build karst towers as *nested* plateau groups on the existing cloud-forest
  // terraces. This zone already paints almost its entire ground as plateau;
  // writing new masks onto the root would erase original cliffs/paths.
  function addCloudForestKarstPlateaus(workspace) {
    const rootMap=workspaceRoot(workspace);
    if (!rootMap?.tiles || !Array.isArray(workspace?.maps) || !Array.isArray(workspace?.plateauGroups))
      return {clusters:0,towers:0,reason:'missing-workspace'};
    if(rootMap.generatedFrom?.cloudKarstTowers)return rootMap.generatedFrom.cloudKarstTowers;
    const seed=String(rootMap.generatedFrom?.seed||'cloud-forest');
    const cols=Number(rootMap.cols)||0,rows=Number(rootMap.rows)||0;
    const random=(a,b,salt=0)=>hash01(a+seed.length*31,b+seed.charCodeAt((salt>>>1)%seed.length),salt+8179);
    const mapsByGroup=new Map(workspace.maps.filter(m=>m.isSubmap&&m.parentMapId===rootMap.id)
      .map(m=>[m.plateauGroupId,m])); // Eligible parent terrace must have a real painted, walkable child map.
    const elevations=new Map(workspace.plateauGroups.map(g=>[g.id,Number(g.elevation)||0]));
    const reserved=new Set(); // Newly raised masks cannot overlap one another.
    const blocked=t=>!t||!['grass','shrub','weeds'].includes(String(t.type||'').toLowerCase())
      ||t.borderEscarpment||t.borderEntryGate||t.distantBoundaryLandscape
      ||(t.generatedObjectType&&!['copse','bush','fruitBush','mushroomPatch','foragePlant'].includes(t.generatedObjectType));
    const shapeAt=(cx,cz,rx,rz,salt)=>{
      const cells=[];
      for(let r=Math.floor(cz-rz-1);r<=Math.ceil(cz+rz+1);r++)
        for(let c=Math.floor(cx-rx-1);c<=Math.ceil(cx+rx+1);c++){
          const u=(c+.5-cx)/rx,v=(r+.5-cz)/rz;
          const rough=(random(c*13,r*17,salt)-.5)*.13;
          if(u*u+v*v<=(1+rough)**2)cells.push([c,r]);
        }
      return cells;
    };
    function candidate(cx,cz,salt) {
      const rx=3.8+random(cx,cz,salt+1)*1.3,rz=4.8+random(cz,cx,salt+2)*1.6;
      const shape=shapeAt(cx,cz,rx,rz,salt+3);
      if(shape.length<37)return null;
      const source=rootMap.tiles[Math.floor(cx)+','+Math.floor(cz)];
      const groupId=source?.plateau,parent=mapsByGroup.get(groupId);
      if(!parent)return null;
      // The footprint belongs to a single existing plateau; neighboring
      // terraces are fine, but roads, rivers and cave entrances remain untouched.
      for(const [c,r] of shape){
        if(c<9||r<9||c>=cols-9||r>=rows-9||reserved.has(c+','+r))return null;
        const rootTile=rootMap.tiles[c+','+r];
        if(rootTile?.plateau!==groupId||blocked(rootTile))return null;
        const parentTile=parent.tiles[(c-parent.anchorC)+','+(r-parent.anchorR)];
        if(!parentTile||blocked(parentTile)||parentTile.plateau)return null;
        for(let dz=-1;dz<=1;dz++)for(let dx=-1;dx<=1;dx++){
          const x=c+dx,z=r+dz,outer=rootMap.tiles[x+','+z];
          if(!outer||reserved.has(x+','+z)||['path','river','stream','waterfall'].includes(outer.type)
            ||outer.borderEscarpment||outer.borderEntryGate||outer.distantBoundaryLandscape
            ||['animalDen','caveOpening','secretCaveOpening','structure'].includes(outer.generatedObjectType))return null;
        }
      }
      return {cx,cz,shape,parent,groupId,baseTier:elevations.get(groupId)||0};
    }
    const centers=[]; // Uneven 2–4-pillar pockets rather than evenly spaced solitary monoliths.
    let towers=0,attempts=0;
    const clusterIds=new Set(),sites=[]; // Real cluster membership and per-pillar heights for mobile world-generation diagnostics.
    const clusterGoal=Math.max(2,Math.min(5,Math.round(cols*rows/9000)));
    for(let cluster=0;cluster<clusterGoal;cluster++){
      let anchor=null;
      for(let trial=0;trial<380&&!anchor;trial++){
        const c=16+Math.floor(random(cluster*719+trial,17,101)*Math.max(1,cols-32));
        const r=16+Math.floor(random(cluster*719+trial,41,103)*Math.max(1,rows-32));
        if(centers.some(p=>Math.hypot(p.cx-c,p.cz-r)<28))continue;
        attempts++;
        anchor=candidate(c,r,cluster*17+trial);
      }
      if(!anchor)continue;
      const goals=2+Math.floor(random(cluster,43,127)*3);
      let placed=0;
      for(let n=0;n<goals;n++){
        let site=n===0?anchor:null;
        for(let trial=0;trial<240&&!site;trial++){
          const angle=random(cluster*17+n,trial,131)*Math.PI*2;
          const d=11+random(n*19,cluster+trial,137)*13;
          const cx=Math.round(anchor.cx+Math.cos(angle)*d);
          const cz=Math.round(anchor.cz+Math.sin(angle)*d);
          if(centers.some(p=>Math.hypot(p.cx-cx,p.cz-cz)<10))continue;
          attempts++;
          site=candidate(cx,cz,cluster*31+n+trial);
        }
        if(!site)continue;
        const {shape,parent,baseTier}=site;
        const id='cloud_karst_'+cluster+'_'+n;
        const elevation=baseTier+5+Math.floor(random(site.cx,site.cz,151)*4);
        const minC=Math.min(...shape.map(t=>t[0])),maxC=Math.max(...shape.map(t=>t[0]));
        const minR=Math.min(...shape.map(t=>t[1])),maxR=Math.max(...shape.map(t=>t[1]));
        const mask=new Set(shape.map(([c,r])=>c+','+r));
        const minLocalC=minC-parent.anchorC,minLocalR=minR-parent.anchorR;
        const child={
          schema:'hobunji_map.v1',id:'map_generated_wilderness_'+id,
          name:'Cloud Forest Karst Pillar '+(towers+1),category:'exterior',
          cols:Math.max(1,maxC-minC-1),rows:Math.max(1,maxR-minR-1),
          tiles:{},objects:{},furniture:[],decor:[],routes:[],rivers:[],
          npcPaths:[],transitions:[],npcStations:[],buildings:[],
          isSubmap:true,parentMapId:parent.id,plateauGroupId:id,
          elevation,anchorC:minLocalC+1,anchorR:minLocalR+1,
        }; // Nested within its original plateau, retaining the original terrain underneath.
        for(const [c,r] of shape){
          const key=c+','+r,localKey=(c-parent.anchorC)+','+(r-parent.anchorR);
          parent.tiles[localKey]={type:'grass',crop:'',plateau:id}; // Paint exactly the new sheer rock footprint in the parent terrace.
          rootMap.tiles[key].cloudKarstTowerId=id; // Readable terrain-inspector marker; never changes the root parent-group ownership.
          reserved.add(key);
          if([[1,0],[-1,0],[0,1],[0,-1]].some(([dx,dz])=>!mask.has((c+dx)+','+(r+dz))))continue;
          const cc=c-minC-1,rr=r-minR-1;
          if(cc>=0&&rr>=0&&cc<child.cols&&rr<child.rows)
            child.tiles[cc+','+rr]={type:'grass',crop:''};
        }
        workspace.plateauGroups.push({id,number:workspace.plateauGroups.length+1,
          label:'Cloud Forest Karst Pillar '+(towers+1),elevation,color:'#8d9180'});
        workspace.maps.push(child);
        towers++;placed++;centers.push({cx:site.cx,cz:site.cz});
        clusterIds.add(cluster);sites.push({id,x:site.cx,z:site.cz,elevation});
      }
    }
    const report={clusters:clusterIds.size,towers,attempts,seed,sites};
    rootMap.generatedFrom={...rootMap.generatedFrom,cloudKarstTowers:report};
    workspace.generatorPreset={...workspace.generatorPreset,cloudKarstTowers:report};
    return report;
  }

  function patchGenerator() {
    const generator = root.WildernessMapGenerator;
    if (!generator?.generateZoneWorkspace || generator.__cloudForestRuntimeV2Generator) return;
    const original = generator.generateZoneWorkspace;
    generator.generateZoneWorkspace = function (zoneMapId, ...args) {
      const value = original.call(this, zoneMapId, ...args);
      const apply = workspace => {
        repairGeneratedEntryWorkspace(workspace);
        if (zoneMapId === CLOUD_ID) {
          // Tree-wall mode replaces the north escarpment with the uphill forest;
          // cliff mode keeps the generator's escarpment and its entry opening.
          if (treeWallEnabled()) removeCloudForestNorthCliffs(workspace);
          api.lastKarstReport = addCloudForestKarstPlateaus(workspace);
        }
        return workspace;
      };
      return value && typeof value.then === 'function' ? value.then(apply) : apply(value);
    };
    generator.__cloudForestRuntimeV2Generator = true;
  }

  function removeSceneObject(scene, object) {
    if (!scene || !object) return;
    scene.remove?.(object);
    if (Array.isArray(scene.items)) {
      const i = scene.items.indexOf(object);
      if (i >= 0) scene.items.splice(i, 1);
    }
  }

  function quarterAndOutlineForest(scene) {
    const collection = scene?.children || scene?.items || [];
    let groups = 0, before = 0, after = 0, outlinedBuckets = 0;
    for (const group of collection) {
      if (!group?.userData?.denseForestWall) continue;
      groups++;
      group.traverse?.(mesh => {
        if (!mesh?.isInstancedMesh) return;
        const n = Math.max(0, Number(mesh.count) || 0);
        before += n;
        if (!mesh.userData.cloudForestQuarterDensity) {
          const matrix = new root.THREE.Matrix4();
          let kept = 0;
          for (let i = 0; i < n; i += 4) {
            mesh.getMatrixAt(i, matrix);
            if (kept !== i) mesh.setMatrixAt(kept, matrix);
            kept++;
          }
          mesh.count = kept;
          mesh.instanceMatrix.needsUpdate = true;
          mesh.userData.cloudForestQuarterDensity = true;
          mesh.userData.cloudForestOriginalCount = n;
        }
        after += Math.max(0, Number(mesh.count) || 0);

        // The existing inverted-shell renderer draws layer 1. Keep transparent
        // / alpha-cutout leaf-card materials out of that pass, matching the
        // foliage generator's existing noOutline rule for flat cards.
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        const alphaCard = mats.some(m => m && (m.transparent || Number(m.alphaTest) > 0 || m.depthWrite === false));
        if (!alphaCard) {
          mesh.layers?.enable?.(OUTLINE_LAYER);
          mesh.userData.cloudForestShellOutline = true;
          outlinedBuckets++;
        }
      });
      group.userData.cloudForestDensityScale = DENSITY_KEEP;
      group.userData.cloudForestScenery = true; // game.js's Background Forest setting live-hides by this tag.
      group.userData.cloudForestShellOutlines = true;
    }
    return { groups, before, after, outlinedBuckets };
  }

  function clearForestWall(scene) {
    const collection = [...(scene?.children || scene?.items || [])];
    let removed = 0;
    for (const obj of collection) {
      if (!obj?.userData?.denseForestWall && !obj?.userData?.bakedForestWall) continue;
      removeSceneObject(scene, obj);
      removed++;
    }
    return removed;
  }

  // Wraps BorderTerrain.buildZoneBorderTerrain after border-terrain.js's own
  // Cloud Forest pass (north incline, dense Shadewood wall, entrance road) has
  // run, so polling waits for its __cloudForestDenseNorthPatch flag. Polled
  // rather than hooked through a window setter: later modules redefine the
  // BorderTerrain accessor and dropped the earlier setter-based wrapper.
  function installBorderPatch() {
    const BT = root.BorderTerrain;
    if (!BT?.buildZoneBorderTerrain || BT.__cloudForestBoundaryOptionsPatch || !BT.__cloudForestDenseNorthPatch) return false;
    const original = BT.buildZoneBorderTerrain;
    BT.buildZoneBorderTerrain = function (scene, zcols, zrows, mapId, zoneBaseElev = 0, zGrid = null) {
      const result = original.call(this, scene, zcols, zrows, mapId, zoneBaseElev, zGrid);
      if (mapId !== CLOUD_ID || !scene) return result;

      const enabled = treeWallEnabled() && api.bgForestEnabled !== false;
      let stats = { groups: 0, before: 0, after: 0, outlinedBuckets: 0 };
      if (enabled) stats = quarterAndOutlineForest(scene);
      else clearForestWall(scene);

      scene.userData = scene.userData || {};
      const meta = scene.userData.authoredCloudForestScenery || {};
      scene.userData.authoredCloudForestScenery = {
        ...meta,
        boundaryMode: treeWallEnabled() ? 'outlined-tree-wall' : 'original-cliffs',
        densityScale: enabled ? DENSITY_KEEP : 0,
        shellOutlines: enabled,
        treeWallInstanceBucketsBefore: stats.before,
        treeWallInstanceBucketsAfter: stats.after,
        northBoundaryCliffsRemoved: treeWallEnabled(),
      };
      if (enabled && stats.groups) {
        log(`[CloudForestScenery] North tree wall reduced to 25% density (${stats.before} → ${stats.after} component instances); shell outlines enabled on ${stats.outlinedBuckets} volumetric bucket(s).`, 'info', 'foliage');
      } else if (!treeWallEnabled()) {
        log('[CloudForestScenery] Tree wall disabled; original generated north cliff boundary retained with the entrance opening.', 'info', 'world');
      }
      return result;
    };
    BT.__cloudForestBoundaryOptionsPatch = true;
    return true;
  }

  function installSetting() {
    if (document.getElementById('settingCloudForestTreeWall')) return true;
    const box = document.getElementById('hobunjiPerfDebugSettings');
    if (!box) return false;
    const row = document.createElement('label');
    row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 0;cursor:pointer;font-size:12px;border-top:1px solid rgba(255,255,255,.09);margin-top:4px;padding-top:9px';
    row.title = 'On: sparse outlined Shadewood wall. Off: remove the wall and retain the original north cliff boundary; the inclined road opening remains.';
    const text = document.createElement('span');
    text.textContent = 'Cloud Forest Tree Wall';
    const input = document.createElement('input');
    input.type = 'checkbox'; input.id = 'settingCloudForestTreeWall'; input.checked = treeWallEnabled();
    row.append(text, input);
    const status = document.createElement('span');
    status.id = 'settingCloudForestTreeWallStatus';
    status.style.cssText = 'display:block;font-size:10px;opacity:.65;margin:-2px 0 5px';
    status.textContent = input.checked ? 'Boundary: 25% density outlined Shadewoods' : 'Boundary: original cliffs + road opening';
    input.addEventListener('change', () => {
      writeStorage(TREE_WALL_KEY, input.checked ? '1' : '0');
      const mode = input.checked ? 'outlined tree wall' : 'original cliff boundary';
      status.textContent = `Boundary: ${mode}; reloading…`;
      log(`[CloudForestScenery] Boundary mode changed to ${mode}; reloading for a clean zone rebuild.`, 'info', 'world');
      setTimeout(() => root.location.reload(), 120);
    });
    const details = box.querySelector('details');
    if (details) box.insertBefore(row, details), box.insertBefore(status, details);
    else box.append(row, status);
    return true;
  }

  const api = {
    CLOUD_ID,
    edgePathRuns, findEntryRun, repairGeneratedEntryWorkspace,
    removeCloudForestNorthCliffs, addCloudForestKarstPlateaus,
    patchGenerator, installBorderPatch,
    TREE_WALL_KEY, DENSITY_KEEP, treeWallEnabled,
    setTreeWallEnabled(enabled) { writeStorage(TREE_WALL_KEY, enabled ? '1' : '0'); },
    lastKarstReport: null, // Coordinates in the latest generated map for native minicliff wildlife nesting.
    // Settings tab's Cloud Forest Background Forest toggle (game.js) writes
    // this directly; read at the next zone build (see installBorderPatch).
    bgForestEnabled: true,
  };
  root.CloudForestRuntimeV2 = api;

  if (typeof document !== 'undefined') {
    patchGenerator();
    let attempts = 0;
    const timer = setInterval(() => {
      attempts++;
      patchGenerator();
      installBorderPatch();
      installSetting();
      if ((root.BorderTerrain?.__cloudForestBoundaryOptionsPatch && document.getElementById('settingCloudForestTreeWall')) || attempts > 400) clearInterval(timer);
    }, 25);
  }
})(typeof window !== 'undefined' ? window : globalThis);
