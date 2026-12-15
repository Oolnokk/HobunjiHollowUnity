(() => {
  'use strict';
  // Grid fallback for the camera boom and radial clearance ring.
  // Render mesh collision remains separate; WorldCollision owns the math.
  let deps = null;
  function init(injectedDeps) { deps = injectedDeps; }
  function distance(fromX, fromY, fromZ, toX, toY, toZ, structuralOnly = false) {
    if (![fromX,fromY,fromZ,toX,toY,toZ].every(Number.isFinite)) return null;
    const area = deps?.getCurrentArea?.(); // Active grid authority.
    const grid = deps?.npcGridForArea?.(area) || null;
    if (!grid) return null;
    const dx=toX-fromX,dy=toY-fromY,dz=toZ-fromZ; // Boom displacement.
    const len=Math.hypot(dx,dy,dz),flat=Math.hypot(dx,dz); // Convert parametric hits to distance.
    if (flat<0.025||len<0.025) return null;
    const math=window.WorldCollision; // Shared DDA and height interval.
    const t=math.gridSegmentFirst(fromX,fromZ,toX,toZ,(c,r,enter,exit)=>{
      const tile=grid[r]?.[c];
      // Radial gameplay ignores furniture footprints; full probes retain
      // NPC walkability, including authored furniture and closed doors.
      const blocked=structuralOnly
        ? !tile||(deps.isSolid(tile.type)&&!tile.npcFurnitureCollider)
        : !deps.isNpcTileWalkable(area,c,r);
      if(!blocked)return null;
      const floor=area==='interior'?0:tile?deps.tileSurfaceYInArea(tile,area):0;
      const roof=floor+(area==='interior'?deps.interiorWallHeight():tile?.npcFurnitureCollider?1.45:deps.isBuildingArea(area)?2.6:1.6);
      return math.heightBandEntry(fromY,dy,floor-0.04,roof,enter,exit);
    });
    return t==null?null:len*t;
  }
  window.CameraTileCollision={init,distance};
})();
