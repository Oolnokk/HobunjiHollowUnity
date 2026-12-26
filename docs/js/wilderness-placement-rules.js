// Shared wilderness placement constraints. Generation and save owners keep their own
// RNG streams, occupancy sources, and persistence; terrain policy belongs here.
(function(root,factory){
  'use strict';
  const api=factory();
  if(typeof module==='object' && module.exports) module.exports=api;
  else root.WildernessPlacementRules=api;
})(typeof window!=='undefined'?window:globalThis,function(){
  'use strict';

  function canPlaceBuried(tile,types,allowTrench=false){
    if(!tile||!types||tile.water||tile.incline||tile.skipFloor||tile.mapBoundary||tile.crop)return false;
    // An existing excavation can remain usable; a new tomb must be intact soil.
    return (types.GRASS!=null&&tile.type===types.GRASS)
      ||(types.WEEDS!=null&&tile.type===types.WEEDS)
      ||(allowTrench&&types.TRENCH!=null&&tile.type===types.TRENCH);
  }

  function canKeepBuried(tile,types){
    if(!tile||!types||tile.incline||tile.skipFloor||tile.mapBoundary||tile.crop)return false;
    // Exposed trenches remain interactable even when rainwater collects in them.
    if(types.TRENCH!=null&&tile.type===types.TRENCH)return true;
    // The actual shovel action permits worked but unplanted soil as well.
    if(!tile.water&&((types.TILLED!=null&&tile.type===types.TILLED)||(types.RAISED!=null&&tile.type===types.RAISED)))return true;
    return canPlaceBuried(tile,types);
  }

  // Locales are placed biggest first, each as far as it can get from those
  // already down, so the large ones claim room before small ones fill in.
  const footprintSize=locale=>Object.keys(locale?.tiles||{}).length;
  const biggestFirst=(a,b)=>footprintSize(b)-footprintSize(a)||String(a.id).localeCompare(String(b.id));
  // Open ground between a rectangle and the nearest of `boxes` (Infinity with none).
  function gapToNearest(rect,boxes){
    let best=Infinity;
    for(const box of boxes||[])best=Math.min(best,Math.hypot(Math.max(0,box.x-(rect.x+rect.w),rect.x-(box.x+box.w)),
      Math.max(0,box.y-(rect.y+rect.h),rect.y-(box.y+box.h))));
    return best;
  }

  function inside(col,row,cols,rows,margin=0){
    return Number.isInteger(col)&&Number.isInteger(row)
      &&col>=margin&&row>=margin&&col<cols-margin&&row<rows-margin;
  }

  function clearOf(col,row,points,distance){
    const squared=distance*distance; // Compare squared distances during candidate scans, not square roots.
    return !points.some(point=>{
      const dx=point.col-col,dy=point.row-row;
      return dx*dx+dy*dy<squared;
    });
  }

  function blockedBuriedTiles(zone,types,allowTrench=false){
    const blocked=[]; // Feed the shared empty-tile picker its exclusions once per scatter or repair.
    const grid=zone?.grid;
    for(let row=0;row<(grid?.length||0);row++){
      const line=grid[row];
      for(let col=0;col<(line?.length||0);col++){
        if(!canPlaceBuried(line[col],types,allowTrench))blocked.push({col,row});
      }
    }
    return blocked;
  }

  // Source-grid rules: structures, fixed locales, dens, vegetation and resources
  // all use this before their individual habitat/spacing filters. Exceptions
  // deliberately remain opt-in (e.g. cliff-backed entrances).
  function sourceTileAllowed(tile,options=NO_EXCEPTIONS){
    return !!(tile
      && (options.allowWater||!tile.water)
      && (options.allowPath||!tile.path)
      && (options.allowRamp||!tile.ramp)
      && (options.allowInvisiblePath||!tile.invisiblePath)
      && (options.allowCliffSkirt||!tile.cliffSkirt||tile.ramp||tile.waterfall)
      && (options.allowBorderEscarpment||!tile.borderEscarpment||tile.ramp||tile.navRamp)
      && (options.allowBorderEscarpment||!tile.distantBoundaryLandscape)
      && (options.allowPlateauRing||!tile.plateauRing||tile.ramp)
      && (options.allowDesignReserve||!tile.designReserve)
      && (options.allowOccupied||!tile.occupiedBy));
  }

  const NO_EXCEPTIONS=Object.freeze({}); // Shared default for high-volume footprint scans.
  function sourceAreaFree(tileAt,x,y,w=1,h=1,options=NO_EXCEPTIONS){
    for(let row=y;row<y+h;row++)for(let col=x;col<x+w;col++){
      if(!sourceTileAllowed(tileAt(col,row),options))return false;
    }
    return true;
  }

  function footprintBBox(locale){
    let minC=Infinity,minR=Infinity,maxC=-Infinity,maxR=-Infinity;
    for(const key of Object.keys(locale.tiles||{})){
      const [c,r]=key.split(',').map(Number);
      if(!Number.isFinite(c)||!Number.isFinite(r))continue;
      if(c<minC)minC=c;if(c>maxC)maxC=c;
      if(r<minR)minR=r;if(r>maxR)maxR=r;
    }
    return Number.isFinite(minC)?{minC,minR,w:maxC-minC+1,h:maxR-minR+1}:null;
  }

  function rectsOverlap(a,b,margin=0){
    return a.x-margin<b.x+b.w&&a.x+a.w+margin>b.x
      &&a.y-margin<b.y+b.h&&a.y+a.h+margin>b.y;
  }

  function copseTerrainAllowed(tile){
    // Preserve the generator's separate cliff-shadow/forest density rules.
    return !!tile&&!tile.water&&!tile.river&&!tile.path&&!tile.ramp
      &&!tile.cliffSkirt&&!tile.waterfall&&!tile.occupiedBy;
  }

  function temporaryTerrainAllowed(tile){
    // Camps may clear known removable clutter, but cannot paint over routes.
    return !!tile&&!tile.water&&!tile.path&&!tile.ramp&&!tile.waterfall
      &&!tile.invisiblePath&&!tile.borderEscarpment&&!tile.mapBoundary;
  }

  function temporaryOccupantAllowed(object,clearableTypes){
    return !!object&&!object.localeMeta&&clearableTypes.has(object.type);
  }

  function denBoundary(tile){
    return !!(tile?.borderEscarpment||tile?.distantBoundaryLandscape);
  }

  function denCliffFootprintAllowed(tile){
    return !!tile&&!tile.water&&!tile.ramp&&!tile.occupiedBy&&!tile.designReserve&&!denBoundary(tile);
  }

  function denCliffApproachAllowed(tile){
    return !!tile&&!tile.water&&!tile.ramp&&!tile.occupiedBy
      &&!denBoundary(tile)&&!(tile.cliffSkirt&&!tile.waterfall)&&!tile.plateauRing;
  }

  function runtimeDenTerrainAllowed(tile){
    return !!tile&&String(tile.type||'').toLowerCase()==='grass'
      &&!tile.mapBoundary&&!tile.generatedObjectId&&!tile.generatedObjectType
      &&!tile.water&&!tile.waterfall&&!tile.incline&&!tile.ramp&&!tile.path
      &&!tile.invisiblePath&&!tile.bridge&&!tile.navBridge;
  }

  function denConnectivityAllowed(tile){
    const type=String(tile?.type||'').toLowerCase();
    // Connectivity may include water; the den footprint itself cannot.
    return !!tile&&type!=='rock'&&type!=='shrub'&&!tile.incline&&!tile.mapBoundary&&!tile._banditTentCollisionId;
  }

  const WATERWAY_TYPES=new Set(['river','stream','waterfall']); // Exported workspace terrain vocabulary.
  function waterwayKind(tile){
    return WATERWAY_TYPES.has(tile?.type)?tile.type:null;
  }

  function canCoverExportedTerrain(localType,hostTile){
    if(!hostTile)return false;
    const hostType=hostTile.type||'grass';
    return !(hostType==='ramp'&&localType!=='ramp')
      &&!(WATERWAY_TYPES.has(hostType)&&!WATERWAY_TYPES.has(localType))
      &&!(hostType==='path'&&localType!=='path');
  }

  function flatScatterAllowed(tile,types,isSolid){
    // The shared runtime empty-tile picker intentionally permits roads and
    // trenches; callers opt into more restrictive policies when required.
    return !!tile&&!tile.water&&!tile.incline&&tile.type!==types.RAMP&&!isSolid(tile.type);
  }

  // Authored layout enumeration belongs to one owner. Profiles keep the
  // established distinctions: scatter may use clear locale ground/paths,
  // whereas camps must reserve whole locales and their travel infrastructure.
  function visitAuthoredReservations(layout,mark,profile='scatter',footprints){
    if(!layout)return;
    if(profile!=='scatter'&&profile!=='banditCamp'&&profile!=='tribalCamp')throw new Error('Unknown placement profile: '+profile);
    const camp=profile!=='scatter'; // Camp views retain their own terrain/object bookkeeping.
    for(const b of layout.buildings||[])mark(b.gridX||0,b.gridZ||0,b.footprintW??b.w??1,b.footprintD??b.h??1);
    // Older tribal exports use caveAnchors instead of dens. Preserve their
    // existing alias precedence rather than changing seeded camp placement.
    const dens=profile==='tribalCamp'?(layout.caveAnchors||layout.dens||[]):(layout.dens||[]);
    for(const d of dens)mark(d.x,d.y,d.w||1,d.h||1);
    for(const d of layout.decor||[])mark(d.col,d.row,1,1);
    for(const f of layout.furniture||[])mark(f.col,f.row,1,1);
    if(camp){
      for(const tr of layout.transitions||[])mark(tr.col,tr.row,1,1);
      for(const t of layout.rootTotems||[])mark(t.x??t.col,t.y??t.row,t.w||1,t.h||1);
      for(const inst of layout.localeInstances||[]){
        const boxes=footprints?.localePlacementBoxes?.(inst)||(inst.objects||[]);
        for(const box of boxes)mark(box.x,box.y,box.w||1,box.h||1);
      }
    }else{
      for(const f of layout.wildernessFoliageFurniture||[])mark(f.col,f.row,f.footprintW||1,f.footprintD||1);
    }
  }

  // A rectangle reserves every tile with positive area overlap. Keep clipping,
  // validation and rounding identical for bit masks and camp object grids.
  function reservationTileBounds(cols,rows,x,y,w=1,h=1){
    if(!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(w)||!Number.isFinite(h)||w<=0||h<=0)return null;
    const left=Math.max(0,Math.floor(x)),right=Math.min(cols,Math.ceil(x+w));
    const top=Math.max(0,Math.floor(y)),bottom=Math.min(rows,Math.ceil(y+h));
    return left<right&&top<bottom?{left,right,top,bottom}:null;
  }

  function reservationMask(cols,rows){
    const mask=new Uint8Array(cols*rows); // Allocated once per placement search.
    function mark(x,y,w=1,h=1){
      const bounds=reservationTileBounds(cols,rows,x,y,w,h); // Shared clipping/rounding.
      if(!bounds)return;
      const {left,right,top,bottom}=bounds;
      for(let r=top;r<bottom;r++)mask.fill(1,r*cols+left,r*cols+right);
    }
    return {mask,mark};
  }

  // Build immutable authored blockers in each faction's synthetic tile view.
  // Caller still owns terrain/clutter conversion, ID namespace and lifecycle;
  // no duplicate footprint list, float-index writes or physical collider.
  function stampCampAuthoredReservations(layout,tiles,objects,profile,footprints,idPrefix){
    let seq=0; // Stable existing IDs on valid integer-coordinate layouts.
    visitAuthoredReservations(layout,(x,y,w,h)=>{
      if(!Number.isFinite(x)||!Number.isFinite(y))return;
      const id=idPrefix+seq++; // Preserve enumeration sequence even for wholly off-map entries.
      const bounds=reservationTileBounds(layout.cols,layout.rows,x,y,w,h);
      if(!bounds)return;
      const {left,right,top,bottom}=bounds;
      objects.push({id,type:'unique',x:left,y:top,w:right-left,h:bottom-top,localeMeta:true});
      for(let r=top;r<bottom;r++)for(let c=left;c<right;c++)if(tiles[r]?.[c])tiles[r][c].occupiedBy=id;
    },profile,footprints);
  }

  // Shared point placement for berries, reagents, buried treasure and ruin
  // entrances. Callers keep their own RNG and additional reservations.
  function findFlatEmptyTiles(zone,layout,count,rng,extraOccupied,types,isSolid,footprints){
    const grid=zone?.grid;
    if(!grid)return [];
    const cols=zone.cols,rows=zone.rows;
    const {mask:occupied,mark}=reservationMask(cols,rows);
    visitAuthoredReservations(layout,mark,'scatter',footprints);
    for(const p of extraOccupied||[])mark(p.col,p.row,1,1);
    footprints?.visitPlacementReservations?.(layout,mark); // Live camp and scenery reservations, painted once.
    const candidates=[]; // Row-major collection + original seeded shuffle preserves deterministic selection.
    for(let r=1;r<rows-1;r++)for(let c=1;c<cols-1;c++){
      if(!occupied[r*cols+c]&&flatScatterAllowed(grid[r]?.[c],types,isSolid))candidates.push({col:c,row:r});
    }
    for(let i=candidates.length-1;i>0;i--){
      const j=Math.floor(rng()*(i+1));
      [candidates[i],candidates[j]]=[candidates[j],candidates[i]];
    }
    return candidates.slice(0,count);
  }

  function runtimePlacementReserved(layout,col,row,footprints){
    return !!(footprints?.isTemporaryLocaleReserved?.(layout,col,row,0)||footprints?.isSceneryReserved?.(layout,col,row));
  }

  // Used by late locale searches. A hard exclusion cannot be relaxed by the
  // camp system's retry policy (which only changes optional spacing).
  function reservedPointMask(zone,points,footprints){
    const cols=zone.cols,rows=zone.rows;
    const {mask,mark}=reservationMask(cols,rows);
    footprints?.visitPlacementReservations?.(zone,mark);
    for(const point of points||[])if(inside(point?.col,point?.row,cols,rows))mark(point.col,point.row);
    return mask;
  }

  function groundEnemyAllowed(tile){
    // Ground emergence must be dry and not a boundary; caller supplies
    // movement collision, elevation, and bare-ground rules separately.
    return !!tile&&!tile.mapBoundary&&!tile.incline&&!(tile.water>0);
  }

  function tribePointAllowed(tile,col,row,avoidPoints,minSeparation){
    // A tribe can stand on its own camp's routes; only occupied/wet cells
    // and neighboring actors fail this point-placement policy.
    return !!tile&&!tile.water&&!tile.waterfall&&!tile.occupiedBy
      &&clearOf(col,row,avoidPoints||[],minSeparation);
  }

  function tentEscapeTerrainAllowed(tile,runtimeTile,baseHeight,ownId){
    return !!tile&&!tile.water&&!tile.waterfall&&!tile.borderEscarpment&&!tile.ramp
      &&(baseHeight==null||tile.height===baseHeight)
      &&(!tile.occupiedBy||tile.occupiedBy===ownId)&&!runtimeTile?._banditTentCollisionId;
  }

  function flatFootprint(c,r,{tileAt,eligible,radius=1}){
    const t=tileAt(c,r);if(!t)return false;
    const elev=Number(t.elevTier)||0;
    for(let dr=-radius;dr<=radius;dr++)for(let dc=-radius;dc<=radius;dc++){
      const v=tileAt(c+dc,r+dr);if(!v||!eligible(c+dc,r+dr)||(Number(v.elevTier)||0)!==elev)return false;
    }
    return true;
  }

  return Object.freeze({canPlaceBuried,canKeepBuried,inside,clearOf,blockedBuriedTiles,
    sourceTileAllowed,sourceAreaFree,footprintBBox,footprintSize,biggestFirst,gapToNearest,rectsOverlap,copseTerrainAllowed,
    temporaryTerrainAllowed,temporaryOccupantAllowed,denBoundary,denCliffFootprintAllowed,
    denCliffApproachAllowed,runtimeDenTerrainAllowed,denConnectivityAllowed,waterwayKind,
    canCoverExportedTerrain,flatScatterAllowed,visitAuthoredReservations,stampCampAuthoredReservations,findFlatEmptyTiles,runtimePlacementReserved,reservedPointMask,groundEnemyAllowed,tribePointAllowed,tentEscapeTerrainAllowed,flatFootprint});
});
