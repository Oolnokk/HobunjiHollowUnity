// Map-scoped furniture relationships and direct interactions. Holiday content
// supplies service providers; chairs, tables and surface attachments stay reusable.
(() => {
  'use strict';
  const EMPTY = new Map(); // Shared empty lookup; missing maps allocate nothing in world interaction probes.
  const areas = new Map(); // Area -> placed furniture, indexed once at placement/rebuild time.
  const services = new Map(); // Provider id -> content-owned meal/shop/display actions.
  const collisionAreas = new Map(); // Per-area reusable spatial buckets for the many NPC pathfinding probes in a frame.
  const playerOnlyAreas = new Map(); // Static geometry whose NPC/projectile occupancy already belongs to the tile grid.
  const playerIndexes = new Map(); // Persistent player broad phase; invalidated only by placement/geometry changes.
  const collisionStats = { queries:0, builds:0, candidates:0, classifications:0, playerQueries:0, playerCandidates:0, playerNear:0, playerPreparations:0, playerPartTests:0, playerSupportQueries:0, playerIndexBuilds:0, playerIndexEntries:0 }; // Mobile Pixel Probe counters; read only when diagnostics are requested.
  const COLLISION_CELL = 4; // Tile width of broad-phase buckets; exact oriented tests still decide collisions.
  let deps = null; // Existing game seating and actor adapters, injected by game.js.
  const point = { x: 0, y: 0, z: 0 }; // Non-Three fallback used by data-only editor/tests.
  function areaId(area) { return area === 'map_hobunji_town' || area === 'hobunji_main_town' ? 'town' : area; }
  function init(value) { deps = value; collisionAreas.clear(); playerIndexes.clear(); surfaceProbe.valid=false; }
  function clearArea(area) {
    const scope=areaId(area); // Used by all per-area registries during a complete scene teardown.
    const placementEntries=areas.get(scope); // Invalidated below so late furniture loads cannot resurrect ropes from the old scene.
    surfaceProbe.valid=false;
    for(const entry of placementEntries?.values()||[]) {
      window.HobunjiWalkableElevation?.unregister?.(`placed-furniture:${scope}:${entry.id}`);
      window.FurniturePuzzleRuntime?.unregisterNode?.(scope, entry.id);
      window.RopeFurniture?.unregister?.(scope,entry.id); // Unregister burden hooks and rope art when their furniture disappears.
    }
    placementEntries?.clear(); // Reject unresolved AuthoredFurniture.load callbacks that captured this Map.
    playerOnlyAreas.delete(scope); // Collision-only placements own no seats, ropes, puzzles or NPC index records.
    areas.delete(scope); collisionAreas.delete(scope); playerIndexes.delete(scope); focusStamp=null;
  }
  function registerPlacement(area, record, root, def = {}) {
    area = areaId(area);
    let entries = areas.get(area); // One registry per map, so identical table ids never cross interiors.
    if (!entries) areas.set(area, entries = new Map());
    const id = String(record.id || `${record.key || record.itemKey}:${record.col},${record.row}`); // Stable authored id; inventory placements retain a coordinate fallback.
    for (const [key, entry] of entries) if (entry.root === root || (record.id && key === id)) {
      window.HobunjiWalkableElevation?.unregister?.(`placed-furniture:${area}:${key}`); // Replacing a placement must remove its old support immediately.
      window.FurniturePuzzleRuntime?.unregisterNode?.(area, key, entry.root);
      window.RopeFurniture?.unregister?.(area, key);
      entries.delete(key);
      // Overlapping rugs own distinct ids; a coincident tile cannot evict another rug or table entry.
    }
    const entry = { id, area, record, root, def }; // Holds live roots so moving/rotating a table carries its surface contents and targeting together.
    entries.set(id, entry);
    window.TableChairPlacement?.refreshArea?.(area, entries.values(), id); // Only the changed table or chair needs a transform refresh.
    collisionAreas.delete(area); // Same-frame placement/replacement must invalidate the broad phase too.
    playerIndexes.delete(area); // Includes attached chairs moved by refreshArea.
    refreshPlayerEnvelope(entry); // Placement-time broad bounds only; no player shape tests here.
    focusStamp = null; // Placement changes invalidate any cached interaction target.
    window.NpcFurnitureWardrobes?.primeArea?.(area); // Authored map storage receives its real furniture-to-NPC binding asynchronously.
    surfaceProbe.valid=false; // New/replaced furniture must be visible to camera proximity immediately.
    entry.height = record.key === 'wardrobe' || record.itemKey === 'wardrobeFurniture' ? 2.2 : def.sit ? 1 : .8; // Tall wardrobes remain focusable before their authored geometry finishes loading.
    window.AuthoredFurniture?.load?.(record.key)?.then(data => {
      if (!data || !window.THREE?.Box3 || !root.parent || entries.get(id)!==entry) return;
      surfaceProbe.valid=false; // Asset readiness invalidates camera proximity even while the player remains stationary.
      if (data.rope) window.RopeFurniture?.register?.(area, id, root, data); // A piece with a rope block hangs a rope from itself (js/rope-furniture.js).
      if (data.puzzle || root.userData?.furniturePuzzle) {
        window.FurniturePuzzleRuntime?.registerNode?.(area, { id, key:record.key, puzzle:record.puzzle || data.puzzle }, root);
        const puzzle = root.userData?.furniturePuzzle || data.puzzle;
        if (puzzle?.behavior === 'keyStatue')
          window.KeyStatues?.registerDispenser?.(area, id, root, puzzle);
        if (puzzle?.behavior === 'witchBombDispenser')
          window.HronalWitchBombs?.registerDispenser?.(area, id, root, puzzle);
      }
      const bounds = new window.THREE.Box3().setFromObject(root); // One asset-readiness measurement, never scene traversal during interaction queries.
      if (!bounds.isEmpty()) entry.height=(bounds.max.y-bounds.min.y)/Math.max(.001,Math.abs(root.scale?.y||1));
      refreshPlayerEnvelope(entry); // Async authored replacement/scale must update the player's conservative envelope.
      if(record.walkableElevation)window.HobunjiWalkableElevation?.registerObject?.(root,{id:`placed-furniture:${area}:${id}`,kind:'placed-furniture',area,sourceId:id,sourceKey:record.key}); // Reuses the inn-stage/porch support registry for both player and NPC elevation.
    });
    if (Array.isArray(record.surfaceItems) && root?.userData) {
      root.userData.instanceSurfacePlacements = record.surfaceItems;
      window.AuthoredFurniture?.load?.(record.key)?.then(data => {
        if (data && root.parent && entries.get(id) === entry) window.AuthoredFurniture.setItemPlacements(root, data, record.surfaceItems);
      });
    }
    if (root?.userData) {
      if (record.fireHazard === true || def.fireHazard === true) root.userData.fireHazard = true;
      root.userData.furnitureRelationship = { id, area, tableId: record.tableId || null };
    }
    return entry;
  }
  function unregisterPlacement(area, idOrRoot) {
    const list = entries(area); // Removing one overlapping rug must not evict any unrelated instance on the same tile.
    for (const [id, entry] of list) if (id === idOrRoot || entry.root === idOrRoot) {
      window.HobunjiWalkableElevation?.unregister?.(`placed-furniture:${areaId(area)}:${id}`); // Prevent stale acoustic and physical supports.
      window.FurniturePuzzleRuntime?.unregisterNode?.(areaId(area), id, entry.root);
      window.RopeFurniture?.unregister?.(areaId(area), id);
      list.delete(id);
      playerIndexes.delete(areaId(area));
      collisionAreas.delete(areaId(area)); focusStamp = null; surfaceProbe.valid = false;
      return true;
    }
    return false;
  }
  function entries(area) { return areas.get(areaId(area)) || EMPTY; }
  function playerOnlyEntries(area) { return playerOnlyAreas.get(areaId(area)) || EMPTY; }
  function playerEntry(area,id) {
    const ordinary=entries(area).get(String(id)), dedicated=playerOnlyEntries(area).get(String(id)); // Ambiguous IDs must not authorize a tile bypass.
    return ordinary&&dedicated ? null : ordinary||dedicated;
  }
  function* playerEntries(area) {
    yield* entries(area).values();
    yield* playerOnlyEntries(area).values();
  }
  function registerPlayerPlacement(area,record,root,def={}) {
    // Caller owns the static authored root and its coarse grid occupancy.
    if(!root?.parent||record?.id==null)return null;
    area=areaId(area);
    const id=String(record.id); // Used by tile ownership and the persistent player spatial index.
    let list=playerOnlyAreas.get(area);
    if(!list)playerOnlyAreas.set(area,list=new Map());
    const entry={id,area,record,root,def,height:1}; // Unsupported exact geometry retains the grid's coarse collision.
    list.set(id,entry);
    root.userData ||= {};
    root.userData.furnitureRelationship={id,area,tableId:null};
    refreshPlayerEnvelope(entry);
    return entry;
  }
  function unregisterPlayerPlacement(area,id) {
    area=areaId(area);
    const list=playerOnlyAreas.get(area); // Only the player index is invalidated.
    if(!list?.delete(String(id)))return false;
    if(!list.size)playerOnlyAreas.delete(area);
    playerIndexes.delete(area);
    return true;
  }
  function liveSeatEntry(entry) { return entry?.def.sit && entry.root?.parent; }
  function findSeat(area, seat) {
    if (!seat) return null;
    const list = entries(area); // Explicit instance ids survive moved furniture and shared navigation tiles.
    const furnitureId = seat.furnitureId || seat.sourceFurnitureId; // Authored source bindings are also authoritative.
    if (furnitureId) {
      const entry = list.get(String(furnitureId));
      return liveSeatEntry(entry) ? entry : null; // Never replace a removed named chair with another piece on its former tile.
    }
    const direct = seat.id && list.get(String(seat.id));
    if (liveSeatEntry(direct)) return direct;
    const stationId = seat.stationId || seat.id; // Legacy stations can still identify a chair via its registered station.
    const c = seat.col ?? seat.c, r = seat.row ?? seat.r;
    const key = seat.furnitureKey; // Legacy coordinate lookup must match the requested furniture type.
    let candidate = null, ambiguous = false; // Reject ambiguous legacy NPC bindings instead of choosing a random chair.
    for (const entry of list.values()) {
      if (!liveSeatEntry(entry)) continue;
      if (stationId && entry.record.npcStationId === stationId) return entry;
      if (entry.record.col !== c || entry.record.row !== r) continue;
      if (key && key !== entry.record.key && key !== entry.record.itemKey && key !== entry.def.itemKey
          && key !== entry.record.key + 'Furniture') continue;
      if (candidate) ambiguous = true;
      else candidate = entry;
    }
    return ambiguous && seat.pose === 'sit' ? null : candidate;
  }
  const bedKeys = new Set(['basicBed', 'doubleBed', 'bedroll']); // Furniture eligible for scheduled and player sleep.
  const lieClaims = new WeakMap(); // Sleeper -> claimed placement and side, retained across schedule refreshes.
  const bedFull = Object.freeze({ occupied: true }); // Distinguishes a full bed from a floor sleep station.
  function releaseLieSlot(owner) {
    const claim = lieClaims.get(owner);
    if (!claim) return;
    if (claim.entry.lieSlots[claim.slot] === claim) claim.entry.lieSlots[claim.slot] = null;
    lieClaims.delete(owner);
  }

  function claimLieSlot(entry, owner, count, isPlayer) {
    const now = seatNow(); // NPC claims expire if a walker stops updating.
    const until = isPlayer ? Infinity : now + 5000; // The player keeps their slot during a paused lie-down animation.
    const previous = lieClaims.get(owner);
    if (previous?.entry === entry && entry.lieSlots[previous.slot] === previous) {
      previous.until = until;
      return previous.slot;
    }
    releaseLieSlot(owner);
    const slots = entry.lieSlots ||= Array(count).fill(null);
    const slot = slots.findIndex(claim => !claim || claim.until < now);
    if (slot >= 0) {
      const claim = { entry, slot, until }; // Only this placement's selected slot is reserved.
      slots[slot] = claim;
      lieClaims.set(owner, claim);
    }
    return slot;
  }

  function sleepPillowParts(data, mattress) {
    const origin = mattress?.transform; // The authored basic/double beds use generic box names for their pillows.
    if (!origin) return [];
    return (data.parts || []).filter(part => {
      const t = part.transform; // Find the raised fabric cushion on the head side of the mattress.
      return part !== mattress && part.kind === 'box' && part.materialRole === 'fabric' && t
        && t.y > origin.y && t.z < origin.z
        && Math.abs(t.x - origin.x) + t.sx / 2 <= origin.sx / 2
        && t.z - t.sz / 2 >= origin.z - origin.sz / 2 && t.z + t.sz / 2 <= origin.z;
    });
  }

  function lieTransform(area, target, owner) {
    if (target?.pose !== 'lie' || !window.THREE) {
      if (owner) releaseLieSlot(owner);
      return null;
    }
    const col = Number(target.bedCol ?? target.c ?? target.col), row = Number(target.bedRow ?? target.r ?? target.row); // Bed origin or legacy station tile.
    const list = entries(area);
    const id = target.furnitureId || target.bedId || (target.bedMesh?.userData?.furnitureRelationship?.id);
    let entry = id ? list.get(String(id)) : null;
    if (!entry?.root?.parent || !bedKeys.has(entry.record.key) || (target.bedMesh && entry.root !== target.bedMesh)) {
      entry = null;
      for (const item of list.values()) {
        if (!item.root?.parent || !bedKeys.has(item.record.key)) continue;
        const w = Number(item.def?.fw) || 1, d = Number(item.def?.fd) || 1; // Legacy authored lie stations point to a tile in the mattress footprint.
        if (target.bedMesh ? item.root === target.bedMesh
          : col >= item.record.col && row >= item.record.row && col < item.record.col + w && row < item.record.row + d) {
          entry = item;
          break;
        }
      }
    }
    if (!entry) {
      if (owner) releaseLieSlot(owner);
      return null;
    }
    const data = window.AuthoredFurniture?.peek?.(entry.record.key);
    const mattressPart = window.AuthoredFurniture?.sleepSurfacePart?.(data);
    const top = window.AuthoredFurniture?.sleepSurfaceHeight?.(data);
    const meshById = entry.root.userData?.meshById;
    const mattressMesh = mattressPart ? meshById?.get(mattressPart.id) : null;
    if (!Number.isFinite(top) || !mattressMesh?.isMesh) return null;
    const count = entry.record.key === 'doubleBed' ? 2 : 1;
    const slot = owner ? claimLieSlot(entry, owner, count, !!target.bedMesh) : count === 2 && col > entry.record.col ? 1 : 0;
    if (slot < 0) return bedFull;
    const mattress = mattressPart.transform; // Sleep anchors are centered in each half of the actual mattress.
    const offsetX = count === 2 ? (slot === 0 ? -1 : 1) * Number(mattress.sx) / 4 : 0;
    const location = entry.lieScratch ||= new window.THREE.Vector3();
    location.set((Number(mattress.x) || 0) + offsetX, top, Number(mattress.z) || 0);
    entry.root.updateWorldMatrix?.(true, false);
    entry.root.localToWorld(location);
    const matrix = entry.root.matrixWorld?.elements; // Includes any parent transform and physical map rotation.
    const facingRad = matrix ? Math.atan2(matrix[8], matrix[10]) : entry.root.rotation?.y || 0;
    if (entry.lieMeshIndex !== meshById) {
      entry.lieMeshIndex = meshById;
      entry.lieCoverMeshes = sleepPillowParts(data, mattressPart)
        .map(part => meshById.get(part.id)).filter(mesh => mesh?.isMesh); // Resolve authored pillow meshes once per furniture build.
    }
    return { x: location.x, z: location.z, y: location.y, facingRad, furnitureId: entry.id, slot, mattressMesh, pillowMeshes: entry.lieCoverMeshes };
  }

  function tableForSeat(area, seat) {
    const entry = findSeat(area, seat); // Membership is explicit, never inferred from whichever table happens to be nearest.
    const table = entry?.record.tableId ? entries(area).get(entry.record.tableId) : null; // Deleted/moved-away furniture cannot retain ghost members.
    return table?.root?.parent ? table : null;
  }
  function assignTable(area, chairId, tableId) {
    const list = entries(area), chair = list.get(chairId); // Reused by editors/debug tooling; the caller persists the same record.
    if (!chair?.def.sit || (tableId && !list.has(tableId)) || chairId === tableId) return false;
    chair.record.tableId = tableId || '';
    deps?.assignmentChanged?.(areaId(area), chair.record);
    return true;
  }
  function requiresLiveSeat(area) {
    const scope = areaId(area); // Unloaded offscreen maps may keep logical schedules; rendered maps require an actual chair.
    return !!scope && (areas.has(scope) || areaId(deps?.getArea?.()) === scope);
  }
  function seatTransform(area, seat) {
    const entry = findSeat(area, seat); // Respects the actual outdoor/interior mesh transform, including locale offsets.
    const data = entry && window.AuthoredFurniture?.peek?.(entry.record.key); // Canonical furniture-author posterior anchor.
    const anchor = entry?.root?.userData?.tribalSeatAnchor || (data && window.AuthoredFurniture.seatAnchorFor(data, seat?.seatIndex || 0)); // The central council-log anchor keeps the chief on the middle of his three-tile throne.
    if (!anchor || !entry.root?.localToWorld || !window.THREE) return null;
    const location = entry.seatScratch ||= new window.THREE.Vector3();
    location.set(anchor.position.x || 0, anchor.position.y || 0, anchor.position.z || 0); // Only used when a seated pose is requested; no scene traversal.
    entry.root.updateWorldMatrix?.(true, false);
    entry.root.localToWorld(location);
    const floor = deps?.surfaceY?.(areaId(area), location.x, location.z) || 0; // Seat Y remains floor-relative for the existing leg solver.
    const matrix = entry.root.matrixWorld?.elements; // Includes grid quarter-turns and post-placement transforms, not just residual authored yaw.
    const rootYaw = matrix ? Math.atan2(matrix[8], matrix[10]) * 180 / Math.PI : Number(entry.record.rotY ?? entry.record.rotYDeg) || 0;
    const yaw = rootYaw + (anchor.rotationDeg?.y || 0);
    return { x: location.x, y: location.y - floor, worldY: location.y, z: location.z, furnitureId: entry.id, facingRad: Math.PI / 2 - yaw * Math.PI / 180,
      normalDeg: { x: anchor.rotationDeg?.x || 0, z: anchor.rotationDeg?.z || 0 },
      footprintHalfDepth: (window.AuthoredFurniture?.seatedKneeReach?.(data) || 0.11) * (entry.root.scale?.z || 1), anchorZ: anchor.position.z || 0 }; // Calves bend at the actual seat edge, not the tile footprint.
  }

  function members(area, tableId) {
    area = areaId(area);
    if (!entries(area).has(tableId)) return [];
    const result = [], occupied = new Set(); // One actual occupant per chair/seat; queued guests are excluded.
    function add(id, seat, actor, position) {
      const chair = findSeat(area, seat); // A station assignment alone is not proof that its NPC has arrived.
      if (!chair || tableForSeat(area, seat)?.id !== tableId) return;
      const key = `${chair.id}:${seat.seatIndex || 0}`; // Bench seat indices are separate memberships.
      const transform = seatTransform(area, seat);
      const x = transform?.x ?? chair.record.col + (chair.def.fw || 1) / 2;
      const z = transform?.z ?? chair.record.row + (chair.def.fd || 1) / 2;
      if (!position || Math.hypot(position.x - x, position.z - z) > .35 || occupied.has(key)) return;
      occupied.add(key); result.push({ id, actor, chairId: chair.id, tableId, seatIndex: seat.seatIndex || 0 });
    }
    const player = deps?.getPlayerSeat?.(); // Player wins a contested seat; NPC reservations cannot duplicate the occupant.
    if (player?.phase === 'active' && areaId(deps.getArea()) === area) add('player', player, null, deps.getPlayerPosition?.());
    for (const walker of deps?.getWalkers?.() || []) {
      if (!walker.rec?.id || areaId(walker.area) !== area || walker.rec?.dead || walker.rec?.deceased || walker.currentScheduleTarget?.pose !== 'sit') continue;
      add(walker.rec.id, walker.currentScheduleTarget, walker, walker.root?.position);
    }
    return result;
  }
  function registerService(id, provider) { if (provider) services.set(id, provider); else services.delete(id); }
  function surfaceTargets(entry) {
    const layer = entry.root?.userData?.authoredItemPlacements; // Existing Furniture Author surface placements, including real 3D children.
    return (layer?.children || []).filter(holder => holder.userData?.surfacePlacement?.service);
  }
  function aimedService(area, aim = deps?.getAim?.()) {
    if (deps?.focusCandidates) { const target=focusedTarget(area); return target?.kind==='service' ? target : null; }
    if (!aim || !Number.isFinite(aim.c) || !Number.isFinite(aim.r)) return null;
    let best = null, distance = .65; // Exact rendered attachment anchors replace hardcoded six-pot coordinate offsets.
    for (const entry of entries(area).values()) {
      if (!entry.record.serviceId || !entry.root?.parent) continue;
      const provider = services.get(entry.record.serviceId); // A provider can suspend its own content without changing furniture or global interactions.
      if (!provider || provider.enabled?.() === false) continue;
      for (const holder of surfaceTargets(entry)) {
        const location = holder.userData.targetScratch ||= window.THREE ? new window.THREE.Vector3() : { ...point }; // Reused by all subsequent aim checks.
        holder.getWorldPosition(location);
        const d = Math.hypot(location.x - aim.c, location.z - aim.r);
        if (d < distance) { distance = d; best = { entry, holder, placement: holder.userData.surfacePlacement, provider }; }
      }
    }
    return best;
  }
  function serviceObject(target) {
    return { getButtons: () => (target.provider.buttons?.(target) || []).map(button => ({ ...button, worldInteraction:true, promptRoot:target.holder })),
      onAction: action => target.provider.onAction?.(action,target) || {ok:false} };
  }

  const wardrobeLockDebug = { attempts: 0, completed: 0, lastFurnitureId: null, lastOwnerId: null, lastResult: null }; // Captured by the existing mobile FurnitureTableSystem.snapshot().

  function wardrobeObject(area, entry) {
    const permitted = () => areaId(area) !== 'interior' || deps?.canUseWardrobe?.(entry.record) !== false; // Revalidate on click and lock completion.
    if (!permitted()) return null;
    const storage = window.NpcFurnitureWardrobes; // The existing NPC owner and household-member authority.
    const binding = storage?.ownerForPlacement?.(area, entry.record);
    if (!binding || !entry.root?.parent) return null;
    const npcId = binding.npcId; // Stale action prompts cannot access a newly reassigned person's wardrobe.
    const chest = entry.record.key === 'chest' || entry.record.itemKey === 'chestFurniture'; // Both furniture types already open NPC wardrobe contents.
    const kind = chest ? 'Chest' : 'Wardrobe';
    const ownerName = () => storage.nameForOwner?.(npcId) || npcId; // Used by both the world prompt and the timing minigame.
    const needsPick = () => !storage.isFamilyOwner?.(npcId)
      && !window.NpcWardrobe?.hasPickedStorageLock?.(npcId, areaId(area), entry.id); // Family needs no key or pick; other NPCs need this specific lock picked once.
    const valid = () => { // The same piece, owner and area must still exist after any round or cancellation.
      if (!permitted() || entries(area).get(entry.id) !== entry || !entry.root?.parent || areaId(deps?.getArea?.()) !== areaId(area)) return false;
      return storage.ownerForPlacement?.(area, entry.record)?.npcId === npcId && !storage.isFamilyOwner?.(npcId);
    };
    const openOriginal = owner => storage.openWardrobe?.(owner.npcId, area, entry.id, owner)
      ? { ok: true, message: '', deferMemberSave: true } : { ok: false, message: 'Wardrobe unavailable.' };
    return {
      id: 'wardrobe:' + entry.id, promptRoot: entry.root,
      getButtons: () => [{
        icon: needsPick() ? '🗝️' : '👗',
        label: needsPick() ? 'Pick ' + ownerName() + "'s " + kind + ' Lock' : ownerName() + "'s " + kind,
        action: 'obj_open_wardrobe', style: 'primary', allowed: true, worldInteraction: true, promptRoot: entry.root,
      }],
      onAction: action => {
        if (action !== 'obj_open_wardrobe') return { ok: false, message: 'Unknown wardrobe action.' };
        if (!permitted()) return { ok: false, message: 'This wardrobe belongs to another household.' };
        const owner = storage.ownerForPlacement?.(area, entry.record); // The live furniture assignment remains authoritative.
        if (owner?.npcId !== npcId) return { ok: false, message: 'Wardrobe assignment changed.' };
        if (!needsPick()) return openOriginal(owner); // Original immediate access for family and previously picked storage.
        if (!valid()) return { ok: false, message: 'This storage is no longer accessible.' };
        const authoredTier = Number(entry.record.lockpickTier ?? entry.record.lockTier); // Authored locks may scale up to the four-ring tier; ordinary chests use tier 1, wardrobes tier 2.
        const tier = Number.isFinite(authoredTier) && authoredTier >= 1
          ? Math.max(1, Math.min(4, Math.round(authoredTier))) : chest ? 1 : 2;
        const started = window.ChestLockpicking?.open?.({
          id: 'npc-storage:' + areaId(area) + ':' + entry.id + ':' + npcId,
          title: ownerName() + "'s " + kind, tier, valid,
          onSuccess: () => {
            if (!valid()) { wardrobeLockDebug.lastResult = 'invalid'; return; }
            const live = storage.ownerForPlacement?.(area, entry.record); // Retain the NPC's real wardrobe panel and outfit restrictions.
            if (!openOriginal(live).ok) { wardrobeLockDebug.lastResult = 'unavailable'; return; }
            window.NpcWardrobe?.recordPickedStorageLock?.(npcId, areaId(area), entry.id); // Only a truly opened storage piece earns a permanent saved unlock.
            wardrobeLockDebug.completed++;
            wardrobeLockDebug.lastResult = 'unlocked';
          },
          onCancel: reason => { wardrobeLockDebug.lastResult = reason || 'cancelled'; },
        });
        wardrobeLockDebug.lastFurnitureId = entry.id;
        wardrobeLockDebug.lastOwnerId = npcId;
        wardrobeLockDebug.lastResult = started ? 'picking' : 'unavailable';
        if (started) wardrobeLockDebug.attempts++;
        return { ok: false, message: started ? '' : 'Lockpicking unavailable.', deferMemberSave: true };
      },
    };
  }
  function availableChairSeat(area, entry, chooseNearest = false) {
    if (entries(area).get(entry.id) !== entry || !liveSeatEntry(entry)) return null; // Reject stale prompts after a placement or layout is replaced.
    const count = entry.root?.userData?.tribalSeatAnchor ? 1 : window.AuthoredFurniture?.seatCount?.(window.AuthoredFurniture?.peek?.(entry.record.key)) || 1; // Only enumerate the targeted bench's authored anchors.
    const aim = chooseNearest && count > 1 ? deps?.getAim?.() : null; // Prefer the vacant seat nearest the reticle.
    const player = chooseNearest && count > 1 && (!Number.isFinite(aim?.c) || !Number.isFinite(aim?.r)) ? deps?.getPlayerPosition?.() : null;
    const x = Number.isFinite(aim?.c) ? aim.c : player?.x;
    const z = Number.isFinite(aim?.r) ? aim.r : player?.z;
    let best = null, bestDistance = Infinity;
    for (let seatIndex = 0; seatIndex < count; seatIndex++) {
      const target = { furnitureId: entry.id, seatIndex }; // Exact instance and slot identify reservations.
      if (isSeatTaken(area, target, 'player')) continue;
      if (!chooseNearest || count === 1 || !Number.isFinite(x) || !Number.isFinite(z)) return seatIndex; // Prompt generation stops at the first free slot; only a press needs geometry.
      const pose = seatTransform(area, target);
      const distance = pose ? (pose.x-x)**2 + (pose.z-z)**2 : Infinity;
      if (best === null || distance < bestDistance) { best = seatIndex; bestDistance = distance; }
    }
    return best;
  }
  function chairObject(area, entry) {
    const interactableFor = index => deps?.makeSitInteractable?.(entry.record.key,entry.record.col,entry.record.row,entry.def.fw||1,entry.def.fd||1,entry.record.rotY ?? entry.record.rotYDeg ?? 0, entry.id, index);
    const interactable = interactableFor(0);
    if (!interactable) return null;
    return {...interactable, getButtons:() => availableChairSeat(area,entry) === null
      ? [{icon:'🪑',label:'Occupied',action:'obj_sit',allowed:false,showWhenUnavailable:true,worldInteraction:true,promptRoot:entry.root}]
      : interactable.getButtons().map(button=>({...button,worldInteraction:true,promptRoot:entry.root})),
      onAction:action=>{
        const index = availableChairSeat(area,entry,true); // Recheck occupancy and choose the nearest free anchor only on the input edge.
        return index === null ? {ok:false,message:'Someone has already taken this seat.'} : interactableFor(index).onAction(action);
      }};
  }
  function puzzleObject(area, entry) {
    const puzzle = entry.root?.userData?.furniturePuzzle;
    if (puzzle?.role !== 'activator' || !['burdenPlate','keyStatue'].includes(puzzle.behavior)) return null;
    const id = entry.id;
    return {
      id:`burden-plate:${id}`, promptRoot:entry.root,
      getButtons:() => {
        const buttons = puzzle.behavior === 'keyStatue'
          ? window.FurniturePuzzleRuntime?.keyStatueButtons?.(area, id)
          : window.FurniturePuzzleRuntime?.burdenPlateButtons?.(area, id);
        return (buttons || []).map(button => ({ ...button, worldInteraction:true, promptRoot:entry.root }));
      },
      onAction:action => puzzle.behavior === 'keyStatue'
        ? (window.FurniturePuzzleRuntime?.interactKeyStatue?.(area, id, action) || {ok:false,message:'The Key Statue mount is unresponsive.'})
        : (window.FurniturePuzzleRuntime?.interactBurdenPlate?.(area, id, action) || {ok:false,message:'The Burden Plinth is unresponsive.'}),
    };
  }
  function objectAt(area, col, row) {
    window.NpcFurnitureWardrobes?.primeArea?.(area); // Idempotent warm-up for authored rooms whose furniture registered before the wardrobe module loaded.
    if(deps?.focusCandidates) {
      const target=focusedTarget(area); // Directional selection replaces the ground-tile fallback whenever the game's ray owner is available.
      return target?.kind==='burdenPlate' ? puzzleObject(area,target.entry)
        : target?.kind==='wardrobe' ? wardrobeObject(area,target.entry)
        : target?.kind==='chair' ? chairObject(area,target.entry)
        : target?.kind==='service' ? serviceObject(target) : null;
    }
    const target = aimedService(area); // Service objects use the same obj_* dispatch as every other world interaction.
    if (target && Math.floor(deps.getAim().c) === col && Math.floor(deps.getAim().r) === row) {
      return { getButtons: () => (target.provider.buttons?.(target) || []).map(button => ({ ...button, worldInteraction: true, promptRoot: target.holder })),
        onAction: action => target.provider.onAction?.(action, target) || { ok: false } };
    }
    for (const entry of entries(area).values()) {
      const wardrobe = window.NpcFurnitureWardrobes?.ownerForPlacement?.(area, entry.record);
      const puzzle = entry.root?.userData?.furniturePuzzle;
      const isBurdenPlate = puzzle?.role === 'activator' && ['burdenPlate','keyStatue'].includes(puzzle.behavior);
      if (entry.def.ruinSeatOnly || (!entry.def.sit && !wardrobe && !isBurdenPlate) || !entry.root?.parent) continue; // Floor-aware ruin controls own these prompts.
      const x = entry.record.col, z = entry.record.row; // Preserve actual rotation, scale and offsets for exterior benches and storage furniture.
      entry.root.updateWorldMatrix?.(true, false);
      const matrix = entry.root.matrixWorld?.elements;
      const yaw = matrix ? Math.atan2(matrix[8], matrix[10]) : (Number(entry.record.rotY ?? entry.record.rotYDeg) || 0) * Math.PI / 180, dx = col + .5 - entry.root.position.x, dz = row + .5 - entry.root.position.z;
      const lx = dx * Math.cos(yaw) - dz * Math.sin(yaw), lz = dx * Math.sin(yaw) + dz * Math.cos(yaw);
      if (Math.abs(lx) > (entry.def.fw || 1) * (entry.root.scale?.x || 1) / 2 || Math.abs(lz) > (entry.def.fd || 1) * (entry.root.scale?.z || 1) / 2) continue;
      return isBurdenPlate ? puzzleObject(area, entry) : wardrobe ? wardrobeObject(area, entry) : chairObject(area, entry);
    }
    return null;
  }
  function refreshServices() {
    for (const list of areas.values()) for (const entry of list.values()) {
      const provider = services.get(entry.record.serviceId); // Content can update soup/stock visibility without rebuilding or replacing the furniture.
      if (provider) for (const holder of surfaceTargets(entry)) provider.decorate?.(holder, holder.userData.surfacePlacement);
    }
  }
  function seatKey(area, seat) {
    const chair = findSeat(area, seat); // Canonical physical seat identity also unifies station aliases.
    const id = chair?.id || seat?.furnitureId || `${seat?.col ?? seat?.c},${seat?.row ?? seat?.r}`;
    return `${areaId(area)}:${id}:${seat?.seatIndex || 0}`;
  }
  function seatNow() { return typeof performance !== 'undefined' ? performance.now() : Date.now(); }
  const seatClaims = new Map(); // Short leases cover same-pass planner queries before walkers publish their chosen targets.
  function setSeatTarget(id, target) {
    if (!id) return;
    if (target?.pose !== 'sit') { seatClaims.delete(id); return; }
    seatClaims.set(id, { key:seatKey(target.area, target), target, until:seatNow()+5000 });
  }
  function isPlayerSeatTaken(area, seat, key = null) {
    const player = deps?.getPlayerSeat?.(); // Constant-time idle fast path; no NPC enumeration or claim scans.
    if (!player || areaId(deps?.getArea?.()) !== areaId(area)) return false;
    return seatKey(area, player) === (key ?? seatKey(area, seat));
  }
  function isSeatTaken(area, seat, exceptId = '') {
    const key = seatKey(area, seat), now = seatNow(); // Reservations count while approaching, not just after the sitting pose starts.
    if (exceptId !== 'player' && isPlayerSeatTaken(area, seat, key)) return true;
    for (const [id, claim] of seatClaims) {
      if (claim.until < now) { seatClaims.delete(id); continue; }
      if (id !== exceptId && claim.key === key) return true;
    }
    for (const walker of deps?.getWalkers?.() || []) {
      const target = walker.currentScheduleTarget; // Live targets retain reservations throughout a long walk or pause.
      if (walker.rec?.id === exceptId || walker.rec?.dead || walker.rec?.deceased || target?.pose !== 'sit') continue;
      if (seatKey(target.area || walker.area, target) === key) return true;
    }
    return false;
  }
  function companionSeat(area, npcId) {
    const player=deps?.getPlayerSeat?.(); // Follower/date dining uses the player's actual assigned table, never nearest-table guessing.
    if(player?.phase!=='active' || areaId(deps.getArea())!==areaId(area))return null;
    const table=tableForSeat(area,player);
    if(!table)return null;
    const previous=seatClaims.get(npcId)?.target; // Keep a companion in its own reserved chair when another table seat becomes free.
    if(previous && areaId(previous.area)===areaId(area) && tableForSeat(area,previous)?.id===table.id && !isSeatTaken(area,previous,npcId))return previous;
    for(const entry of entries(area).values()) {
      if(!entry.def.sit || !entry.root?.parent || entry.record.tableId!==table.id)continue;
      const count=window.AuthoredFurniture?.seatCount?.(window.AuthoredFurniture.peek(entry.record.key)) || 1;
      for(let seatIndex=0;seatIndex<count;seatIndex++) {
        const target={area:areaId(area),furnitureId:entry.id,furnitureKey:entry.record.key,c:entry.record.col,r:entry.record.row,seatIndex,rotY:entry.record.rotY ?? entry.record.rotYDeg ?? 0,pose:'sit'};
        if(isSeatTaken(area,target,npcId))continue;
        setSeatTarget(npcId,target);return target;
      }
    }
    return null;
  }
  function placementFrame(entry, stamp = deps?.frameId?.()) {
    if(stamp!=null && entry.frameStamp===stamp)return entry.frame;
    entry.frameStamp=stamp;
    const root = entry.root; // Live matrices carry editor offsets, scale and grid rotation into every footprint query.
    root.updateWorldMatrix?.(true, false);
    const matrix = root.matrixWorld?.elements;
    const yaw = matrix ? Math.atan2(matrix[8], matrix[10]) : (Number(entry.record.rotY ?? entry.record.rotYDeg) || 0)*Math.PI/180;
    return entry.frame = { x:matrix?.[12] ?? root.position.x, z:matrix?.[14] ?? root.position.z,
      y:matrix?.[13] ?? root.position.y ?? 0, cos:Math.cos(yaw), sin:Math.sin(yaw),
      w:(entry.def.fw || 1)*Math.abs(root.scale?.x || 1)/2, d:(entry.def.fd || 1)*Math.abs(root.scale?.z || 1)/2 };
  }
  function solid(entry) {
    const stamp=deps?.frameId?.(); // Classification is shared by collision and targeting, never normalized per path probe.
    if(stamp!=null && entry.solidStamp===stamp)return entry.isSolid;
    entry.solidStamp=stamp;
    collisionStats.classifications++;
    return entry.isSolid = !entry.def.walkable && !entry.def.wallOrnament && !entry.record.wallPlacement && !entry.record.nonColliding && !entry.record.walkableElevation
      && !window.InteriorFurnitureGrid?.isDynamicMechanism?.(entry.record) && !/^(?:woodenDoor|door)$/.test(entry.record.key); // Dynamic doors/mechanisms retain their existing collision authority.
  }
  function collisionIndex(area, stamp) {
    let index=collisionAreas.get(area); // Reuse bucket maps/arrays after warmup instead of allocating for each query/frame.
    if(index?.stamp===stamp)return index;
    if(!index)collisionAreas.set(area,index={columns:new Map(),buckets:[],stamp:null});
    for(const bucket of index.buckets)bucket.length=0;
    index.stamp=stamp;collisionStats.builds++;
    for(const entry of entries(area).values()) {
      if(!entry.root?.parent || !solid(entry))continue;
      const f=placementFrame(entry,stamp), ex=Math.abs(f.cos)*f.w+Math.abs(f.sin)*f.d, ez=Math.abs(f.sin)*f.w+Math.abs(f.cos)*f.d; // Conservative world AABB encloses the rotated footprint.
      if(!Number.isFinite(f.x+f.z+ex+ez))continue;
      for(let c=Math.floor((f.x-ex)/COLLISION_CELL);c<=Math.floor((f.x+ex)/COLLISION_CELL);c++) {
        let column=index.columns.get(c); // Numeric keys avoid constructing a tile string for every path probe.
        if(!column)index.columns.set(c,column=new Map());
        for(let r=Math.floor((f.z-ez)/COLLISION_CELL);r<=Math.floor((f.z+ez)/COLLISION_CELL);r++) {
          let bucket=column.get(r); // A spanning table belongs to every overlapped cell.
          if(!bucket){column.set(r,bucket=[]);index.buckets.push(bucket);}
          bucket.push(entry);
        }
      }
    }
    return index;
  }
  function entryBlocksBox(entry,x,z,half,worldY,stamp) {
    if(!entry.root?.parent)return false;
    collisionStats.candidates++;
    const f=placementFrame(entry,stamp), dx=x-f.x, dz=z-f.z; // OBB/AABB separating axes preserve rotated narrow furniture and whole-body clearance.
    if(Number.isFinite(worldY) && (worldY<f.y || worldY>f.y+(entry.height||1)*Math.abs(entry.root.scale?.y||1)))return false;
    const c=Math.abs(f.cos), s=Math.abs(f.sin), margin=half*(c+s);
    const inside=Math.abs(dx*f.cos-dz*f.sin)<f.w+margin && Math.abs(dx*f.sin+dz*f.cos)<f.d+margin
      && Math.abs(dx)<f.w*c+f.d*s+half && Math.abs(dz)<f.w*s+f.d*c+half;
    // Mostly-empty footprints (Life Sapling) let shots and pours past their parts; walkers (no height) keep the box.
    const shapes=inside && Number.isFinite(worldY) && entry.root.userData?.preciseCover ? preciseParts(entry,stamp) : null;
    return shapes ? window.PlayerFurnitureCollision.blocks(shapes,x,z,half,worldY-.06,.07) : inside; // A thin slice at the sample's height.
  }
  function blocksBox(area, x, z, half = 0, worldY = null) {
    if(!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(half) || half<0)return false;
    collisionStats.queries++;
    area=areaId(area);
    if(!areas.has(area))return false;
    const stamp=deps?.frameId?.(); // Editors without a frame owner retain immediate live-transform queries.
    if(stamp==null) {
      for(const entry of entries(area).values())if(entry.root?.parent && solid(entry) && entryBlocksBox(entry,x,z,half,worldY,stamp))return true;
      return false;
    }
    const index=collisionIndex(area,stamp), visit=collisionStats.queries; // Global query id survives same-frame index replacement; no per-query Set.
    if (half === 0) {
      const bucket = index.columns.get(Math.floor(x / COLLISION_CELL))?.get(Math.floor(z / COLLISION_CELL)); // A point only touches one bucket and never sees duplicate candidates.
      if (!bucket) return false;
      for (const entry of bucket) if (entryBlocksBox(entry, x, z, 0, worldY, stamp)) return true;
      return false;
    }
    for(let c=Math.floor((x-half)/COLLISION_CELL);c<=Math.floor((x+half)/COLLISION_CELL);c++) {
      const column=index.columns.get(c); // Empty space returns without visiting any furniture.
      if(!column)continue;
      for(let r=Math.floor((z-half)/COLLISION_CELL);r<=Math.floor((z+half)/COLLISION_CELL);r++) {
        const bucket=column.get(r); // Missing buckets allocate nothing in the pathfinding hot loop.
        if(!bucket)continue;
        for(const entry of bucket) {
          if(entry.collisionVisit===visit)continue;
          entry.collisionVisit=visit;
          if(entryBlocksBox(entry,x,z,half,worldY,stamp))return true;
        }
      }
    }
    return false;
  }
  function refreshPlayerEnvelope(entry) {
    const api=window.PlayerFurnitureCollision; // Optional in isolated NPC/editor fixtures.
    entry.playerEnvelopeSource=api?.source(entry.root);
    entry.playerEnvelope=api?.localEnvelope(entry.root)||null;
    entry.playerShapeStamp=null;
    entry.playerShapeCache=null;
    entry.playerShapes=null;
    playerIndexes.delete(entry.area); // Rebuild lazily after a real geometry or placement change.
  }
  function playerBounds(entry) {
    const frame=placementFrame(entry,null), c=Math.abs(frame.cos), s=Math.abs(frame.sin);
    let ex=frame.w*c+frame.d*s, ez=frame.w*s+frame.d*c;
    const envelope=entry.playerEnvelope;
    if(envelope){
      const matrix=entry.root.matrixWorld?.elements;
      if(matrix){
        ex=Math.max(ex,Math.abs(matrix[0])*envelope.x+Math.abs(matrix[4])*envelope.y+Math.abs(matrix[8])*envelope.z);
        ez=Math.max(ez,Math.abs(matrix[2])*envelope.x+Math.abs(matrix[6])*envelope.y+Math.abs(matrix[10])*envelope.z);
      }else{
        const x=envelope.x*Math.abs(entry.root.scale?.x||1),z=envelope.z*Math.abs(entry.root.scale?.z||1);
        ex=Math.max(ex,c*x+s*z);ez=Math.max(ez,s*x+c*z);
      }
    }
    return {minX:frame.x-ex,maxX:frame.x+ex,minZ:frame.z-ez,maxZ:frame.z+ez};
  }
  function playerIndex(area) {
    let index=playerIndexes.get(area);
    if(index)return index;
    index={columns:new Map()};
    playerIndexes.set(area,index);
    collisionStats.playerIndexBuilds++;
    // Each placement indexes its own envelope; no area-wide maximum expansion.
    for(const entry of playerEntries(area)){
      if(!entry.root?.parent)continue;
      const b=entry.playerBounds=playerBounds(entry);
      if(!Number.isFinite(b.minX+b.maxX+b.minZ+b.maxZ))continue;
      collisionStats.playerIndexEntries++;
      for(let c=Math.floor(b.minX/COLLISION_CELL);c<=Math.floor(b.maxX/COLLISION_CELL);c++){
        let column=index.columns.get(c);
        if(!column)index.columns.set(c,column=new Map());
        for(let r=Math.floor(b.minZ/COLLISION_CELL);r<=Math.floor(b.maxZ/COLLISION_CELL);r++){
          let bucket=column.get(r);
          if(!bucket)column.set(r,bucket=[]);
          bucket.push(entry);
        }
      }
    }
    return index;
  }
  function nearPlayerBounds(b,x,z,half){
    return !!b&&x+half>=b.minX&&x-half<=b.maxX&&z+half>=b.minZ&&z-half<=b.maxZ;
  }
  function preciseParts(entry,stamp) {
    const api=window.PlayerFurnitureCollision;
    if(!api||!entry.playerEnvelope)return null;
    const source=api.source(entry.root); // Async model swaps must never reuse old part geometry.
    if(source!==entry.playerEnvelopeSource)return null; // A replacement needs a refreshed placement envelope first.
    if(stamp!=null&&entry.playerShapeStamp===stamp&&entry.playerSource===source)return entry.playerShapes;
    entry.playerShapeStamp=stamp;
    if(entry.playerSource!==source){entry.playerShapeCache=null;entry.playerSource=source;}
    entry.playerShapeCache ||= new WeakMap();
    collisionStats.playerPreparations++;
    return entry.playerShapes=api.prepare(entry.root,entry.playerShapeCache);
  }
  function preciseGeometryReady(entry) {
    return !!(entry?.root?.parent&&entry.playerEnvelope&&window.PlayerFurnitureCollision?.source(entry.root)===entry.playerEnvelopeSource
      && !(entry.playerShapeStamp!=null&&entry.playerShapeStamp===deps?.frameId?.()&&!entry.playerShapes));
  }
  function hasPrecisePlacement(area,id) {
    const entry=playerEntry(area,id); // Interior generated tile may be bypassed only when its exact live owner is present.
    return !!(entry&&solid(entry)&&preciseGeometryReady(entry));
  }
  // Flat walkable pieces whose aggregate circle is pure phantom: their floor
  // support lives in HobunjiWalkableElevation (decks) or is ground-flat (rug),
  // and no precise part query replaces the circle for non-solid pieces, so
  // exempting anything taller (arch posts, wall ornaments, nonColliding loot)
  // would silently delete its only jump-phase collision.
  // Single owner of the walkable festival-deck key list: town placement
  // (town-zone-buildings.js) asks isFestivalDeckKey instead of restating
  // the keys, so a new deck cannot get a support here but no deck id
  // there (or vice versa). This module loads before town placement.
  const FESTIVAL_DECK_KEYS = Object.freeze(['festivalStage','festivalDanceFloor','festivalDuelArena']);
  const FESTIVAL_DECK_KEY_SET = new Set(FESTIVAL_DECK_KEYS);
  function isFestivalDeckKey(key) { return FESTIVAL_DECK_KEY_SET.has(key); }
  const AGGREGATE_EXEMPT_KEYS = new Set([...FESTIVAL_DECK_KEYS,'rug']);
  function hasPreciseRoot(root,x,z,half=0) {
    const relation=root?.userData?.furnitureRelationship;
    const entry=relation&&playerEntry(relation.area,relation.id);
    if(!entry||entry.root!==root||!preciseGeometryReady(entry))return false;
    if(!solid(entry))return AGGREGATE_EXEMPT_KEYS.has(entry.record.key); // Envelope-ready is enough; preparing shapes nobody queries would allocate per frame.
    const b=playerIndexes.has(entry.area)?entry.playerBounds:playerBounds(entry);
    if(Number.isFinite(x)&&Number.isFinite(z)&&!nearPlayerBounds(b,x,z,half))return true; // No distant shape preparation.
    return !!preciseParts(entry,deps?.frameId?.());
  }
  function playerCanUseTile(area,tile) {
    return tile?.npcFurnitureCollider===true&&!!tile.playerFurnitureTileOwners?.length
      &&tile.playerFurnitureTileOwners.every(id=>id!=null&&hasPrecisePlacement(area,id));
  }
  function ownsPlacement(area,root) {
    const id=root?.userData?.furnitureRelationship?.id; // Avoid rescanning old decorative object arrays for registered pieces.
    return id!=null&&playerEntry(area,id)?.root===root;
  }
  function refreshPlayerGeometry(root) {
    const relation=root?.userData?.furnitureRelationship;
    const entry=relation&&playerEntry(relation.area,relation.id);
    if(entry&&entry.root===root){
      refreshPlayerEnvelope(entry);
      collisionAreas.delete(entry.area); // Explicit transform changes refresh both broad phases.
    }
  }
  function coarseOverlap(f,x,z,half) {
    const dx=x-f.x,dz=z-f.z,c=Math.abs(f.cos),s=Math.abs(f.sin),margin=half*(c+s);
    return Math.abs(dx*f.cos-dz*f.sin)<f.w+margin&&Math.abs(dx*f.sin+dz*f.cos)<f.d+margin
      &&Math.abs(dx)<f.w*c+f.d*s+half&&Math.abs(dz)<f.w*s+f.d*c+half;
  }
  function entryPlayerQuery(entry,x,z,half,feetY,legacyY,stamp,supportMax) {
    if(!entry.root?.parent||!solid(entry))return null;
    collisionStats.playerCandidates++;
    const bounds=stamp==null?playerBounds(entry):entry.playerBounds;
    if(!nearPlayerBounds(bounds,x,z,half))return null;
    const frame=placementFrame(entry,stamp);
    collisionStats.playerNear++;
    const shapes=preciseParts(entry,stamp);
    if(supportMax!==undefined){
      if(!shapes)return null; // Unrefined pieces retain their semantic jump support provider.
      collisionStats.playerPartTests+=shapes.length;
      const y=window.PlayerFurnitureCollision.supportAt(shapes,x,z,supportMax);
      return y==null?null:{y,kind:'furniture',id:entry.id};
    }
    if(!shapes){
      if(Number.isFinite(legacyY)&&(legacyY<frame.y||legacyY>frame.y+(entry.height||1)*Math.abs(entry.root.scale?.y||1)))return false;
      return coarseOverlap(frame,x,z,half); // Unsupported geometry retains its old collision envelope.
    }
    collisionStats.playerPartTests+=shapes.length;
    return window.PlayerFurnitureCollision.blocks(shapes,x,z,half,Number.isFinite(feetY)?feetY:frame.y);
  }
  function playerQuery(area,x,z,half,feetY,legacyY,supportMax) {
    const support=supportMax!==undefined; // Shared nearby candidate traversal, no second spatial registry.
    if(!Number.isFinite(x)||!Number.isFinite(z)||!Number.isFinite(half)||half<0)return support?null:false;
    collisionStats.playerQueries++;
    if(support)collisionStats.playerSupportQueries++;
    area=areaId(area);
    if(!areas.has(area)&&!playerOnlyAreas.has(area))return support?null:false;
    const stamp=deps?.frameId?.();
    let best=null;
    if(stamp==null){
      for(const entry of playerEntries(area)){
        if(!entry.root?.parent||!solid(entry))continue;
        const hit=entryPlayerQuery(entry,x,z,half,feetY,legacyY,stamp,supportMax);
        if(!hit)continue;
        if(!support)return true;
        if(!best||hit.y>best.y)best=hit;
      }
      return support?best:false;
    }
    const index=playerIndex(area),reach=half,visit=collisionStats.playerQueries;
    for(let c=Math.floor((x-reach)/COLLISION_CELL);c<=Math.floor((x+reach)/COLLISION_CELL);c++){
      const column=index.columns.get(c);
      if(!column)continue;
      for(let r=Math.floor((z-reach)/COLLISION_CELL);r<=Math.floor((z+reach)/COLLISION_CELL);r++){
        const bucket=column.get(r);
        if(!bucket)continue;
        for(const entry of bucket){
          if(entry.playerVisit===visit)continue;
          entry.playerVisit=visit;
          const hit=entryPlayerQuery(entry,x,z,half,feetY,legacyY,stamp,supportMax);
          if(!hit)continue;
          if(!support)return true;
          if(!best||hit.y>best.y)best=hit;
        }
      }
    }
    return support?best:false;
  }
  function blocksPlayerBox(area,x,z,half=0,feetY=null,legacyY=null) {
    return playerQuery(area,x,z,half,feetY,legacyY,undefined);
  }
  function playerSupportAt(area,x,z,maxY=Infinity) {
    return playerQuery(area,x,z,0,null,null,maxY);
  }
  function grassFootprintKeys(area) {
    const keys = new Set(); // Computed only on placement/rebuild; grass filtering restores from its existing immutable source matrices.
    for (const entry of entries(area).values()) {
      if (!entry.root?.parent || entry.record.clearGrass === false) continue;
      const f=placementFrame(entry), locale=entry.record.locale || entry.record.festivalLocale; // Locale clear space may exceed the root furniture's visible footprint.
      const w=Math.max(f.w, (Number(locale?.width)||0)/2), d=Math.max(f.d,(Number(locale?.depth)||0)/2);
      const ex=Math.abs(f.cos)*w+Math.abs(f.sin)*d, ez=Math.abs(f.sin)*w+Math.abs(f.cos)*d;
      for(let r=Math.floor(f.z-ez);r<Math.ceil(f.z+ez);r++)for(let c=Math.floor(f.x-ex);c<Math.ceil(f.x+ex);c++) {
        const dx=c+.5-f.x, dz=r+.5-f.z;
        if(Math.abs(dx*f.cos-dz*f.sin)<w+.5*(Math.abs(f.cos)+Math.abs(f.sin)) && Math.abs(dx*f.sin+dz*f.cos)<d+.5*(Math.abs(f.cos)+Math.abs(f.sin)))keys.add(`${c},${r}`);
      }
    }
    return keys;
  }
  const socialCandidates = []; // NPC-only ray pass ignores scenery, while furniture keeps its physical blockers.
  const focusCandidates = []; // Reused candidate buffer; the existing ranged targeting owner supplies the actual camera ray/slab intersection.
  const unobstructedCandidates = []; // Reused to find the first actual hit past a service table's oversized collision bounds.
  let focusStamp = null, focusArea = null, focused = null;
  let focusRay = null, focusPlayerX = NaN, focusPlayerZ = NaN; // Reticle and reach changes invalidate the frame cache on an input edge. // One consistent NPC/chair/service winner for prompt and press in the same frame.
  function focusedTarget(area) {
    if (!deps?.focusCandidates) return null;
    const stamp=deps.frameId?.();
    const ray=deps.getInteractionRay?.() || null; // Immutable live camera ray supplied by the game; tools without a ray source keep the legacy frame cache.
    const player=deps.getPlayerPosition(); // Interaction reach is measured from the player, never from the trailing camera.
    if (stamp != null && stamp === focusStamp && area === focusArea && ray === focusRay
        && player.x === focusPlayerX && player.z === focusPlayerZ
        && (!focused || (focused.kind === 'npc' ? focused.walker?.root?.visible !== false && !focused.walker?.rec?.dead && !focused.walker?.rec?.deceased && !window.NpcInteractionPolicy?.unavailableReason?.(focused.walker)
          : !!focused.entry?.root?.parent))) return focused;
    focusStamp=stamp;focusArea=area;focusRay=ray;focusPlayerX=player.x;focusPlayerZ=player.z;
    focusCandidates.length=0;socialCandidates.length=0;
    for(const entry of entries(area).values()) {
      if(!entry.root?.parent||entry.def.ruinSeatOnly)continue; // Avoid a second generic chair prompt for generated ruin seats.
      const f=placementFrame(entry);
      const puzzle = entry.root.userData?.furniturePuzzle;
      const isBurdenPlate = puzzle?.role === 'activator' && ['burdenPlate','keyStatue'].includes(puzzle.behavior);
      const reach = isBurdenPlate
        ? Math.max(.25, Number(puzzle.interactionRange) || 1.65) + Math.hypot(f.w,f.d)/2
        : 3 + Math.max(f.w,f.d);
      if(Math.hypot(f.x-player.x,f.z-player.z)>reach)continue;
      const wardrobe = window.NpcFurnitureWardrobes?.ownerForPlacement?.(area, entry.record); // Camera-targeted storage, whether authored or player-assigned.
      if(entry.def.sit || solid(entry) || wardrobe || isBurdenPlate) {
        const ex=Math.abs(f.cos)*f.w+Math.abs(f.sin)*f.d, ez=Math.abs(f.sin)*f.w+Math.abs(f.cos)*f.d;
        const box=entry.focusBox ||= {min:{},max:{}}; // Plain cached bounds avoid constructing Three.js objects during frame work.
        Object.assign(box.min,{x:f.x-ex,y:f.y,z:f.z-ez});Object.assign(box.max,{x:f.x+ex,y:f.y+(entry.height||1)*Math.abs(entry.root.scale?.y||1),z:f.z+ez});
        focusCandidates.push({kind:wardrobe?'wardrobe':isBurdenPlate?'burdenPlate':entry.def.sit?'chair':'blocker',entry,box});
      }
      const provider=services.get(entry.record.serviceId);
      if(!provider || provider.enabled?.()===false)continue;
      for(const holder of surfaceTargets(entry)) {
        const p=holder.userData.targetScratch ||= new window.THREE.Vector3(); // Attachment transforms follow a moved/rotated/scaled table.
        holder.getWorldPosition(p);
        const box=holder.userData.focusBox ||= {min:{},max:{}};
        const aim=holder.userData.surfacePlacement, half=aim.targetHalf??.23, low=p.y+(aim.targetBase??0); // Small or oversized displays size their own aim box.
        Object.assign(box.min,{x:p.x-half,y:low,z:p.z-half});Object.assign(box.max,{x:p.x+half,y:low+(aim.targetHeight??.35),z:p.z+half});
        focusCandidates.push({kind:'service',entry,holder,provider,placement:holder.userData.surfacePlacement,box});
      }
    }
    const addNpc=walker=>{
      if(!walker || window.NpcInteractionPolicy?.unavailableReason?.(walker) || walker.combatTutorialSuspended || walker.rec?.dead || walker.rec?.deceased || walker.root?.visible===false || areaId(walker.area)!==areaId(area))return;
      const p=walker.root?.position;
      if(!p || Math.hypot(p.x-player.x,p.z-player.z)>(deps.npcReach?.() || 6))return;
      const hitbox=deps.actorHitbox?.(walker); // Canonical portrait dimensions include species scale and seated body placement.
      if(hitbox)socialCandidates.push({kind:'npc',walker,hitbox});
    };
    for(const walker of deps.getWalkers?.() || [])addNpc(walker);
    const nearbyGiftWalker = deps.extraWalker?.(); // Proximity-gated tribe hunter proxy; a missed camera ray must not make a two-tile gift impossible.
    addNpc(nearbyGiftWalker);
    // Aim uses the actual (possibly raised) camera ray. Nearby NPCs keep their
    // priority; a broad table blocker must not hide a pot that its ray hits.
    const socialHit = deps.focusCandidates(socialCandidates, 40) || null; // NPC priority remains unless the physical wardrobe is visibly nearer to the camera.
    const furnitureHit = deps.focusCandidates(focusCandidates, 40) || null; // Same actual camera-ray intersections as every other world object.
    if (furnitureHit?.candidate?.kind === 'wardrobe' && (!socialHit || furnitureHit.distanceWorld < socialHit.distanceWorld)) {
      focused = furnitureHit.candidate; return focused; // Standing in front of a wardrobe cannot be overridden by an NPC farther behind it.
    }
    const socialFocus = socialHit?.candidate || null;
    if (socialFocus) { focused = socialFocus; return focused; }
    const furnitureFocus = furnitureHit?.candidate || null; // Still respects unrelated furniture blockers.
    if (furnitureFocus?.kind === 'burdenPlate') { focused = furnitureFocus; return focused; }
    const hostsDisplay = entry => focusCandidates.some(candidate => candidate.kind === 'service' && candidate.entry.record.hostId === entry.id); // e.g. a spit standing over a campfire.
    if (furnitureFocus?.kind === 'blocker' && (furnitureFocus.entry.record.serviceId || hostsDisplay(furnitureFocus.entry))) {
      unobstructedCandidates.length = 0;
      for (const candidate of focusCandidates) {
        // Only the hit table's own broad-phase blocker is ignored. An unrelated
        // obstruction inside that box still wins before any serving object behind it.
        if (candidate !== furnitureFocus) unobstructedCandidates.push(candidate);
      }
      const visible = deps.focusCandidates(unobstructedCandidates, 40)?.candidate;
      focused = visible?.kind === 'service' && (visible.entry === furnitureFocus.entry || visible.entry.record.hostId === furnitureFocus.entry.id)
        ? visible : furnitureFocus;
    } else {
      // Preserve aimed characters, chairs, storage and solid blockers; only use the
      // nearby gift proxy when the camera ray hit nothing else. No remote offers:
      // the same two-tile rule is enforced here even if a caller supplies a stale proxy.
      const p = nearbyGiftWalker?.root?.position;
      const nearbyGiftCandidate = p && Math.hypot(p.x - player.x, p.z - player.z) <= 2
        ? socialCandidates.find(candidate => candidate.walker === nearbyGiftWalker) : null; // Only candidates that passed area, visibility and actor-hitbox checks can be selected.
      focused = furnitureFocus?.kind === 'blocker' ? (nearbyGiftCandidate || furnitureFocus) : (furnitureFocus || nearbyGiftCandidate || null); // A noninteractive scenery hit must not hide a gift available to a nearby hunter; actionable furniture still wins.
    }
    return focused;
  }

  const SURFACE_PROBE_REFRESH_MS = 100; // Moving/async furniture is rechecked at most ten times per second while the player stays in one cell.
  const SURFACE_PROBE_REACH = .35, SURFACE_PROBE_CELL = .125; // Tiles: the player must be right up against the furniture.
  const surfaceProbe = { valid:false, area:null, col:null, row:null, expiresAt:0, scans:0, cacheHits:0, candidates:0 }; // One reusable camera query cache and mobile performance counters.
  let surfacePoint = null, surfaceNormal = null; // Reused world-space probe vectors; furniture transforms remain live without scene traversal.
  const surfaceView = { active:false, furnitureId:null, surfaceId:null, height:null }; // Latest copyable camera probe, also returned without frame allocations.
  function nearbySurface(area, x, z) {
    if (!window.THREE?.Vector3 || !Number.isFinite(x) || !Number.isFinite(z)) {
      surfaceProbe.valid=false; surfaceView.active=false; surfaceView.furnitureId=null; surfaceView.surfaceId=null; surfaceView.height=null; surfaceView.anyHeight=false;
      return surfaceView;
    }
    const col=Math.floor(x/SURFACE_PROBE_CELL), row=Math.floor(z/SURFACE_PROBE_CELL), key=areaId(area); // Eighth-tile cells keep camera rotation and tiny movements free cache hits.
    const now=typeof performance!=='undefined' ? performance.now() : Date.now(); // Monotonic browser clock bounds stale moved-furniture results.
    if (surfaceProbe.valid && surfaceProbe.area===key && surfaceProbe.col===col && surfaceProbe.row===row && now<surfaceProbe.expiresAt) {
      surfaceProbe.cacheHits++; return surfaceView;
    }
    surfaceProbe.valid=true; surfaceProbe.area=key; surfaceProbe.col=col; surfaceProbe.row=row; surfaceProbe.expiresAt=now+SURFACE_PROBE_REFRESH_MS; surfaceProbe.scans++;
    surfaceView.active=false; surfaceView.furnitureId=null; surfaceView.surfaceId=null; surfaceView.height=null; surfaceView.anyHeight=false;
    surfacePoint ||= new window.THREE.Vector3(); surfaceNormal ||= new window.THREE.Vector3();
    for (const entry of playerEntries(areaId(area))) {
      if (!entry.root?.parent || entry.root.visible===false) continue;
      surfaceProbe.candidates++; // Counts furniture tested only on cache misses, never on normal camera-frame hits.
      const f=placementFrame(entry); // Broad phase uses the existing placed furniture footprint and world transform.
      const dx=x-f.x, dz=z-f.z; // Distance from the player to the rotated footprint.
      if (Math.hypot(Math.max(0,Math.abs(dx*f.cos-dz*f.sin)-f.w), Math.max(0,Math.abs(dx*f.sin+dz*f.cos)-f.d))>SURFACE_PROBE_REACH) continue;
      const assist=entry.root.userData?.cameraAssistPoint; // Procedural pieces worth looking into at any height (Life Sapling bowl).
      if (assist) {
        entry.root.updateWorldMatrix?.(true,false);
        surfacePoint.copy(assist).applyMatrix4(entry.root.matrixWorld);
        surfaceView.active=true; surfaceView.anyHeight=true; surfaceView.furnitureId=entry.id; surfaceView.surfaceId=null; surfaceView.height=surfacePoint.y;
        return surfaceView;
      }
      const data=window.AuthoredFurniture?.peek?.(entry.record.key); // Cached authored data; camera probes never start loads.
      for (const surface of data?.recognizedSurfaces || []) {
        if (surface.role==='wallAttachment' || !surface.localCentroid || !surface.localNormal) continue;
        const mesh=entry.root.userData?.meshById?.get(surface.partId); // Same part-space authority used by surface item placement.
        if (!mesh || mesh.visible===false) continue;
        mesh.updateWorldMatrix?.(true,false);
        surfaceNormal.fromArray(surface.localNormal).transformDirection(mesh.matrixWorld);
        if (surfaceNormal.y<.7) continue;
        surfacePoint.fromArray(surface.localCentroid).applyMatrix4(mesh.matrixWorld);
        surfaceView.active=true; surfaceView.furnitureId=entry.id; surfaceView.surfaceId=surface.id; surfaceView.height=surfacePoint.y;
        return surfaceView;
      }
    }
    return surfaceView;
  }

  const FOOTSTEP_SURFACES = new Set(['hard','grass','gravel','snow','water']); // Only existing AudioSystem recording families are valid.
  function partFootstepSurface(part) {
    return FOOTSTEP_SURFACES.has(part?.footstepSurface) ? part.footstepSurface : 'hard';
  }

  // Sample authored walking parts on demand, not once per rendered frame.
  // Placement roots and their live transforms remain the geometry authority.
  function footstepSurfaceAt(area, x, z, feetY) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    const contactTolerance = .35; // Accounts for the actor's smoothed step-up and small surface offsets.
    const touching = y => Number.isFinite(y) && (!Number.isFinite(feetY) || Math.abs(y-feetY) <= contactTolerance);
    let highest = -Infinity, surface = null; // Select the highest contacted authored deck, not an overhead platform.
    function inspect(root) {
      if (!root?.parent || root.visible === false) return;
      for (const mesh of root.userData?.meshById?.values?.() || []) {
        const part = mesh.userData?.authoredPart; // Exact exported per-piece walkability and sound metadata.
        if (part?.walkableElevation !== true || mesh.visible === false || !mesh.geometry) continue;
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox?.();
        const b = mesh.geometry.boundingBox;
        if (!b) continue;
        mesh.updateWorldMatrix?.(true, false);
        const m = mesh.matrixWorld?.elements;
        if (!m) continue;
        const det = m[0]*m[10] - m[8]*m[2];
        if (Math.abs(det) < 1e-8) continue;
        const dx = x-m[12]-m[4]*b.max.y, dz = z-m[14]-m[6]*b.max.y;
        const lx = (dx*m[10]-dz*m[8])/det, lz = (dz*m[0]-dx*m[2])/det;
        if (lx < b.min.x || lx > b.max.x || lz < b.min.z || lz > b.max.z) continue;
        const y = m[13]+m[1]*lx+m[5]*b.max.y+m[9]*lz;
        if (touching(y) && y > highest) { highest = y; surface = partFootstepSurface(part); }
      }
    }
    for (const entry of entries(area).values()) {
      const root = entry.root;
      // Authored data is cached on the runtime root; skip furniture that has no walking parts.
      if (root?.userData?.authoredFurnitureData?.parts && !root.userData.authoredFurnitureData.parts.some(part => part.walkableElevation === true)) continue;
      inspect(root);
    }
    const elevation = window.HobunjiWalkableElevation; // Indexed supports include bridges and legacy placed furniture outside the relationship registry.
    const maxTop = Number.isFinite(feetY) ? feetY + contactTolerance : Infinity;
    for (const scope of new Set([area,areaId(area)])) {
      const support = elevation?.supportAt?.(x,z,scope,maxTop);
      if (!support || (support.kind !== 'furniture' && support.kind !== 'placed-furniture') || !support.owner?.parent) continue;
      inspect(support.owner);
      const marked = [...(support.owner.userData?.meshById?.values?.() || [])].some(mesh => mesh.userData?.authoredPart?.walkableElevation === true);
      const y = support.bounds?.topY;
      if (!marked && touching(y) && y > highest) { highest = y; surface = 'hard'; }
    }
    return surface;
  }

  function npcDistance(walker) {
    const player = deps?.getPlayerPosition?.(); // Same live player-space source as camera targeting, used to reject distant tribe gifts.
    const position = walker?.root?.position; // The visible NPC or hunter proxy's world position, in map tiles.
    if (!player || !position || areaId(walker.area) !== areaId(deps?.getArea?.())) return Infinity;
    return Math.hypot(position.x - player.x, position.z - player.z);
  }

  function invalidateFocus() { focusStamp = null; } // Public invalidation for async wardrobe registry loads and changed house assignments.

  function snapshot(area = deps?.getArea?.()) {
    return { latestChange: 'Camera lift depends only on an authored upward surface within reach of the player; looking direction and camera pitch do not affect it.',
      seatingLatestChange: 'NPCs on loaded maps require a real chair instance; named seats never fall back to another chair or a stale tile.',
      surfaceCamera:{...surfaceView,probe:{...surfaceProbe,refreshMs:SURFACE_PROBE_REFRESH_MS}}, collision:{...collisionStats,playerOnlyPlacements:playerOnlyEntries(area).size},
      socialReach:deps?.npcReach?.()||6, socialIgnoresColliders:true, area: areaId(area), focused:focused?.kind || null, focusedNpc:focused?.walker?.rec?.id || null, focusedNpcDistance:focused?.walker ? npcDistance(focused.walker) : null, seatReservations:seatClaims.size, wardrobeLocks:{...wardrobeLockDebug}, placements: [...entries(area).values()].map(entry => ({ id: entry.id, tableId: entry.record.tableId || null, serviceId: entry.record.serviceId || null, wardrobeFor: window.NpcFurnitureWardrobes?.ownerForPlacement?.(area, entry.record)?.npcId || null })) };
  }
  window.FurnitureTableSystem = { footstepSurfaceAt, nearbySurface, init, clearArea, registerPlacement, unregisterPlacement, registerPlayerPlacement, unregisterPlayerPlacement, assignTable, tableForSeat, members, findSeat, requiresLiveSeat, seatTransform, lieTransform, releaseLieSlot, registerService, aimedService, objectAt, refreshServices, invalidateFocus, snapshot, seatKey, isPlayerSeatTaken, isSeatTaken, setSeatTarget, blocksBox, blocksPlayerBox, playerSupportAt, hasPrecisePlacement, hasPreciseRoot, playerCanUseTile, ownsPlacement, refreshPlayerGeometry, grassFootprintKeys, focusedTarget, npcDistance, companionSeat, festivalDeckKeys: FESTIVAL_DECK_KEYS, isFestivalDeckKey };
})();
