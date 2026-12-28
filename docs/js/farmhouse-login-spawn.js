// Every login starts inside the farmhouse.
//
// game.js's spawnPlayerAvatar calls placeInFarmhouse() once the world is
// hydrated (except for the wilderness-campfire resume and cutscene previews).
// The player is first stood on the exterior approach tile of the farmhouse
// front door, facing it, and then enterInterior(pieceId) runs, so
// the interior's saved "return" position is that doorstep: walking out lands
// the player just outside the door they logged in behind — which is also
// where DoorstepVisits (js/doorstep-visits.js) puts any waiting visitor.
(function (global) {
  'use strict';

  function parseTileKey(key) {
    const parts = String(key || '').split(',').map(Number);
    return parts.length === 2 && parts.every(Number.isFinite) ? { c: parts[0], r: parts[1] } : null;
  }

  // The starter piece's first valid entrance with a registered farm-side door.
  function frontDoor(homeId = null) {
    for (const piece of (global.HousePieces?.debugPieceFeatures?.() || [])) {
      if ((piece.homeId || null) !== homeId || (piece.stage && piece.stage !== 'built')) continue;
      for (const feature of (piece.features || [])) {
        if (feature.type !== 'entrance' || feature.invalid || !feature.hasDoorObj) continue;
        const door = parseTileKey(feature.doorTile);
        const approach = parseTileKey(feature.approachTile);
        if (door && approach) return { pieceId: piece.id, featureId: feature.id, door, approach };
      }
    }
    return null;
  }

  // Positions a visitor outside without treating the owner's house as theirs.
  function placeAtDoorstep(deps) {
    const { player, TILE } = deps || {};
    const front = frontDoor(deps?.homeId || null); // Existing entrance and approach-tile authority.
    if (!front || !player) return null;
    const tile = Number(TILE) || 1;
    player.x = (front.approach.c + 0.5) * tile;
    player.y = (front.approach.r + 0.5) * tile;
    const angle = Math.atan2(front.door.r - front.approach.r, front.door.c - front.approach.c);
    player.angle = angle;
    deps.setFacingAngle?.(angle);
    return front;
  }

  // deps: { player, TILE, enterInterior(pieceId), setFacingAngle(angle) }
  function placeInFarmhouse(deps) {
    const { player } = deps || {};
    if (!player || typeof deps.enterInterior !== 'function') return false;
    const front = placeAtDoorstep(deps);
    if (!front && deps.homeId) return false; // No automatic fallback into the owner's house.
    if (front) global.HousePieces?.recordEnteredEntrance?.(front.pieceId, front.featureId);
    return deps.enterInterior(front?.pieceId, front?.featureId) !== false;
  }

  // Stands a player who is already indoors next to their bed, facing it. The
  // double bed (a household's shared one) wins over the starter bed, any other
  // real bed, then a bedroll. With no usable bed the player stays where they are.
  // deps: { player, TILE, furniture, footprint(obj) -> {fw, fd},
  //         sameRoom(bed, c, r), canStandAt(x, y), setFacingAngle(angle) }
  function standBesideBed(deps) {
    const { player, TILE, furniture, footprint, sameRoom, canStandAt } = deps || {};
    const rank = bed => bed.key === 'doubleBed' ? 0 : bed.id === 'decor_starter_bed' ? 1 : bed.key === 'basicBed' ? 2 : 3;
    const beds = (furniture || [])
      .filter(obj => obj.area === 'interior' && ['doubleBed', 'basicBed', 'bedroll'].includes(obj.key))
      .sort((a, b) => rank(a) - rank(b));
    for (const bed of beds) {
      const { fw, fd } = footprint(bed);
      const cx = bed.col + fw / 2, cz = bed.row + fd / 2; // Bed centre in tiles.
      const spots = [];
      for (let r = bed.row - 1; r <= bed.row + fd; r++) {
        for (let c = bed.col - 1; c <= bed.col + fw; c++) {
          const offCol = c < bed.col || c >= bed.col + fw, offRow = r < bed.row || r >= bed.row + fd;
          if (offCol !== offRow) spots.push({ c, r }); // Edge neighbours only: no corners, nothing under the bed.
        }
      }
      // The chase camera sits behind the player, so prefer the spot with the most
      // room at its back; then the one closest to the bed.
      const distance = s => Math.hypot(s.c + 0.5 - cx, s.r + 0.5 - cz);
      const roomBehind = s => {
        const d = distance(s);
        let steps = 0;
        while (steps < 4 && sameRoom(bed, Math.floor(s.c + 0.5 + (s.c + 0.5 - cx) / d * (steps + 1)),
          Math.floor(s.r + 0.5 + (s.r + 0.5 - cz) / d * (steps + 1)))) steps++;
        return steps;
      };
      spots.sort((a, b) => roomBehind(b) - roomBehind(a) || distance(a) - distance(b));
      const spot = spots.find(({ c, r }) => sameRoom(bed, c, r) && canStandAt((c + 0.5) * TILE, (r + 0.5) * TILE));
      if (!spot) continue;
      player.x = (spot.c + 0.5) * TILE;
      player.y = (spot.r + 0.5) * TILE;
      const angle = Math.atan2(cz - spot.r - 0.5, cx - spot.c - 0.5);
      player.angle = angle;
      deps.setFacingAngle?.(angle);
      return true;
    }
    return false;
  }

  global.FarmhouseLoginSpawn = Object.freeze({ placeInFarmhouse, placeAtDoorstep, frontDoor, standBesideBed });
})(window);
