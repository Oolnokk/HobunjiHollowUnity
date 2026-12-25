// Interior "door" tiles — a map-JSON tile type (`doorTiles: [[col,row],...]`)
// that places the authored Wooden Door furniture on a floor tile. Map exits
// opt in with generateDoor:true and direction:north|south|east|west (inward).
// Exit doors open on approach and preserve the existing map-travel interaction.
//
//  * Orientation is automatic (orientation()): the door panel bridges the two
//    unpainted tiles beside it. A dead-end door (exactly one painted
//    neighbour) faces that neighbour; a door with no painted neighbour faces
//    north.
//  * NPCs never collide with it. The door opens while any NPC stands on, or
//    horizontally/vertically next to, its tile and closes once none do.
//  * While closed it blocks the player (via window.AreaFootprintBlockers-style
//    blocksBox(), consulted by game.js's canPlayerOccupy only); the player
//    opens it by hand with the door's interaction. A hand-opened door stays
//    open while the player is near it and closes shortly after they leave.
//  * The open/closed motion is the OFF/ON transition authored on
//    config/furniture-authored/woodenDoor.json, driven by FurniturePuzzleRuntime.
(() => {
  'use strict';

  const FURNITURE_KEY = 'woodenDoor';
  const JAIL_BAR_KEY = 'jailBars'; // Static partition uses the same carved wood as the gate.
  const JAIL_DOOR_KEY = 'jailDoor'; // Authored swinging gate, deliberately never auto-paired.
  const BARRED_FURNITURE_KEY = 'barredDoor'; // One piece: the wooden door, its frame, and the bars that slide back into that frame.
  const BAR_SLIDE_S = 1.6;
  const DOUBLE_FURNITURE_KEY = 'doubleWoodenDoor'; // Two-tile doors use the independently authored seven-part assembly.
  const ROTATION_DEG = Object.freeze({ south: 0, west: 90, north: 180, east: 270 }); // Same facing convention as entry-tunnel-door-furniture.js.
  const SIDES = Object.freeze({ north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] });
  const CLOSE_DELAY_S = 0.45; // Keeps a door from flapping when an NPC steps off and straight back on.
  const PLAYER_NEAR_TILES = 1.25; // Centre distance inside which an open door never closes on the player.

  const maps = new Map(); // mapId -> { mapId, puzzleMapId, doors: [door] }
  let deps = null;
  const EMPTY_LIGHT_BLOCKERS = Object.freeze([]); // Shared result when no doors apply, so a lookup never allocates.

  function init(injected) { deps = injected || null; }

  function keyOf(c, r) { return `${c},${r}`; }

  // floorSet: Set of "c,r" painted tiles. Returns { facing, rotationDeg, paintedSides }.
  function orientation(floorSet, c, r) {
    const painted = Object.keys(SIDES).filter(side => floorSet.has(keyOf(c + SIDES[side][0], r + SIDES[side][1])));
    let facing = 'north';
    if (painted.length === 1) facing = painted[0];
    else if (painted.length > 1) {
      const open = side => !painted.includes(side);
      let pair = null; // Facing candidates perpendicular to the axis whose two ends are both unpainted.
      if (open('west') && open('east')) pair = ['north', 'south'];
      else if (open('north') && open('south')) pair = ['west', 'east'];
      facing = (pair && pair.find(side => painted.includes(side))) || painted[0];
    }
    return { facing, rotationDeg: ROTATION_DEG[facing], paintedSides: painted };
  }

  function doorTilesOf(mapData) {
    const out = [];
    const seen = new Set();
    for (const tile of (Array.isArray(mapData?.doorTiles) ? mapData.doorTiles : [])) {
      const c = Math.round(Number(tile?.[0])), r = Math.round(Number(tile?.[1]));
      if (!Number.isFinite(c) || !Number.isFinite(r) || seen.has(keyOf(c, r))) continue;
      seen.add(keyOf(c, r));
      out.push([c, r]);
    }
    return out;
  }

  // Explicit facing allows barred partitions through fully painted floor.
  function jailRecordsOf(mapData, field, floorSet = new Set((mapData?.floor || []).map(([c,r]) => keyOf(c,r)))) {
    const authored = mapData?.[field]; // Ordinary rooms need no jail-specific allocations.
    if (!Array.isArray(authored) || !authored.length) return [];
    const records = new Map(); // Deduplicate authored coordinates.
    const reserved = new Set(doorTilesOf(mapData).map(tile=>keyOf(tile[0],tile[1])));
    for (const exit of mapData.exits || []) for (const tile of exit.tiles || []) if (Array.isArray(tile)) reserved.add(keyOf(tile[0],tile[1]));
    if (field === 'jailDoorTiles') {
      // A permanently solid tile cannot host a swinging gate.
      // Effective maps also include generated colliders. Only original manual walls veto a gate.
      if (Array.isArray(mapData._interiorManualColliderKeys)) {
        for (const key of mapData._interiorManualColliderKeys) reserved.add(key);
      } else {
        for (const tile of mapData.colliders || []) if (Array.isArray(tile)) reserved.add(keyOf(Math.round(Number(tile[0])),Math.round(Number(tile[1]))));
      }
    } else if (field === 'jailBarTiles') {
      for (const gate of jailRecordsOf(mapData,'jailDoorTiles',floorSet)) reserved.add(keyOf(gate.col,gate.row)); // Valid gate wins over an overlapping panel.
    }
    for (const tile of authored) {
      const [col, row, direction] = Array.isArray(tile) ? tile : [];
      if (!Number.isInteger(col) || !Number.isInteger(row) || !Object.hasOwn(SIDES, direction) || !floorSet.has(keyOf(col,row)) || reserved.has(keyOf(col,row))) continue;
      records.set(keyOf(col,row), { col, row, direction, jail: true });
    }
    return [...records.values()];
  }

  // An exit's authored doorwayTiles sit OUTSIDE the painted floor. The exit's
  // ordinary tiles remain the actual walkable transition triggers. A matched
  // exterior tile moves only the visible frame onto the wall boundary.
  const OFFSET_INWARD = Object.freeze({ north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] });
  // Floorless exit coordinates remain authored exactly where placed. The adjoining
  // painted floor is only used to orient the wooden door on the wall boundary.
  function insideFloorForExit(floorSet, col, row, direction) {
    const requested = SIDES[direction];
    const candidates = Object.entries(SIDES)
      .filter(([, [dx, dr]]) => floorSet.has(keyOf(col + dx, row + dr)))
      .map(([side, [dx, dr]]) => ({ col: col + dx, row: row + dr, direction: side }));
    if (requested) return candidates.find(cell => cell.col === col + requested[0] && cell.row === row + requested[1]) || null;
    return candidates.length === 1 ? candidates[0] : null; // At an ambiguous corner, an authored inward direction is required.
  }
  function outsideTileForExit(exit, col, row) {
    const authored = Array.isArray(exit?.doorwayTiles) ? exit.doorwayTiles : [];
    const found = authored.filter(tile => {
      const dc = Number(col) - Number(tile?.[0]), dr = Number(row) - Number(tile?.[1]);
      if (Math.abs(dc) + Math.abs(dr) !== 1) return false;
      const inward = OFFSET_INWARD[exit?.direction];
      return !inward || (dc === inward[0] && dr === inward[1]);
    });
    return found.length === 1 ? [Number(found[0][0]), Number(found[0][1])] : null; // Ambiguous exterior markers never shift a physical frame.
  }

  function doorPosition(record) {
    const inside = Array.isArray(record?.tiles) && record.tiles.length ? record.tiles : [record]; // Also supports single-door candidates.
    const pairs = inside.filter(tile => Array.isArray(tile.outsideTile)).map(tile => tile.outsideTile);
    if (pairs.length !== inside.length) {
      const floorless = inside.filter(tile => tile.insideTile);
      if (floorless.length === inside.length) {
        const cx = inside.reduce((sum, tile) => sum + tile.col + 0.5, 0) / inside.length;
        const cz = inside.reduce((sum, tile) => sum + tile.row + 0.5, 0) / inside.length;
        const ix = floorless.reduce((sum, tile) => sum + tile.insideTile.col + 0.5, 0) / inside.length;
        const iz = floorless.reduce((sum, tile) => sum + tile.insideTile.row + 0.5, 0) / inside.length;
        return { x: (cx + ix) / 2, z: (cz + iz) / 2 }; // Floorless exit marker stays outside, while its frame follows the actual boundary.
      }
      return { x: Number(record.col) + 0.5, z: Number(record.row) + 0.5 }; // Legacy ordinary door or in-floor exit.
    }
    const cx = inside.reduce((sum, tile) => sum + Number(tile.col) + 0.5, 0) / inside.length;
    const cz = inside.reduce((sum, tile) => sum + Number(tile.row) + 0.5, 0) / inside.length;
    const ex = pairs.reduce((sum, tile) => sum + tile[0] + 0.5, 0) / pairs.length;
    const ez = pairs.reduce((sum, tile) => sum + tile[1] + 0.5, 0) / pairs.length;
    return { x: (cx + ex) * 0.5, z: (cz + ez) * 0.5 }; // Physical door sits exactly on the floor boundary, not at either tile center.
  }

  // Exit directions point inward on this map, shared by door alignment and arrivals.
  function doorRecordsOf(mapData, floorSet = new Set((mapData?.floor || []).map(([c, r]) => keyOf(c, r)))) {
    const records = new Map(); // Coordinate-keyed records prevent a painted door duplicating an exit door.
    for (const [col, row] of doorTilesOf(mapData)) records.set(keyOf(col, row), { col, row });
    for (const exit of mapData?.exits || []) {
      if (exit.generateDoor !== true) continue;
      for (const tile of exit.tiles || []) {
        const col = Number(tile?.[0]), row = Number(tile?.[1]); // Validated tile coordinates used by both previews and scene construction.
        if (!Number.isInteger(col) || !Number.isInteger(row)) continue;
        const floorless = !floorSet.has(keyOf(col, row));
        const insideTile = floorless ? insideFloorForExit(floorSet, col, row, exit.direction) : null;
        records.set(keyOf(col, row), { col, row, exitId: exit.id || 'exit', direction: exit.direction,
          insideTile, outsideTile: floorless ? null : outsideTileForExit(exit, col, row) });
      }
    }
    for (const record of jailRecordsOf(mapData, 'jailDoorTiles', floorSet)) {
      const key = keyOf(record.col, record.row); // Exit and ordinary door records win on conflicting coordinates.
      if (!records.has(key)) records.set(key, record);
    }
    return [...records.values()];
  }

  function roomFloorOf(mapData, floorSet) {
    const roomFloor = new Set(floorSet); // Doorway siblings must not be mistaken for the room's inward floor.
    for (const record of doorRecordsOf(mapData, floorSet)) if (!record.jail) roomFloor.delete(keyOf(record.col, record.row)); // Jail gates have explicit facing; do not distort adjacent ordinary door inference.
    return roomFloor;
  }

  function exitSettings(mapData, transition, floorSet) {
    const authored = (mapData?.exits || []).find(exit => exit.id === transition.exitId)
      || (mapData?.exits || []).find(exit => (exit.tiles || []).some(([c, r]) => c === transition.col && r === transition.row)); // Old workspace transitions can lack both new fields and an exitId.
    const direction = typeof transition.direction === 'string' ? transition.direction : (authored?.direction || ''); // An explicit empty string selects automatic orientation rather than inheriting an old direction.
    const floor = floorSet || new Set((mapData?.floor || []).map(([c, r]) => keyOf(c, r))); // Scene builds pass their cached floor set; tests and standalone callers can derive it.
    return {
      direction: Object.hasOwn(SIDES, direction) ? direction : orientation(roomFloorOf(mapData, floor), transition.col, transition.row).facing,
      generateDoor: typeof transition.generateDoor === 'boolean' ? transition.generateDoor : authored?.generateDoor === true,
    };
  }

  function recordOrientation(floorSet, record) {
    return Object.hasOwn(SIDES, record.direction)
      ? { facing: record.direction, rotationDeg: ROTATION_DEG[record.direction] }
      : orientation(floorSet, record.col, record.row);
  }

  // Only a complete two-tile opening becomes a double door; longer runs stay separate.
  function doorGroupsOf(mapData, floorSet) {
    const roomFloor = roomFloorOf(mapData, floorSet); // Infer both leaves from actual room space instead of each other.
    const records = doorRecordsOf(mapData, floorSet)
      .filter(record => floorSet.has(keyOf(record.col, record.row)) || !!record.insideTile)
      .map(record => ({ ...record, direction: recordOrientation(roomFloor, record).facing })); // Resolve singles too, so runtime and previews share the corrected orientation.
    const pending = new Map(records.map(record => [keyOf(record.col, record.row), record])); // Unclaimed tiles in each transverse run.
    const groups = []; // One placement per single or paired doorway.
    for (const record of records) {
      if (!pending.has(keyOf(record.col, record.row))) continue;
      if (record.jail) { pending.delete(keyOf(record.col, record.row)); groups.push({ ...record, tiles: [record] }); continue; }
      const facing = recordOrientation(floorSet, record); // Adjacent leaves must share orientation and travel destination.
      const dc = SIDES[facing.facing][1], dr = -SIDES[facing.facing][0]; // Local width axis, perpendicular to travel.
      const run = [record]; // Entire contiguous run, so three tiles cannot accidentally yield a pair.
      pending.delete(keyOf(record.col, record.row));
      for (const sign of [-1, 1]) {
        for (let step = 1; ; step++) {
          const next = pending.get(keyOf(record.col + dc * step * sign, record.row + dr * step * sign)); // Candidate on either side of the seed tile.
          if (!next || next.jail || next.exitId !== record.exitId || recordOrientation(floorSet, next).facing !== facing.facing) break;
          pending.delete(keyOf(next.col, next.row));
          run.push(next);
        }
      }
      if (run.length === 2) groups.push({ ...record, col: (run[0].col + run[1].col) / 2, row: (run[0].row + run[1].row) / 2, direction: facing.facing, tiles: run });
      else for (const tile of run) groups.push({ ...tile, tiles: [tile] });
    }
    return groups;
  }

  // Derive a paired mechanism without changing the shared Wooden Door definition.
  function doubleDoorData(data) {
    if (!Array.isArray(data?.parts)) return data; // Incomplete or unavailable authored data keeps the existing fallback.
    const result = JSON.parse(JSON.stringify(data)); // Each pair owns its parts and their animation endpoints.
    const slab = result.parts.find(part => part.name === 'Wooden Door Slab'); // Existing panel dimensions determine the half-opening width.
    const rightPost = result.parts.find(part => part.name === 'Right Door Post'); // Outer post bounds locate the two leaf hinges.
    if (!slab || !rightPost || !result.puzzle?.motion?.parts) return result;
    const width = rightPost.transform.x + 0.5 - rightPost.transform.sx / 2; // One leaf extends from the centre seam to the outer frame.
    const scale = width / slab.transform.sx; // Widen leaves into the space previously occupied by the centre posts.
    const offset = width / 2 - slab.transform.x * scale; // Closed right leaf starts at the centre seam.
    const motion = {}; // Rebuilt part transitions consumed by FurniturePuzzleRuntime.
    const parts = []; // Two moving leaves/latches, two outer posts, one continuous header.
    for (const part of result.parts) {
      const poses = result.puzzle.motion.parts[part.id]; // Authored OFF/ON motion stays the authority for swinging.
      if (part.name === 'Wooden Door Slab' || part.name === 'Wooden Door Latch') {
        for (const sign of [-1, 1]) {
          const copy = JSON.parse(JSON.stringify(part)); // Independent mirrored leaf; no negative mesh scale or inverted normals.
          copy.id = `${part.id}_${sign < 0 ? 'left' : 'right'}`;
          copy.name = `${sign < 0 ? 'Left' : 'Right'} ${part.name}`;
          const transform = pose => ({ ...pose, x: sign * (pose.x * scale + offset), z: slab.transform.z + (pose.z - slab.transform.z) * scale, ry: sign * pose.ry, rz: sign * pose.rz, sx: pose.sx * scale }); // Reflection across local X mirrors the hinge motion.
          copy.transform = transform(part.transform);
          motion[copy.id] = { off: transform(poses.off), on: transform(poses.on) };
          parts.push(copy);
        }
      } else {
        if (part.name === 'Right Door Post') part.transform.x += 0.5;
        if (part.name === 'Left Door Post') part.transform.x -= 0.5;
        if (part.name === 'Doorway Header') part.transform.sy += 1;
        motion[part.id] = { off: { ...part.transform }, on: { ...part.transform } };
        parts.push(part);
      }
    }
    result.parts = parts;
    result.footprint.w = 2;
    result.puzzle.motion.parts = motion;
    return result;
  }

  async function loadDoorData(key = FURNITURE_KEY) {
    const runtime = window.AuthoredFurniture;
    if (!runtime) return null;
    return runtime.peek?.(key) || (runtime.load ? await runtime.load(key).catch(() => null) : null);
  }

  async function loadPairDoorData(single) {
    const runtime = window.AuthoredFurniture; // The double-door asset, not a runtime distortion of the single door, owns its geometry.
    const cached = runtime?.peek?.(DOUBLE_FURNITURE_KEY);
    if (cached?.key === DOUBLE_FURNITURE_KEY && cached?.parts?.length) return cached;
    const loaded = typeof runtime?.load === 'function' ? await runtime.load(DOUBLE_FURNITURE_KEY).catch(() => null) : null;
    return loaded?.key === DOUBLE_FURNITURE_KEY && loaded?.parts?.length ? loaded : doubleDoorData(single); // Offline fallback for older builds.
  }

  function setOpen(entry, open) {
    if (entry.active === open) return;
    entry.active = open;
    window.FurniturePuzzleRuntime?.setMechanism?.(entry.puzzleMapId, entry.id, open);
  }

  // Only explicitly addressed doors are held by cinematic playback.
  function acquireCutsceneDoor(group) {
    for (const state of maps.values()) {
      const entry = state.doors.find(door => door.group === group);
      if (!entry || entry.cutsceneOwner || custodyLocked(entry)) continue;
      const original = { active: entry.active, handOpened: entry.handOpened, idleFor: entry.idleFor }; // Restored on playback cleanup.
      const owner = {}; // Prevents stale sessions from modifying replacement doors.
      entry.cutsceneOwner = owner;
      const valid = () => maps.get(state.mapId) === state && entry.cutsceneOwner === owner;
      return {
        set(open, duration) {
          if (!valid() || typeof open !== 'boolean') return false;
          if (!window.FurniturePuzzleRuntime?.setMechanism?.(entry.puzzleMapId, entry.id, open, duration)) return false;
          entry.active = open;
          return true;
        },
        release() {
          if (!valid()) return;
          delete entry.cutsceneOwner;
          Object.assign(entry, original);
          window.FurniturePuzzleRuntime?.setMechanism?.(entry.puzzleMapId, entry.id, original.active, 0);
        },
      };
    }
    return null;
  }

  function custodyLocked(entry) { return (entry.jail && window.JailSystem?.locked?.(entry.mapId, entry.col, entry.row) === true) || !!fortLock(entry); }
  const BARS_MOVING = Object.freeze({ label: 'The bars are sliding back', message: 'Wait for the bars to slide clear.' });
  function fortLock(entry) { // Ruined fort vaults and barred doors.
    return window.RuinedForts?.doorLock?.(entry.mapId, entry.col, entry.row) || (entry.lockBars?.some(bar => bar.t < 1) ? BARS_MOVING : null);
  }

  // A barred door carries `lockBars` in its definition: which part slides, how
  // far along the frame, and the fittings that belong to it. mapData.barredDoors
  // lists { tile: [col, row], bars: n }; a door with fewer bars leaves the rest off.
  function barsAt(mapData, record) {
    if (record.jail || record.tiles.length !== 1) return 0;
    return mapData?.barredDoors?.find(({ tile }) => tile[0] === record.col && tile[1] === record.row)?.bars || 0;
  }
  function barredDefinition(data, count) {
    const unused = new Set((data.lockBars || []).slice(count).flatMap(bar => bar.partIds));
    return { ...data, lockBars: data.lockBars.slice(0, count), parts: data.parts.filter(part => !unused.has(part.id)) };
  }
  const barDrawn = (entry, i) => window.RuinedForts?.barDrawn?.(entry.mapId, i) !== false;
  function placeBar(bar) { bar.mesh.position.x = bar.from + bar.slide * bar.t * bar.t * (3 - 2 * bar.t); }
  function mountBars(entry, definition) {
    entry.lockBars = definition.lockBars.map((bar, i) => {
      const mesh = entry.group.userData.meshById.get(bar.partId);
      return { mesh, from: mesh.position.x, slide: bar.slideX, t: barDrawn(entry, i) ? 1 : 0 };
    });
    entry.lockBars.forEach(placeBar);
  }
  // One bar at a time: the one on the move finishes before the next pulled one starts.
  function slideBars(entry, dt) {
    const bar = entry.lockBars.find(b => b.t > 0 && b.t < 1)
      || entry.lockBars.find((b, i) => b.t < 1 && barDrawn(entry, i)); // Also catches levers pulled out on the roof.
    if (!bar) return;
    bar.t = Math.min(1, bar.t + dt / BAR_SLIDE_S);
    placeBar(bar);
  }

  function interactableFor(entry) {
    return {
      navigationDoor: true, // Allows the travel provider to identify doors without querying unrelated furniture.
      getButtons() {
        if (custodyLocked(entry)) return [{ icon: '🔒', label: fortLock(entry)?.label || 'Locked — serving sentence', action: 'obj_door_toggle', style: 'primary', allowed: false }];
        if (entry.cutsceneOwner) return [];
        if (!entry.active) return [{ icon: '🚪', label: 'Open Door', action: 'obj_door_toggle', style: 'primary', allowed: true }];
        if (entry.handOpened) return [{ icon: '🚪', label: 'Close Door', action: 'obj_door_toggle', style: 'primary', allowed: true }];
        return [];
      },
      onAction(action) {
        if (custodyLocked(entry)) return { ok: false, message: fortLock(entry)?.message || 'The cell is locked until your sentence ends.' };
        if (entry.cutsceneOwner) return { ok: false, message: 'The door is controlled by a cutscene.' };
        if (action !== 'obj_door_toggle') return { ok: false, message: 'Unknown action.' };
        if (entry.active) {
          if (!entry.handOpened) return { ok: false, message: 'Someone is holding the door open.' };
          entry.handOpened = false;
          entry.idleFor = CLOSE_DELAY_S;
          setOpen(entry, false);
          return { ok: true, message: 'Closed the door.' };
        }
        entry.handOpened = true;
        entry.idleFor = 0;
        setOpen(entry, true);
        return { ok: true, message: 'Opened the door.' };
      },
    };
  }

  // Builds every door of a loaded interior. registerInteractable(col,row,obj)
  // lets game.js file the door's interaction; decorate(group) applies its
  // outline/edge marks.
  async function build({ THREE, scene, mapId, mapData, floorSet, surfaceYAt, registerInteractable, decorate }) {
    discard(mapId);
    const tiles = doorGroupsOf(mapData, floorSet); // Includes map-switch doors without changing their travel action.
    const bars = jailRecordsOf(mapData, 'jailBarTiles', floorSet); // Same validated markers the editor previews.
    const state = { mapId, scene, floor: floorSet || new Set((mapData?.floor || []).map(([c, r]) => keyOf(c, r))), puzzleMapId: `interiorDoors:${mapId}`, doors: [], bars: [], lightDoors: [], missingJailAssets: [] };
    maps.set(mapId, state);
    // Known before any door asset loads; map-switch doors are not between rooms.
    state.doorways = new Set(tiles.filter(r => !r.exitId).flatMap(r => r.tiles).map(t => keyOf(t.col, t.row)));
    if (!tiles.length && !bars.length) return state;
    const [data, jailDoorData, jailBarData, barredData] = await Promise.all([
      tiles.some(record => !record.jail) ? loadDoorData() : null,
      tiles.some(record => record.jail) ? loadDoorData(JAIL_DOOR_KEY) : null,
      bars.length ? loadDoorData(JAIL_BAR_KEY) : null,
      tiles.some(record => barsAt(mapData, record) > 0) ? loadDoorData(BARRED_FURNITURE_KEY) : null,
    ]); // Ordinary interiors never request jail assets.
    // A farmhouse rebuild can supersede this scene while the authored door
    // loads. Never let an old async completion register stale door mechanisms.
    if (maps.get(mapId) !== state || !window.AuthoredFurniture?.buildGroup) return state;
    const pairedData = tiles.some(record => record.tiles.length === 2) ? await loadPairDoorData(data) : null; // Load the actual authored pair only when needed.
    if (maps.get(mapId) !== state) return state; // A second asynchronous asset load must respect scene disposal.
    for (const [needed, definition, key] of [[bars.length,jailBarData,JAIL_BAR_KEY],[tiles.some(record=>record.jail),jailDoorData,JAIL_DOOR_KEY]]) {
      if (!needed || definition?.parts?.length) continue;
      state.missingJailAssets.push(key); // Visible in mobile door diagnostics instead of a silent failed asset load.
      window.__farmLog?.('[interior jail] Missing '+key+' in '+mapId,'warn');
    }
    // Static partitions never enter the door tick or animation registry.
    if (jailBarData?.parts?.length) for (const record of bars) {
      const group = window.AuthoredFurniture.buildGroup(jailBarData, 0x8b6540);
      if (!group) continue;
      group.name = `interior_jail_bars_${record.col}_${record.row}`;
      group.position.set(record.col + 0.5, Number(surfaceYAt?.(record.col,record.row)) || 0, record.row + 0.5);
      group.rotation.y = -ROTATION_DEG[record.direction] * Math.PI / 180;
      group.userData = Object.assign(group.userData || {}, { interiorJailBars: record });
      scene.add(group); decorate?.(group); state.bars.push(record);
      // Reuse the normal furniture broad/narrow phase. Static panels are not door mechanisms.
      window.FurnitureTableSystem?.registerPlayerPlacement?.(mapId, {
        id: jailBarPlacementId(record.col, record.row), key: JAIL_BAR_KEY,
        col: record.col, row: record.row, clearGrass: false,
      }, group, { fw: 1, fd: 1 });
    }
    const records = [];
    const objectById = new Map();
    for (const record of tiles) {
      const { col: c, row: r } = record; // Coordinates used to place and register this door.
      const barCount = barredData?.lockBars ? barsAt(mapData, record) : 0;
      const definition = barCount ? barredDefinition(barredData, barCount) : record.jail ? jailDoorData : record.tiles.length === 2 ? pairedData : data; // Never substitute a solid slab for a jail gate.
      if (!definition || (record.jail && !definition.parts?.length)) continue;
      const group = window.AuthoredFurniture.buildGroup(definition, 0x8b6540);
      if (!group) continue;
      const facing = recordOrientation(floorSet, record); // Explicit inward direction wins over inferred floor adjacency.
      const id = `door_${c}_${r}`;
      group.name = `interior_door_${c}_${r}`;
      const placement = doorPosition(record); // Outside-of-floor authoring moves the door to the real wall edge without changing its walkable trigger.
      group.position.set(placement.x, Number(surfaceYAt?.(record.tiles[0].col, record.tiles[0].row)) || 0, placement.z);
      group.rotation.y = -facing.rotationDeg * Math.PI / 180;
      group.userData = Object.assign(group.userData || {}, { cutsceneDoorId: id, interiorDoorTile: { col: c, row: r }, interiorDoorFacing: facing.facing, interiorDoorWidth: record.tiles.length });
      scene.add(group);
      decorate?.(group);
      const entry = { id, puzzleMapId: state.puzzleMapId, col: c, row: r, tiles: record.tiles, group, facing: facing.facing, active: false, handOpened: false, idleFor: 0, exitId: record.exitId || null }; // setOpen() addresses the mechanism through the entry's own puzzle map id.
      const coverBox = typeof THREE?.Box3 === 'function' ? new THREE.Box3().setFromObject(group) : null; // Measure the authored door volume once for height-aware projectile sight.
      if (Number.isFinite(coverBox?.min?.y) && Number.isFinite(coverBox?.max?.y)) {
        entry.projectileBottomY = coverBox.min.y; // Closed leaf/frame bottom, consulted by worldY-aware LOS queries.
        entry.projectileTopY = coverBox.max.y; // Shots above this height clear the actual furniture.
      }
      entry.jail = !!record.jail;
      entry.mapId = mapId; // Used by the shared jail sentence to identify the occupied gate.
      if (barCount) mountBars(entry, definition);
      state.doors.push(entry);
      if (!entry.jail) state.lightDoors.push(entry); // Bar gaps must not act like opaque wooden panels.
      records.push({ id, itemKey: record.jail ? 'jailDoorFurniture' : record.tiles.length === 2 ? 'doubleWoodenDoorFurniture' : barCount ? 'barredDoorFurniture' : 'woodenDoorFurniture' });
      objectById.set(id, group);
      if (!entry.exitId) for (const tile of entry.tiles) registerInteractable?.(tile.col, tile.row, interactableFor(entry)); // Map-switch doors keep the existing Enter/Leave action.
    }
    if (records.length) window.FurniturePuzzleRuntime?.registerMap?.(state.puzzleMapId, records, objectById, []); // A bar-only room does not start the mechanism scheduler.
    return state;
  }

  function jailBarPlacementId(col, row) { return `interior_jail_bars_${col}_${row}`; } // Shared id with the interior grid's player-only tile bypass.

  function discard(mapId) {
    const state = maps.get(mapId); // A rebuilt scene must not retain old gate animation graphs.
    if (state?.doors.length) window.FurniturePuzzleRuntime?.clearMap?.(state.puzzleMapId);
    for (const record of state?.bars || []) window.FurnitureTableSystem?.unregisterPlayerPlacement?.(mapId, jailBarPlacementId(record.col, record.row));
    maps.delete(mapId);
  }

  function isBlocked(entry) {
    return custodyLocked(entry) || entry.group.userData.blocksMovement !== false; // Closed (or never registered) doors block; the runtime clears this once the leaf has swung open.
  }

  // tileActors: [[x,z], ...] NPC positions in tile units; player: [x,z] | null.
  function tick(mapId, dt, tileActors, player) {
    const state = maps.get(mapId);
    if (!state) return;
    for (const entry of state.doors) {
      if (entry.lockBars) slideBars(entry, dt);
      if (custodyLocked(entry)) {
        if (entry.active) { entry.handOpened = false; entry.idleFor = 0; setOpen(entry, false); }
        continue;
      }
      if (entry.cutsceneOwner) continue; // Authored state takes priority over proximity.
      let npcNear = false;
      if (!entry.jail) for (const actor of tileActors) { // A guard walking past a cell must not open its gate.
        if (entry.tiles.some(tile => Math.abs(Math.floor(actor[0]) - tile.col) + Math.abs(Math.floor(actor[1]) - tile.row) <= 1)) { npcNear = true; break; }
      }
      const playerNear = !!player && entry.tiles.some(tile => Math.hypot(player[0] - (tile.col + 0.5), player[1] - (tile.row + 0.5)) < PLAYER_NEAR_TILES);
      if (npcNear || (entry.exitId && playerNear)) { entry.idleFor = 0; setOpen(entry, true); continue; }
      if (!entry.active) { entry.handOpened = false; continue; }
      if (playerNear) { entry.idleFor = 0; continue; } // Never close on the player.
      entry.idleFor += dt;
      if (entry.idleFor >= CLOSE_DELAY_S) { entry.handOpened = false; setOpen(entry, false); }
    }
  }

  function update(dt) {
    if (!deps || !maps.size) return;
    const area = deps.getCurrentArea?.();
    if (!maps.has(area)) return;
    tick(area, dt, deps.getNpcTiles?.(area) || [], deps.getPlayerTile?.() || null);
  }

  // x/z/half in tile units, same convention as AreaFootprintBlockers. opaqueOnly
  // asks about doors that hide what is behind them, which jail bars do not.
  function blocksBox(area, x, z, half = 0, worldY = null, opaqueOnly = false) {
    const state = maps.get(area);
    if (!state) return false;
    for (const entry of state.doors) {
      if (entry.exitId || (opaqueOnly && entry.jail) || !isBlocked(entry)) continue; // A map-switch doorway must remain reachable even while its mesh is closed.
      // Footstep callers omit worldY and retain full blocking; actual arrows can pass above/below a finite door.
      if (Number.isFinite(worldY) && Number.isFinite(entry.projectileBottomY) && Number.isFinite(entry.projectileTopY)
        && (worldY + half < entry.projectileBottomY || worldY - half > entry.projectileTopY)) continue;
      if (entry.tiles.some(tile => x + half > tile.col && x - half < tile.col + 1 && z + half > tile.row && z - half < tile.row + 1)) return true;
    }
    return false;
  }

  // Connected areas of an interior's floor, with or without its doorway tiles.
  function areasOf(floor, without) {
    const labels = new Map();
    let next = 0;
    for (const start of floor) {
      if (labels.has(start) || without.has(start)) continue;
      const stack = [start];
      labels.set(start, ++next);
      while (stack.length) {
        const [c, r] = stack.pop().split(',').map(Number);
        for (const key of [keyOf(c + 1, r), keyOf(c - 1, r), keyOf(c, r + 1), keyOf(c, r - 1)]) {
          if (floor.has(key) && !without.has(key) && !labels.has(key)) { labels.set(key, next); stack.push(key); }
        }
      }
    }
    return labels;
  }

  // Must a walker pass through a doorway, open or shut, to get from a to b
  // (tiles)? Companions only do that to reach their owner.
  function doorwayBetween(area, ax, az, bx, bz) {
    const state = maps.get(area);
    if (!state?.doorways?.size) return false;
    state.rooms ||= areasOf(state.floor, state.doorways);
    const at = (x, z) => { // Someone standing in a doorway counts as in both its rooms.
      const c = Math.floor(x), r = Math.floor(z), own = state.rooms.get(keyOf(c, r));
      if (own) return [own];
      return [[c + 1, r], [c - 1, r], [c, r + 1], [c, r - 1]].map(([x2, z2]) => state.rooms.get(keyOf(x2, z2))).filter(Boolean);
    };
    const from = at(ax, az), to = at(bx, bz);
    return from.length > 0 && to.length > 0 && !from.some(id => to.includes(id));
  }

  function debug() {
    return [...maps.values()].map(state => ({
      mapId: state.mapId,
      jailBars: state.bars.map(record => [record.col, record.row, record.direction]),
      missingJailAssets: [...state.missingJailAssets],
      doors: state.doors.map(entry => ({ col: entry.col, row: entry.row, width: entry.tiles.length, tiles: entry.tiles.map(tile => [tile.col, tile.row]), facing: entry.facing, jail: entry.jail, locked: custodyLocked(entry), exitId: entry.exitId, open: entry.active, cutsceneControlled: !!entry.cutsceneOwner, handOpened: entry.handOpened, blocked: !entry.exitId && isBlocked(entry), progress: Number(entry.group.userData.puzzleProgress) || 0 })),
    }));
  }

  // Returns one record per door of the map for the active scene. The records (and the array) are
  // reused and refreshed in place on every call so the per-frame lighting pass allocates nothing:
  // callers must read them immediately and not keep them across calls.
  function getLightBlockers(mapId, activeScene = null) {
    const requested = mapId == null ? null : maps.get(String(mapId));
    const state = requested && (!activeScene || requested.scene === activeScene)
      ? requested
      : (activeScene ? [...maps.values()].find(candidate => candidate.scene === activeScene) : null);
    if (!state) return EMPTY_LIGHT_BLOCKERS;
    const doors = state.lightDoors;
    const records = state.lightBlockers || (state.lightBlockers = []);
    records.length = doors.length;
    for (let i = 0; i < doors.length; i++) {
      const entry = doors[i];
      const record = records[i] || (records[i] = { x: 0, z: 0, normalX: 0, normalZ: 0, halfWidth: 0.5, openProgress: 0 });
      const group = entry.group;
      group.updateWorldMatrix?.(true, false); // Same refresh getWorldPosition() performs, without its Vector3.
      const elements = group.matrixWorld?.elements;
      record.x = elements ? elements[12] : (group.position?.x || 0);
      record.z = elements ? elements[14] : (group.position?.z || 0);
      const angle = -(ROTATION_DEG[entry.facing] ?? ROTATION_DEG.north) * Math.PI / 180;
      record.normalX = Math.sin(angle);
      record.normalZ = Math.cos(angle);
      record.halfWidth = Math.max(0.5, entry.tiles.length * 0.5);
      const progress = Number(group.userData?.puzzleProgress);
      record.openProgress = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : (entry.active ? 1 : 0);
    }
    return records;
  }

  window.InteriorDoorTiles = Object.freeze({ init, orientation, doorTilesOf, jailRecordsOf, jailBarPlacementId, doorRecordsOf, doorGroupsOf, doorPosition, insideFloorForExit, outsideTileForExit, getLightBlockers, doubleDoorData, exitSettings, recordOrientation, build, acquireCutsceneDoor, discard, tick, update, blocksBox, doorwayBetween, debug });
})();
