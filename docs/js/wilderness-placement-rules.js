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
    if(!tile||!types||tile.water||tile.incline||tile.skipFloor||tile.mapBoundary)return false;
    // An existing excavation can remain usable; a new tomb must be intact soil.
    return (types.GRASS!=null&&tile.type===types.GRASS)
      ||(types.WEEDS!=null&&tile.type===types.WEEDS)
      ||(allowTrench&&types.TRENCH!=null&&tile.type===types.TRENCH);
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

  return Object.freeze({canPlaceBuried,inside,clearOf,blockedBuriedTiles});
});
