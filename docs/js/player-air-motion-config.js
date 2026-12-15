// Shared unbuffed player air-motion parameters and optional future buff multipliers.
// Geometry generators must read BASE only; gameplay reads effective values.
(function(root,factory){
  const api=factory(root);
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.PlayerAirMotionConfig=api;
})(typeof self!=='undefined'?self:globalThis,function(root){
  'use strict';
  const BASE=Object.freeze({
    jumpLaunchSpeed:6.25/Math.SQRT2,
    jumpGravity:11.8,
    moveSpeedPixelsPerSecond:238, // Actual unbuffed game.js MOVE_SPEED; gameplay's getBaseMoveSpeedTiles reads this speed in world tiles.
    tilePixels:55, // game.js tile size; keep the conversion unmodified by potions, terrain or species.
    get airTilesPerSecond(){return this.moveSpeedPixelsPerSecond/this.tilePixels;}, // Single base source: editing either global movement constant also resizes generated rope rooms.
    groundTilesPerSecond:2.6, // Existing slower supported-surface walk fallback, not rope-flight steering.
    ropeSteerFactor:0.6,
  }); // Authoritative base player jump and rope-flight steering values.
  const multipliers={jumpHeight:1,slowFall:1}; // Future food/potions may change these; procedural rooms must never read them.
  const bounded=(value,fallback)=>Number.isFinite(Number(value))?Math.max(.05,Number(value)):fallback;
  const jumpLaunchSpeed=()=>BASE.jumpLaunchSpeed*Math.sqrt(bounded(multipliers.jumpHeight,1));
  const gravityMultiplier=()=>bounded(multipliers.slowFall,1);
  // Native committed endpoint of this actor, not a walking-speed or species estimate.
  // Presentation hint only: caller owns scratch; collision remains authoritative.
  function remainingLungePath(actor,tileSize,out){
    if(!actor?.lunging||!out||!(tileSize>0)||!Number.isFinite(tileSize))return false;
    // A curved or wind-assisted path cannot be certified by the straight native endpoint.
    // Keep the ordinary nearest-request ordering rather than falsely prioritizing a chunk.
    if(actor._windLungeIntegrated || root.ResourceSystem?.hasWindblown?.(actor) || root.FeyIllusions?.hasRuntime?.(actor))return false;
    const {x,y,lungeStartX,lungeStartY,lungeDirX,lungeDirY,lungeDistancePx,lungeT}=actor;
    if(!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(lungeStartX)||!Number.isFinite(lungeStartY)||
       !Number.isFinite(lungeDirX)||!Number.isFinite(lungeDirY)||!Number.isFinite(lungeDistancePx)||
       !(lungeDistancePx>0)||!Number.isFinite(lungeT)||!(lungeT>0))return false;
    const endX=lungeStartX+lungeDirX*lungeDistancePx,endZ=lungeStartY+lungeDirY*lungeDistancePx; // Effective committed horizontal endpoint.
    if(!Number.isFinite(endX)||!Number.isFinite(endZ)||!((endX-x)*lungeDirX+(endZ-y)*lungeDirY>0))return false;
    out.x=x/tileSize;out.z=y/tileSize;out.endX=endX/tileSize;out.endZ=endZ/tileSize;
    return Number.isFinite(out.x)&&Number.isFinite(out.z)&&Number.isFinite(out.endX)&&Number.isFinite(out.endZ);
  }
  // Earliest inclusive finite segment entry into a tile-space AABB; Infinity on miss.
  function segmentBoxEntry(path,minX,minZ,maxX,maxZ){
    let enter=0,exit=1;
    const dx=path.endX-path.x,dz=path.endZ-path.z;
    if(dx===0){if(path.x<minX||path.x>maxX)return Infinity;}
    else{const a=(minX-path.x)/dx,b=(maxX-path.x)/dx;enter=Math.max(enter,Math.min(a,b));exit=Math.min(exit,Math.max(a,b));}
    if(dz===0){if(path.z<minZ||path.z>maxZ)return Infinity;}
    else{const a=(minZ-path.z)/dz,b=(maxZ-path.z)/dz;enter=Math.max(enter,Math.min(a,b));exit=Math.min(exit,Math.max(a,b));}
    return enter<=exit?enter:Infinity;
  }
  return Object.freeze({BASE,multipliers,jumpLaunchSpeed,gravityMultiplier,remainingLungePath,segmentBoxEntry});
});
