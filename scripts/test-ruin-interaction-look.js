'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ruin = fs.readFileSync('docs/js/dev-random-ruin-interactions.js','utf8');
const ranged = fs.readFileSync('docs/js/combat/ranged-weapons.js','utf8');
function extract(source, name, end) {
  const start = source.indexOf('  function '+name+'(');
  const stop = source.indexOf('  function '+end+'(',start+1);
  assert(start>=0 && stop>start, 'missing production function '+name);
  return source.slice(start,stop);
}
class Vector3 {
  constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}
  clone(){return new Vector3(this.x,this.y,this.z);}
  addScaledVector(v,k){for(const a of ['x','y','z'])this[a]+=v[a]*k;return this;}
  lerp(v,k){for(const a of ['x','y','z'])this[a]+=(v[a]-this[a])*k;return this;}
}
class Box3 {
  constructor(min,max){this.min=min;this.max=max;this.isBox3=true;}
  containsBox(other){return ['x','y','z'].every(a=>this.min[a]<=other.min[a]&&this.max[a]>=other.max[a]);}
}
const THREE={Vector3,Box3};
let ray=null; // Same centered interaction ray that the real slab selector consumes.
const focusCandidates=new Function('interactionAimRay','AIM_EPSILON',
  extract(ranged,'segmentHitboxInterval','actorDebugHitbox')+extract(ranged,'focusBoxCandidates','focusedHostile')+'return focusBoxCandidates;')(()=>ray,1e-8);
const ambientLine=ruin.match(/const AMBIENT_KINDS = new Set\([^\n]+/)[0];
let player=new Vector3(0,0,0), hostile=null;
const window={RangedWeapons:{focusCandidates,focusedHostile:()=>hostile}};
new Function('window',fs.readFileSync('docs/js/interaction-targeting.js','utf8'))(window);
const focusRows=new Function('window','THREE','ownerBox','placePromptAnchor','playerWorldPosition',
  ambientLine+'\nlet focusDebug=null;\n'+extract(ruin,'focusRows','placePromptAnchor')+'return focusRows;')(
  window,THREE,owner=>owner.box,()=>{},()=>player);
const object=(name,x,z)=>({name,uuid:name,box:new Box3(new Vector3(x-.25,0,z-.25),new Vector3(x+.25,2,z+.25))});
const row=(kind,x,z)=>({kind,key:kind,owner:object(kind,x,z)});
const doors=[row('transitdoor',0,2),row('v50nativetransitdoor',2,0)];
const brazier=row('ruinshafttravel',0,-2);
const checkpoint=row('ruincheckpointtravel',-2,0);
const chest=row('dungeonchest',2,2);
const exit={kind:'exit',key:'exit',owner:null,point:new Vector3(-2,0,-2)};
const rope={kind:'ropebrake',key:'ropebrake',owner:object('rope',0,0)};
const rows=[...doors,brazier,checkpoint,chest,exit,rope];
const pointAt=(x,z)=>{const len=Math.hypot(x,z);ray={origin:new Vector3(0,1,0),direction:new Vector3(x/len,0,z/len)};};
const kinds=()=>focusRows(rows).map(row=>row.kind).join(',');
assert.equal(kinds(),'ropebrake','no camera ray, no physical object interaction');
for(const [target,x,z] of [[doors[0],0,2],[doors[1],2,0],[brazier,0,-2],[checkpoint,-2,0],[chest,2,2],[exit,-2,-2]]){
  pointAt(x,z);
  assert.equal(kinds(),target.kind+',ropebrake','only the looked-at object and attached-rope controls are eligible');
}
pointAt(1,2);
assert.equal(kinds(),'ropebrake','nearby doors/braziers cannot claim off-ray inputs');
// Sanctum doors use the doorway aperture, not the larger visual group.
const returnDoor=row('sanctumreturn',0,2);
returnDoor.manualDoor=true;returnDoor.range=1.5;
returnDoor.owner.box=new Box3(new Vector3(-2,0,.5),new Vector3(2,4,2.3));
returnDoor.focusTarget=object('aperture',0,2);
const returnKinds=()=>focusRows([returnDoor,rope]).map(row=>row.kind).join(',');
player=new Vector3(0,0,1);
ray={origin:new Vector3(0,1,0),direction:new Vector3(0,0,1)};
assert.equal(returnKinds(),'sanctumreturn,ropebrake','close and aimed at actual doorway');
ray={origin:new Vector3(1,1,0),direction:new Vector3(0,0,1)};
assert.equal(returnKinds(),'ropebrake','decorative group bounds must not activate return door');
ray={origin:new Vector3(0,1,0),direction:new Vector3(0,0,1)};
player=new Vector3(0,0,0);
assert.equal(returnKinds(),'ropebrake','ray hit beyond player reach');
player=new Vector3(0,0,2.8);
assert.equal(returnKinds(),'ropebrake','camera ray crossing a doorway behind player must not activate it');
player=new Vector3(0,0,1);
hostile={distanceWorld:1.2};
assert.equal(returnKinds(),'ropebrake','enemy in front of the doorway takes precedence');
hostile={distanceWorld:3};
assert.equal(returnKinds(),'sanctumreturn,ropebrake','enemy behind doorway does not block it');
hostile=null;
// A retracted transit slab still uses the original doorway bounds.
const transit=row('transitdoor',0,2);
transit.manualDoor=true;transit.range=1.5;
transit.focusBox=transit.owner.box;
transit.owner.box=new Box3(new Vector3(-.25,3,1.75),new Vector3(.25,5,2.25));
assert.equal(focusRows([transit]).map(row=>row.kind).join(','),'transitdoor','open doorway retains its closed-slab interaction target');
// Run the production provider as well as the selector to exercise real range/floor filtering.
const providerRows=new Function('window','playerWorldPosition','controlWorldPoint','ownerBox','horizontalDistanceToOwner','LADDER_RANGE','nearestOwnerForKind',
  ruin.slice(ruin.indexOf('  const DOOR_INTERACTION_REACH'),ruin.indexOf('  const AMBIENT_KINDS'))+'return providerRows;')(
  window,()=>player,(control,owner)=>control.point || owner?.box?.min,owner=>owner.box,()=>0,1.7,()=>null);
let floor=0, pressed=0;
const control={kind:'sanctumReturn',object:returnDoor.owner,focusTarget:returnDoor.focusTarget,floorY:0,range:2.3,claimAction1:true,label:'Return to the Ruin',onPress:()=>pressed++};
window.DevRandomRuin={getInteractionControls:()=>[control],getPlayerGroundSupportY:()=>floor};
player=new Vector3(0,0,1);
let offered=providerRows(0);
assert.equal(offered.length,1,'nearby same-floor door is offered');
assert.equal(offered[0].inputAction,'action3','manual doors override legacy Action 1 claims');
assert.equal(offered[0].navigationAction,true);
assert.equal(offered[0].range,1.5,'shared cap applied to actual provider');
floor=4;
assert.equal(providerRows(0).length,0,'explicit floor gate prevents stacked-floor activation');
delete control.floorY;
assert.equal(providerRows(0).length,0,'legacy door floor inferred from stable bounds');
floor=0;player=new Vector3(0,0,-1);
assert.equal(providerRows(0).length,0,'far door is never offered');
player=new Vector3(0,0,1);
const liveClaimHandlers=new Function('inRuin','currentRows',extract(ruin,'liveClaimHandlers','syncInputClaims')+'return liveClaimHandlers;')(
  ()=>true,()=>focusRows(providerRows(0)));
const handler=liveClaimHandlers(offered[0]);
ray={origin:new Vector3(1,1,0),direction:new Vector3(0,0,1)};
handler.onPress();
assert.equal(pressed,0,'moving ray off the door before dispatch cannot exit');
ray={origin:new Vector3(0,1,0),direction:new Vector3(0,0,1)};
handler.onPress();
assert.equal(pressed,1,'valid travel claim activates door once');
// Reuse the real registration and dispatch path to press between HUD ticks.
new Function('window',fs.readFileSync('docs/js/world-action-input-claims.js','utf8'))(window);
const router = window.GameplayInputRouter;
const pressRuntime = new Function('window','currentRows','performance', `
  const INPUT_CLAIM_OWNER = 'dev-random-ruin';
  let lastRows = [], lastRowsAt = -Infinity, lastRowsSignature = '', lastAnchor = null;
  const promptAnchor = {};
  const inRuin = () => true;
  function prepareSemanticObjects() {}
  function syncWorldPopup() {}
  ${extract(ruin,'liveClaimHandlers','actionButtonsFromRows')}
  ${extract(ruin,'refreshRows','renderWorldList')}
  return {${ruin.slice(ruin.indexOf('    refreshInputClaims()'),ruin.indexOf('    getActionButtons()'))}};
`)(window,()=>focusRows(providerRows(0)),{now:()=>100});
window.DevRandomRuinInteractions = pressRuntime;
const game = fs.readFileSync('docs/game.js','utf8');
const refreshPress = new Function('window','syncAreaNavigationClaim','areaNavigationButton',
  game.slice(game.indexOf('      function refreshNavigationClaims('),game.indexOf('      function computeActionButtons('))+'return refreshNavigationClaims;')(window,()=>{},()=>null);
let ordinary = 0;
router.setClaims('ordinary',[{actionId:'action3',onPress:()=>ordinary++}]);
refreshPress();
assert.equal(router.claimFor('enterTravel').ownerId,'dev-random-ruin');
ray={origin:new Vector3(1,1,0),direction:new Vector3(0,0,1)};
for (const source of ['keyboard','controller','touch-arch']) {
  refreshPress();
  assert.equal(router.route('enterTravel','press',{source}),false);
  assert.equal(router.route('action3','press',{source}),true);
  assert.equal(router.route('action3','release',{source}),true);
}
assert.equal(ordinary,3,'looking away immediately restores Action 3 to the current claim');
assert.equal(pressed,1,'the old door no longer owns the press');
ray={origin:new Vector3(0,1,0),direction:new Vector3(0,0,1)};
refreshPress();
assert.equal(router.route('enterTravel','press',{source:'controller'}),true);
assert.equal(pressed,2,'looking back restores the live door before the next HUD tick');
ray={origin:new Vector3(1,1,0),direction:new Vector3(0,0,1)};
refreshPress();
assert.equal(router.route('enterTravel','release',{source:'controller'}),true);
assert.equal(ordinary,3,'release stays with the original press after the claim changes');
const exitControl={kind:'exit',point:{x:0,y:0,z:1},label:'Leave the Ruin',range:1.7,onPress(){}};
window.DevRandomRuin.getInteractionControls=()=>[exitControl];
const exitRows=providerRows(0);
assert.equal(exitRows[0]?.inputAction,'action3','point-only area exit appears in the third touch slot');
assert.equal(exitRows[0]?.manualDoor,false,'point-only exit does not require a physical slab');
assert.equal(exitRows[0]?.navigationAction,true);
player=new Vector3(0,2,1);
assert.equal(providerRows(0).length,0,'point-only exit cannot activate from a stacked floor');
exitControl.floorY=0;
assert.equal(providerRows(0).length,1,'explicit entrance floor uses physical support instead of decorative avatar height');
floor=4;player=new Vector3(0,0,1);
assert.equal(providerRows(0).length,0,'point-only exit rejects a different supported floor even if visual height matches');
floor=0;
delete exitControl.floorY;
player=new Vector3(0,0,1);
// A softlocked player must be able to reset even with no usable camera ray.
let localDistance=.3,resetCount=0;
const resetControl={kind:'skeeriNestReset',object:object('nest pedestal',9,9),floorY:0,range:1,
  resetDistance:()=>localDistance,available:()=>localDistance<=1,inputAction:'itemAction2',onPress:()=>resetCount++};
window.DevRandomRuin.getInteractionControls=()=>[resetControl,exitControl];
ray=null;
const recovery=focusRows(providerRows(0));
assert.equal(recovery.map(r=>r.kind).join(','),'skeerinestreset','local reset works without focus, while exit remains aimed');
assert.equal(recovery[0].inputAction,'itemAction2');
const resetHandler=liveClaimHandlers(recovery[0]);resetHandler.onPress();assert.equal(resetCount,1);
localDistance=2;resetHandler.onPress();assert.equal(resetCount,1,'stale reset fails outside local reach');
localDistance=.3;floor=4;assert.equal(focusRows(providerRows(0)).length,0,'other story cannot offer recovery');
floor=0;window.DevRandomRuin.getInteractionControls=()=>[resetControl];
delete window.RangedWeapons;
assert.equal(focusRows(providerRows(0))[0]?.kind,'skeerinestreset','escape does not require the ray API');
assert.equal(kinds(),'ropebrake','missing focus API must fail closed, not fall back to proximity');
console.log('Ruin manual interaction camera-ray selection: PASS');
