// Node-only regression for Shattercask placement, both attack paths,
// rubble drops and reload persistence; no DOM, WebGL or browser required.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname,'..');
const code = fs.readFileSync(path.join(root,'docs/js/shattercasks.js'),'utf8');
const gameCode = fs.readFileSync(path.join(root,'docs/game.js'),'utf8'); // Native action bar should read the carry provider.
const claimsCode = fs.readFileSync(path.join(root,'docs/js/world-action-input-claims.js'),'utf8'); // Exercises the production cross-device input owner.
const html = fs.readFileSync(path.join(root,'docs/index.html'),'utf8');
const ranged = fs.readFileSync(path.join(root,'docs/js/combat/ranged-weapons.js'),'utf8');
const devSpawner = fs.readFileSync(path.join(root,'docs/js/dev-spawner.js'),'utf8');
const audioConfig = fs.readFileSync(path.join(root,'docs/config/scratchbones-config.js'),'utf8'); // Real uploaded impact clips are configured through the shared object-SFX catalog.
const audioSystem = fs.readFileSync(path.join(root,'docs/js/audio-system.js'),'utf8'); // Semantic flask impacts resolve through the existing audio adapter.
const flaskRuntime = fs.readFileSync(path.join(root,'docs/js/alchemy-flasks.js'),'utf8');
const asset = JSON.parse(fs.readFileSync(path.join(root,'docs/config/furniture-authored/shattercaskBlasting.json'),'utf8'));
assert.equal(asset.parts.length,3,'two-necked furniture retains all three authored pieces');
assert(asset.parts.every(part => part.materialLighting === 'unlit' && part.materialTexture), 'Authored Shattercask textures must remain visible without Three scene lighting');
assert(asset.recognizedSurfaces.length>0,'all original surface definitions survive import');
assert(html.includes('src="js/shattercasks.js?v='),'shattercask runtime is loaded');
assert(ranged.includes('Shattercasks?.projectileHit'),'ranged projectile segment detects shattercasks');
assert(code.includes('const burdenHitFirst=!!otherHit&&(!volumeHit||otherHit.t<=volumeHit.t);') &&
  code.includes('if(burdenHitFirst)hitProjectile(otherHit);'),
  'a falling Burden only invokes another Burden impact when that target is the earliest collision, never through a nearer solid blocker');
const flaskImpactBody=flaskRuntime.slice(flaskRuntime.indexOf('  function impact(projectile,'),flaskRuntime.indexOf('  function disposeProjectile(projectile)')); // Actual common ground/cover landing handler.
const flaskCueIndex=flaskImpactBody.indexOf("emitSfx('impact'");
assert(flaskCueIndex>=0 && flaskCueIndex<flaskImpactBody.indexOf('const tile') && flaskCueIndex<flaskImpactBody.indexOf('updateLandingShadow(projectile, 1)') &&
  (flaskImpactBody.match(/emitSfx\('impact'/g)||[]).length===1,
  'flask impact dispatches one shatter cue before any splash, terrain, or presentation work');
const flaskBlastBody=code.slice(code.indexOf('  function blastFromFlask('),code.indexOf('  function triggerBurdenBlastAt(')); // Shared terrain blast adapter.
assert(flaskBlastBody.indexOf("playObjectSfxKeyAt('shattercaskBlast'")>=0 &&
  flaskBlastBody.indexOf("playObjectSfxKeyAt('shattercaskBlast'")<flaskBlastBody.indexOf('loadPersistence()'),
  'blasting flask requests its second audio layer before terrain work');
assert(audioSystem.includes("document.addEventListener('hobunji-flask-sfx'") &&
  audioSystem.includes('cueMap[detail.cue]') &&
  audioConfig.includes('"impact": "flaskImpact"') &&
  audioConfig.includes('"url": "assets/audio/sfx/sfx_flask_shatter.mp3"'),
  'throwing-flask landing reaches the newly uploaded shatter recording through the existing semantic adapter');
assert(audioConfig.includes('"url": "assets/audio/sfx/sfx_shattercask.m4a"') &&
  audioConfig.includes('"shattercaskBlast"'),
  'Shattercask detonation has its own preloaded uploaded recording');
const detonateStart=code.indexOf('  function detonate(cask,');
const detonateEnd=code.indexOf('\n  function sweepMelee',detonateStart);
const detonateBody=code.slice(detonateStart,detonateEnd);
assert(detonateBody.includes('if(!cask||cask.exploded)return false;') &&
  detonateBody.includes("playObjectSfxKey?.('shattercaskBlast')") &&
  code.includes("detonate(c,contact.kind==='ground'?'throw-impact':'throw-cover-impact')") &&
  code.includes("detonate(vase,'melee',source)") && // The player-rooted Shattercask chain can snapshot Flaskmaster without changing enemy strike ownership.
  code.includes("const handler=burden.impactHandler||BURDEN_IMPACT_HANDLERS.get(burden.kind)||burden.data?.carryable?.impactHandler;") &&
  code.includes("if(typeof handler==='function')return handler(burden,'projectile')!==false;") &&
  code.includes("return detonate(burden,'projectile',source);"),
  'one guarded detonation boundary plays the blast cue for thrown/melee hits, while projectile hits preserve generic Burden handlers and the guarded Shattercask fallback');
assert(code.includes("triggerBurdenBlastAt(cask.mapId,x,z,RADIUS*flaskmasterRadius,cask.id,attribution||killCreditAttacker,y)") &&
  code.includes("lastBlastAttribution={id:cask.id") &&
  code.includes("const flaskmasterFactor = key =>"),
  'player-provenance snapshots and Shattercask-only inheritance are exposed for mobile diagnostics');
assert.equal((detonateBody.match(/playObjectSfxKey\?\.\('shattercaskBlast'\)/g)||[]).length,1,
  'the central detonation path contains one sound request');
assert(code.includes("const explosive=burden.kind==='shattercask'||burden.kind==='flameShattercask'") &&
  code.includes("if((burden.kind==='shattercask'||burden.kind==='flameShattercask')&&!burden._backOriginalSpawnRetired)") &&
  code.includes("if(cask.kind!=='soursap'&&cask.kind!=='shattercask'&&cask.kind!=='flameShattercask')") &&
  code.includes("window.PersistentGroundFire?.ignite?.("),
  'Flame Shattercasks retain carrier-hit explosions and consumed-spawn area transfers, and use the real burning ground impact');
assert(code.includes("this.kind === 'flameShattercask' ? 'Flame Shattercask'"),
  'the physical flame charge uses a readable name in mobile carry prompts');

assert(code.includes('assets/textures/boards.png')&&code.includes('assets/textures/carved_smooth.png'),'debris uses the real body and neck textures');

assert.equal(asset.particleEmitters.filter(e=>e.enabled&&e.type==='bubbles').length,2,
  'both editor-authored bubble emitters are preserved');
const firstNeck=asset.parts.find(part=>part.id==='part_mveyqf1t_9i1bs');
const secondNeck=asset.parts.find(part=>part.id==='part_mveyvcjl_p5vm5');
const [firstBubble,secondBubble]=asset.particleEmitters;
assert.equal(firstBubble.attachedPartId,firstNeck.id,'first bubble stays attached to first neck');
assert.equal(secondBubble.attachedPartId,secondNeck.id,'second bubble tracks angled second neck instead of first');
assert(Math.abs(firstBubble.position.y-(.2256*.2106/.4576))<1e-6,
  'first emitter maintains mathematically exact normalized height after neck scaling');
const oldNeck={x:.2026,y:.4632,z:.0029,angle:-11.382,sx:.2226,sy:.4083,sz:.2698};
const oldWorld={x:-.0254+.2631,y:.6333+.0015,z:0};
const a=-oldNeck.angle*Math.PI/180,dx=oldWorld.x-oldNeck.x,dy=oldWorld.y-oldNeck.y;
const oldSecondLocal={x:dx*Math.cos(a)-dy*Math.sin(a),y:dx*Math.sin(a)+dy*Math.cos(a),z:oldWorld.z-oldNeck.z};
assert(Math.abs(secondBubble.position.x-oldSecondLocal.x*secondNeck.transform.sx/oldNeck.sx)<1e-6 &&
  Math.abs(secondBubble.position.y-oldSecondLocal.y*secondNeck.transform.sy/oldNeck.sy)<1e-6 &&
  Math.abs(secondBubble.position.z-oldSecondLocal.z*secondNeck.transform.sz/oldNeck.sz)<1e-6,
  'second emitter is reprojected from its old world point into the resized and re-angled second cup');
assert(Math.abs(secondBubble.rotation.z-(-16.559-oldNeck.angle))<1e-6,
  'second emitter preserves exact relative emission direction to the tilted neck');
for(const [e,neck] of [[firstBubble,firstNeck],[secondBubble,secondNeck]])
  assert(e.position.y>0 && e.position.y<neck.transform.sy/2 && e.size<.05 && e.radius<.07,
    'each scaled bubble emitter sits just inside the correct cup mouth with matching particle size');
assert.equal(asset.carryable.enabled,true,'Shattercasks are authored as carryable world objects');
assert(asset.carryable.billboardAnchor?.position,'carryable billboard anchor is saved');
assert(asset.carryable.handTargets?.left && asset.carryable.handTargets?.right,
  'individual authored left and right grip coordinates are saved');
const actionArcCode=fs.readFileSync(path.join(root,'docs/js/action-arc-ui.js'),'utf8');
const arcCss=fs.readFileSync(path.join(root,'docs/style.css'),'utf8');
assert(actionArcCode.includes('window.Shattercasks?.toolArchTap?.()') &&
  actionArcCode.includes('heldMode: () => deps?.getHeldMode?.() ?? null') &&
  code.includes('toolArchAction()') &&
  code.includes('syncToolArchPickup();') &&
  arcCss.includes('#toolBtn.shattercask-context'),
  'Tool Select directly picks up a facing-nearby Shattercask regardless of active equipment');
assert(!code.includes('WorldPopupText?.setInteractionPrompts') &&
  code.includes("WorldActionInputClaims?.setClaims") &&
  !code.includes("document.createElement('button')"),
  'pickup uses native interaction claims and game.js\'s single prompt pass (no competing popup owner, no standalone DOM button)');
assert(asset.carryable.hitbox.enabled&&
  ['x','y','z'].every(axis=>asset.carryable.hitbox.size[axis]>0) &&
  code.includes('worldHitbox(vase)'),
  'separately sized 3D impact hitbox is serialized and used by projectile collision');
assert(code.includes('createEmitterVisual') && code.includes('emitterVisibilityElapsed'),
  'only visible charges drive their authored particle emitters');
assert(/src="js\/procedural-furniture\.js\?v=[A-Za-z0-9_-]+"/.test(html),
  'runtime receives the editor-parity curved barrel/cup geometry');
const renderer=fs.readFileSync(path.join(root,'docs/js/procedural-furniture.js'),'utf8');
assert(renderer.includes('createAuthoredVesselGeometry(part)') && renderer.includes("part.kind === 'barrel' || part.kind === 'cup'"),
  'authored open cups and curved barrels do not fall back to closed generic cylinders');
const reticle=fs.readFileSync(path.join(root,'docs/js/combat/ranged-hud-reticle.js'),'utf8');
assert(reticle.includes('FILTER_ORANGE') && reticle.includes('wouldHitShattercask'),
  'ranged reticle has orange Shattercask interception state');
assert(ranged.includes('function wouldHitShattercask()') &&
  ranged.includes('window.Shattercasks?.projectileHit?.'),'reticle shares projectile hit prediction');
const handDriver=fs.readFileSync(path.join(root,'docs/js/procedural-hand-frame-driver.js'),'utf8');
assert(handDriver.includes("target.mode === 'authored-world'") &&
  handDriver.includes('window.Shattercasks?.heldHandTarget'),
  'existing procedural hands accept authored world-object grip targets');
const author=fs.readFileSync(path.join(root,'docs/tools/furniture-avatar-author/carryable-objects.js'),'utf8');
const authorHtml=fs.readFileSync(path.join(root,'docs/tools/furniture-avatar-author/index.html'),'utf8');
assert(authorHtml.includes('carryable-objects.js?v=') && author.includes('billboardAnchor') &&
  author.includes('handTargets') && author.includes('exportData=function'),
  'furniture author exports invisible held-item plane anchor and both editable grip points');
assert(author.includes('id="carrySelectHitbox"') &&
  author.includes('carry_hitbox_wireframe') &&
  author.includes('carryHitboxSX')&&author.includes('carryHitboxSY')&&author.includes('carryHitboxSZ'),
  'furniture editor can display, select, translate and resize the authored hitbox');
assert(code.includes("mesh.name==='npc_avatar_back_plane'") &&
  code.includes("mesh.material[1]?.name!=='npc_avatar_skinned_back_material'") &&
  code.includes('new THREE.SkinnedMesh(mesh.geometry,[hiddenFront,rearMaterial])') &&
  code.includes('overlay.bind(mesh.skeleton,mesh.bindMatrix)') &&
  code.includes('backMaterial.visible=false') &&
  code.includes('rearMaterial.depthTest=true') &&
  code.includes('setHeldRearXray(null)') &&
  code.includes('setHeldRearXray(held); // Recheck'),
  'carrying uses one back-only skinned draw (or legacy rigid back) above the vase, while respecting world depth and restoring normal portrait state');
const png=fs.readFileSync(path.join(root,'docs/js/png-plane-avatar.js'),'utf8');
assert(png.includes("skinnedPlane.name = config.name || 'npc_avatar_skinned_plane_assembly'") &&
  png.includes('new THREE.SkinnedMesh(geometry, [frontMaterial, backMaterial])'),
  'regression covers the real player neck-rig layout, not just a rigid rear mesh');
assert(code.includes('updateShatterThrow(dt)') &&
  code.includes("inputAction:'action1'") && code.includes("inputAction:'action2'") &&
  code.includes("id!=='btnAction1'&&id!=='btnAction2'") &&
  !code.includes('btnItemAction1') && !code.includes('btnItemAction2') &&
  code.includes('pointThrowFromDrag('),
  'Shattercask throw and drop use only existing Action 1/2 slots');
assert(gameCode.includes('window.Shattercasks?.actionButtons?.()') &&
  gameCode.includes("if(!worldOnly && carriedShattercaskActions)return carriedShattercaskActions.map((button,index)=>({...button,controlState:'burden',inputAction:'action'+(index+1),worldInput:null,worldInteraction:false,fixedInput:true}));") &&
  !code.includes('refreshCarriedArch'),
  'normal action-bar computation renders the carry controls without extra mobile buttons');
assert(code.includes('window.RangedWeapons?.predictThrownFlight?.') && code.includes('window.RangedWeapons.stepThrownFlight('),
  'Burdens preview and fly on the shared thrown-weapon flight');
// Socket-following itself is exercised behaviorally in the arena held-throw
// block (socket lift); only the no-fake-sweep guard stays textual.
assert(!code.includes('vase.group.position.x=0'),
  'Shattercask follows the real animated held-item socket rather than hand-authored fake YZ-only sweep');
assert(code.includes('right.x*dx-forward.x*dy') &&
  code.includes('right.z*dx-forward.z*dy') &&
  code.includes('deltaX*heading.x+deltaZ*heading.z<.4') &&
  code.includes('dx*heading.x+dz*heading.z<.5'),
  'camera-relative drag and short/steep target clamps prevent the projectile moving behind the player');
assert(code.includes('rearHeadwearXray') &&
  code.includes('CARRIED_REAR_HEAD_RENDER_ORDER') &&
  code.includes('restoreRearHeadwear()'),
  'rear headwear/head-xray has a distinct reversible render layer above the held vessel');
assert(author.includes('id="carryShowAvatar"') && author.includes('id="carryFrameHoldingPose"'),
  'Carryable mode provides visible avatar toggle and framing controls');
assert(author.includes('renderSeatPortrait(species,gender)') &&
  author.includes('species=previewSpecies, gender=previewGender') &&
  author.includes('buildSinglePlaneAvatarModel') &&
  author.includes('ProceduralHandAttachments?.attach?.'),
  'Carryable preview uses game avatar portrait and real procedural hand attachment models');
assert(author.includes('placeHandWorld?.(side,world') && author.includes('state.carryable.handTargets[side]') &&
  author.includes('previewActor.scale.setScalar'),
  'preview positions real hand rigs using authored hand targets and avatar-relative anchor scale');
assert(author.includes('syncHoldingPreview();') &&
  author.includes("activeEditorMode==='carry'?previewEnabled:keepCarrierVisible&&!editingBaby") &&
  !author.includes('state.avatar.visible=true'),
  'avatar preview is automatic in Carryable mode and optionally retained elsewhere without modifying exported avatar settings');
assert(asset.carryable.billboardAnchor.coordinateSpace==='posterior-relative' &&
  Object.values(asset.carryable.billboardAnchor.posteriorOffset).every(Number.isFinite),
  'Shattercask declares posterior-relative XYZ offset independently of mesh-space mounting point');
assert(['left','right'].every(side=>['x','y','z'].every(axis=>
  Number.isFinite(asset.carryable.handTargets[side].rotation[axis]))),
  'both grip frames export their own authored XYZ Euler rotations');
assert(code.includes('PlayerBodyTransformComposer?.getPosteriorY?.()') &&
  code.includes('return out.set(finite(origin.x),y,finite(origin.z))') && // carrierPosteriorLocal (shared with NPC carriers)
  code.includes('solveCarryMount(vase.group,carryable,isBack,posteriorLocal)') && // The player delegates to THE shared carry pose.
  code.includes('group.position.copy(posterior).add(posteriorOffset).sub(heldAnchorOffset)') &&
  code.includes('multiplyScalar(group.scale.x).applyQuaternion(group.quaternion)') &&
  !code.includes('vase.group.position.copy(holder.position)'),
  'runtime mounts relative to actual avatar posterior and applies XYZ plus item scale, never world drop position');
const composer=fs.readFileSync(path.join(root,'docs/js/player-body-transform-composer.js'),'utf8');
assert(composer.includes('getPosteriorY: () => playerPosteriorY'),
  'posterior mount uses the exact composer-owned anatomical pivot');
assert(author.includes('posteriorAnchorForModel(model') &&
  author.includes('characterPosteriorY?.(') &&
  author.includes('carry_reference_posterior') &&
  author.includes('carry_reference_attachment') &&
  author.includes('carryPosteriorZ') &&
  author.includes('babyMountWorld.copy(mountPoint).add(attachmentOffset)') &&
  author.includes('let mountPoint=previewPosterior') &&
  author.includes("const portraitRelative=!editingBaby&&isBack&&a.coordinateSpace==='portrait-relative'") &&
  author.includes('carryPortraitAnchorRow') &&
  author.includes("el('carryPosterior'+axis).disabled=id==='baby'"),
  'editor preserves independent held/back offsets in the same species-adjusted posterior frame');
assert(author.includes('state.carryable.handTargets[id].rotation') &&
  author.includes("handLocalEuler.setFromQuaternion(handAbsolute,'XYZ')") &&
  author.includes("new THREE.AxesHelper(.095)") &&
  !author.includes("new THREE.SphereGeometry(.045"),
  'each grip has a local rotation gizmo rather than an unrotatable proxy sphere');
const handAttachments=fs.readFileSync(path.join(root,'docs/js/procedural-hand-attachments.js'),'utf8');
assert(handAttachments.includes('modelCalibrationForSpecies,') &&
  author.includes('modelCalibrationForSpecies?.(previewSpecies,previewGender,modelH)') &&
  handDriver.includes("if (target.mode === 'authored-world') {") &&
  handDriver.includes('scratch.authoredQuaternion.setFromEuler(scratch.authoredEuler)'),
  'editor and gameplay use shared GLB hand calibration and zero-allocation authored rotations');

assert(authorHtml.includes('config/hand-model-profiles.js') &&
  authorHtml.includes('js/procedural-hand-attachments.js') &&
  /carryable-objects\.js\?v=[A-Za-z0-9_-]+/.test(authorHtml),
  'furniture editor loads the same hand profiles and procedural hand model loader used by gameplay');

assert(authorHtml.includes("'docs/config/furniture-authored/shattercaskBlasting.json'"),
  'Shattercask is a known repository furniture entry even before GitHub tree discovery');
assert(authorHtml.includes('RAWGITHACK_BUILD_REF') &&
  authorHtml.includes("encodeURIComponent(RAWGITHACK_BUILD_REF || 'main')"),
  'furniture catalog discovers files at the active pinned build rather than always main');
assert(authorHtml.includes('authoredProject&&$(\'replaceOnRepoImport\').checked') &&
  authorHtml.includes('loadData(data); // Retain the original geometry, emitters, surfaces, and carryable anchors/grips.'),
  'repository authored furniture imports retain complete anchor/grip metadata and emitters');


assert(html.includes('id="devSpawnShattercaskBtn"'),'dev arena has a Shattercask spawn button');
assert(devSpawner.includes("window.Shattercasks.spawnRandomInDevArena()"),'arena button dispatches to the runtime');

class Vector3 {
  constructor(x=0,y=0,z=0){this.set(x,y,z);}
  set(x,y,z){this.x=x;this.y=y;this.z=z;return this;}
  setScalar(v){return this.set(v,v,v);}
  copy(v){return this.set(v.x,v.y,v.z);}
  clone(){return new Vector3(this.x,this.y,this.z);}
  add(v){this.x+=v.x;this.y+=v.y;this.z+=v.z;return this;}
  addScaledVector(v,k){this.x+=v.x*k;this.y+=v.y*k;this.z+=v.z*k;return this;}
  multiplyScalar(v){this.x*=v;this.y*=v;this.z*=v;return this;}
  multiply(v){this.x*=v.x;this.y*=v.y;this.z*=v.z;return this;} // Used by the portrait-parent transform fixture.
  divide(v){this.x/=v.x||1;this.y/=v.y||1;this.z/=v.z||1;return this;}
  sub(v){this.x-=v.x;this.y-=v.y;this.z-=v.z;return this;}
  applyQuaternion(q){const y=Number(q?.yaw)||0,x=this.x,z=this.z;this.x=x*Math.cos(y)+z*Math.sin(y);this.z=z*Math.cos(y)-x*Math.sin(y);return this;}
  lengthSq(){return this.x*this.x+this.y*this.y+this.z*this.z;}
  length(){return Math.sqrt(this.lengthSq());}
  normalize(){return this.multiplyScalar(1/(this.length()||1));}
  crossVectors(a,b){return this.set(a.y*b.z-a.z*b.y,a.z*b.x-a.x*b.z,a.x*b.y-a.y*b.x);}
  distanceTo(v){return Math.hypot(this.x-v.x,this.y-v.y,this.z-v.z);}
}
function vector() {return new Vector3();}
class Euler {
  constructor(x=0,y=0,z=0){this.set(x,y,z);} // Exercises production carry offsets in their authored Euler order.
  set(x,y,z){this.x=x;this.y=y;this.z=z;return this;}
}
class Quaternion {
  constructor(){this.yaw=0;} // This suite needs yaw composition; the separate portrait test covers parent transforms explicitly.
  setFromEuler(e){this.yaw=e.y;return this;}
  copy(q){this.yaw=q.yaw;return this;}
  multiply(q){this.yaw+=q.yaw;return this;}
  premultiply(q){this.yaw+=q.yaw;return this;}
  invert(){this.yaw=-this.yaw;return this;}
  clone(){const q=new Quaternion();return q.copy(this);}
}
class Node {
  constructor(){
    this.children=[];this.position=vector();this.scale=new Vector3(1,1,1);
    this.rotation=vector();this.quaternion=new Quaternion();this.userData={};this.parent=null;this.isObject3D=true;
  }
  add(other){other.parent?.remove?.(other);this.children.push(other);other.parent=this;}
  remove(other){this.children=this.children.filter(child=>child!==other);other.parent=null;}
  traverse(callback){callback(this);for(const child of this.children)child.traverse(callback);}
  updateWorldMatrix(){}
  localToWorld(point){for(let node=this;node;node=node.parent)point.multiply(node.scale).applyQuaternion(node.quaternion).add(node.position);return point;}
  worldToLocal(point){
    const chain=[];for(let node=this;node;node=node.parent)chain.unshift(node);
    for(const node of chain)point.sub(node.position).applyQuaternion(node.quaternion.clone().invert()).divide(node.scale);
    return point;
  }
  getWorldPosition(target){return this.localToWorld(target.set(0,0,0));}
  getWorldScale(target){target.set(1,1,1);for(let node=this;node;node=node.parent)target.multiply(node.scale);return target;}
  getWorldQuaternion(target){
    const chain=[];for(let node=this;node;node=node.parent)chain.unshift(node);
    target.yaw=0;for(const node of chain)target.multiply(node.quaternion);return target;
  }
  getObjectByProperty(key,value){
    if(this[key]===value)return this;
    for(const child of this.children){const match=child.getObjectByProperty(key,value);if(match)return match;}
    return null;
  }
}
class Mesh extends Node {constructor(geometry,material){super();this.geometry=geometry;this.material=material;this.isMesh=true;}}
class InstancedMesh extends Mesh {constructor(geometry,material){super(geometry,material);this.instanceMatrix={};this.matrixWrites=0;}setMatrixAt(){this.matrixWrites++;}}
class Object3D extends Node {updateMatrix(){this.matrix={};}}
class Geometry {dispose(){}}
class RingGeometry extends Geometry {
  constructor(innerRadius,outerRadius,segments,radialSegments){
    super();Object.assign(this,{innerRadius,outerRadius,segments,radialSegments});
    this.heights=[0,0,0];this.samples=0;
    this.attributes={position:{count:3,getX:index=>[0,1,0][index],getY:index=>[0,0,1][index],
      setZ:(index,value)=>{this.heights[index]=value;this.samples++;}}};
  }
  computeBoundingSphere(){this.boundsUpdated=true;}
}
class Material {
  constructor(options){Object.assign(this,options);}
  clone(){return new Material({...this});}
  dispose(){}
}
class SkinnedMesh extends Mesh {
  constructor(geometry,materials){super(geometry,materials);this.isSkinnedMesh=true;this.matrix={copy(){}};this.matrixWorld={copy(){}};}
  bind(skeleton,bindMatrix){this.skeleton=skeleton;this.bindMatrix=bindMatrix;}
}
// This mock casts a ray against a small authored silhouette, not the full
// bounding volume. Production uses THREE.Mesh.raycast triangles directly.
class Raycaster {
  constructor(){this.near=0;this.far=Infinity;this.ray={origin:new Vector3(),direction:new Vector3()};}
  intersectObjects(meshes,recursive,hits){
    for(const mesh of meshes){
      const parent=mesh.parent;
      if(!mesh.geometry?.authoredMock || !parent)continue;
      const ray=this.ray,dx=ray.direction.x;
      if(Math.abs(dx)<1e-9)continue;
      const world=parent.getWorldPosition(new Vector3()); // The exact physical Burden can be parented under the player during pickup.
      const distance=(world.x+mesh.position.x-ray.origin.x)/dx;
      if(distance<this.near || distance>this.far)continue;
      const y=ray.origin.y+distance*ray.direction.y-world.y;
      const z=ray.origin.z+distance*ray.direction.z-world.z;
      // A narrow tapered neck rising to .89, and a broader rounded body.
      const inBody=y>=.04&&y<=.57&&Math.abs(z)<.26;
      const inNeck=y>.57&&y<=.88&&Math.abs(z)<.11;
      if(inBody||inNeck)hits.push({distance,object:mesh});
    }
    hits.sort((a,b)=>a.distance-b.distance);
    return hits;
  }
}
function authoredGroup() {
  const group=new Node(),mesh=new Mesh({attributes:{position:{count:3}},authoredMock:true},new Material({visible:true,depthTest:true,depthWrite:true,transparent:true,map:{},alphaTest:0,opacity:1}));
  mesh.userData.authoredPart=asset.parts[0]; // Actual Shattercask authoring marks its fully opaque model texture transparent.
  mesh.renderOrder=0; // Match THREE.Mesh's default order so post-carry restoration is asserted precisely.
  group.add(mesh);
  const decal=new Mesh({attributes:{position:{count:3}}},new Material({visible:true,transparent:true,depthTest:true,depthWrite:false})); // Real furniture decals are nested noncolliding Meshes.
  decal.renderOrder=0;decal.userData.furnitureDecal=true;mesh.add(decal);
  group.userData.meshById=new Map([['silhouette',mesh]]); // Deliberately excludes the decal, mirroring authored collision registration.
  group.userData.authoredDecalMeshes=[decal];
  return group;
}
const THREE = {Group:Node,Mesh,SkinnedMesh,InstancedMesh,Object3D,Vector3,Euler,Quaternion,Raycaster,RingGeometry,
  TetrahedronGeometry:Geometry,SphereGeometry:Geometry,CylinderGeometry:Geometry,DodecahedronGeometry:Geometry,
  MeshBasicMaterial:Material,MeshLambertMaterial:Material,DoubleSide:2,AdditiveBlending:3,
  TextureLoader:class{load(){return{dispose(){}};}}};
const stoneArt={geometry:new Geometry(),material:new Material({})}; // Verify rock piles request the shared textured stone asset.
const storage = new Map();
const localStorage = {getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value)};
async function scenario(reloading=false,coop=false,mineGround=null,flameOnly=false) {
  const area=flameOnly?'map_i_den_flame_bubbles_test':mineGround===null?'map_i_den_shattercask_test':'map_i_town_mine_f_01'; // Exercise real procedural mine placement separately from the persisted cave-wall fixture.
  const tiles=Array.from({length:12},()=>Array.from({length:12},()=>({type:'grass',surfaceY:mineGround??0})));
  tiles[3][5]={type:'rock',rockKind:'diggableRockOre',caveSeparator:true};
  tiles[3][6]={type:'tree',treeKind:'pine'};
  const scene=new Node();
  const player={x:3.5*64,y:3.5*64,angle:0,health:100};
  const inventory={},damage=[],playedSfx=[]; // Records actual audio requests from the production detonation path.
  const deferredSaves=[],pagehideCallbacks=[]; // Browser-idle and exit hooks used to verify rubble pickup persistence.
  const deps={
    TILE:64,player,inventory,TileType:{GRASS:'grass'},
    getCurrentArea:()=>area,getActiveScene:()=>scene,worldSurfaceY:(x,z)=>tiles[Math.floor(z/64)]?.[Math.floor(x/64)]?.surfaceY??0,
    hostileObjects:new Set(),getPlayerMeleeAimPitch:()=>0,
    clearVegetationInAttackCone:()=>0,
    damagePlayer:(...args)=>damage.push(args),showToast(){},
  };
  const game={
    OreRockTextures:{smallStoneArt:()=>stoneArt},
    console,THREE,localStorage,__hobunjiPlayerProfile:{worldId:coop?'regression-coop':'regression'},
    Combat:{deps,init(){},update(){},beginStagedAction(options){return options;},
      spawnMeleeTrail(){},meleeColliderVolume(){return null;}},
    GridTileAccessors:{getActiveScene:()=>scene,getActiveGrid:()=>tiles},
    CaveSiteSystem:{__test:{plansByMapId:new Map(mineGround===null?[[area,{shattercasks:[{id:'wall-charge',col:4,row:3,kind:flameOnly?'flameShattercask':'shattercask'}]}]]:[])}},
    AuthoredFurniture:{load:async()=>asset,buildGroup:authoredGroup},
    DevSpawner:{init(){}},ResourceSystem:{spendFooting(){}},
    requestIdleCallback:cb=>deferredSaves.push(cb), // Browser path defers a pile-only storage write instead of blocking pickup.
    addEventListener:(name,cb)=>{if(name==='pagehide')pagehideCallbacks.push(cb);}, // Simulate exiting after collecting rubble.
    AudioSystem:{playWeaponHitSfx(){},playObjectSfxKey(key){playedSfx.push(key);}},__farmLog(){},
  };
  game.window=game;
  vm.createContext(game);
  vm.runInContext(claimsCode,game,{filename:'world-action-input-claims.js'});
  // Co-op: the real registry + authority, wired as game.js wires them (the local damagePlayer is both the dep and the local route).
  const remoteHits=[],guestNear={x:4*64,y:4*64,health:100,areaId:area},guestFar={x:11*64,y:11*64,health:100,areaId:area},guestElsewhere={x:3.8*64,y:3.5*64,health:100,areaId:'map_elsewhere'};
  if(coop) {
    for(const file of ['actor-registry','damage-authority'])vm.runInContext(fs.readFileSync(path.join(root,'docs/js/'+file+'.js'),'utf8'),game,{filename:file+'.js'});
    game.ActorRegistry.registerPlayer(player,{playerId:'local',local:true,getArea:()=>area});
    for(const [id,guest] of [['near',guestNear],['far',guestFar],['elsewhere',guestElsewhere]])game.ActorRegistry.registerPlayer(guest,{playerId:id});
    game.DamageAuthority.init({damageLocalPlayer:deps.damagePlayer,damageCreature:()=>{},getLocalPlayer:()=>player});
    game.DamageAuthority.setRemotePlayerHandler((target,amount)=>{remoteHits.push({target,amount});return{applied:true};});
  }
  vm.runInContext(code,game,{filename:'shattercasks.js'});
  game.Combat.update(.18);
  // Furniture loading and the async spawn's continuation run on separate
  // microtask turns in Node's vm context; yield a full event-loop turn.
  await new Promise(resolve=>setImmediate(resolve));
  const casks=game.Shattercasks.debugSnapshot();
  if(flameOnly){
    assert.equal(casks.vases.length,1,'procedural fire-sconce charge spawns through the normal cave plan');
    const flame=game.Shattercasks.getBurden(casks.vases[0].id,area);
    assert.equal(flame.kind,'flameShattercask');
    assert(!flame.group.children.some(node=>node.name==='flame_shattercask_indicator'));
    vm.runInContext(fs.readFileSync(path.join(root,'docs/js/alchemy-system.js'),'utf8'),game,{filename:'alchemy-system.js'});
    const itemDefs={}; // Real provenance-free loot item definition, independent of player-brewed stacks.
    game.AlchemySystem.init({ITEM_DEFS:itemDefs,inventory:{}});
    const key=game.AlchemySystem.ensureRecipeItemDef('fireFlask',0);
    const expected=[itemDefs[key].spriteColor,itemDefs[key].spriteSecondaryColor].map(color=>'#'+color.toString(16).padStart(6,'0'));
    const effects=[]; // Count creation, ticking, culling and disposal of both mouth streams.
    game.AuthoredFurniture.createEmitterVisual=(group,record,cap)=>{
      const fx={record,cap,points:{visible:false},ticks:0,disposals:0,update(){this.ticks++;this.points.visible=true;},dispose(){this.disposals++;}};
      effects.push(fx);return fx;
    };
    game.Combat.update(.1);game.Combat.update(.1);
    assert.equal(effects.length,2);
    assert.deepEqual(effects.map(fx=>fx.record.colorA),expected);
    assert.deepEqual(effects.map(fx=>fx.record.colorB),expected);
    assert(effects.every(fx=>fx.cap===24&&fx.ticks>0));
    assert.deepEqual(Array.from(game.Shattercasks.debugSnapshot().vases[0].flameBubbleColors),expected);
    const previousX=player.x; // Move outside the existing 18-tile particle budget.
    player.x=40*64;
    game.Combat.update(.1);game.Combat.update(.1);
    assert(effects.every(fx=>!fx.points.visible),'offscreen mouth streams are hidden');
    const ticks=effects.map(fx=>fx.ticks);
    game.Combat.update(.1);game.Combat.update(.1);
    assert.deepEqual(effects.map(fx=>fx.ticks),ticks,'culled streams do not simulate');
    player.x=previousX;
    game.Combat.update(.1);game.Combat.update(.1);
    assert.equal(effects.length,2,'returning to view reuses both existing effects');
    assert(effects.every((fx,i)=>fx.points.visible&&fx.ticks>ticks[i]));
    assert(game.Shattercasks.discardBurden(flame));
    assert(effects.every(fx=>fx.disposals===1),'discard disposes both streams once');
    assert.equal(game.Shattercasks.debugSnapshot().vases.length,0);
    return;
  }
  if(mineGround!==null){
    assert.equal(casks.vases.length,1,'one real procedural mine charge');
    assert.equal(scene.children.find(node=>node.name==='shattercask_mine_charge')?.position.y,mineGround,'mine charge root follows the authoritative tile surface');
    return;
  }
  if(reloading) {
    assert.equal(casks.vases.length,0,'exploded charge must not respawn after reload');
    assert.equal(casks.rubble.length,1,'unlooted tree-stick pile persists');
    assert.strictEqual(scene.children.find(node=>node.name==='shattercask_tree_piles_instanced')?.frustumCulled,false,'restored rubble retains camera-independent visibility');
    assert.equal(tiles[3][5].type,'grass','mineable cave wall stays broken');
    assert.equal(tiles[3][6].type,'grass','felled tree stays cleared');
    return;
  }
  assert.equal(casks.vases.length,1,'the cave wall has an intact Shattercask');
  // A projectile passes through the full height of the editor-authored neck,
  // not the former narrow .37-radius / .42-height fake target.
  const neck=game.Shattercasks.projectileHit({x:3,y:0.80,z:3.5},
    {x:5.6,y:0.80,z:3.5},.08,1,area);
  assert(neck && neck.t>=0 && neck.t<=1,'projectile intercepts the visible authored neck');
  assert.equal(game.Shattercasks.projectileHit({x:3,y:1.2,z:3.5},
    {x:5.6,y:1.2,z:3.5},.03,1,area),null,
    'the space above the modeled neck is not an explosive hit target');
  assert.equal(game.Shattercasks.projectileHit({x:3,y:.80,z:3.87},
    {x:5.6,y:.80,z:3.87},.03,1,area),null,
    'the empty space beside the narrow neck is not a mesh hit');
  const limited=game.Shattercasks.projectileHit({x:3,y:.42,z:3.5},
    {x:5.6,y:.42,z:3.5},.08,.15,area);
  assert.equal(limited,null,'cover/terrain segment limits prevent hitting mesh behind them');

  // A shot from either team uses this same swept-segment intersection.
  const hit=game.Shattercasks.projectileHit({x:3,y:.42,z:3.5},{x:5.6,y:.42,z:3.5},.08,1,area);
  assert(hit&&hit.t>0&&hit.t<1,'swept projectile crosses the vase');
  const savesBeforeBlast=game.Shattercasks.debugSnapshot().performance.blastPersistenceWrites;
  assert(game.Shattercasks.hitProjectile(hit),'projectile triggers a single detonation');
  assert.equal(game.Shattercasks.debugSnapshot().performance.blastPersistenceWrites,savesBeforeBlast+1,
    'consuming the charge and clearing several tiles persist as one completed explosion snapshot');
  assert.equal(game.Shattercasks.debugSnapshot().performance.blastRubbleRebuilds,1,
    'one blast rebuilds rubble instances only after all destroyed tiles are registered');
  assert.deepEqual(playedSfx,['shattercaskBlast'],'weapon-triggered detonation plays the dedicated Shattercask cue once');
  assert.equal(damage.length,1,'player is hurt by own nearby charge');
  if(coop) {
    assert.equal(remoteHits.length,1,'exactly one guest is in the blast: the one standing in the radius');
    assert.equal(remoteHits[0].target,guestNear,'the guest in the radius is hurt through the remote-player route');
    assert(remoteHits[0].amount>=8,'with the same minimum blast damage as the host');
    assert.equal(damage.length,1,"the local player's damagePlayer is charged once, for their own hit only");
  }
  assert.equal(tiles[3][5].type,'grass','blast opens the mineable wall');
  assert.equal(tiles[3][6].type,'grass','blast cuts down the tree');
  assert.equal(game.Shattercasks.debugSnapshot().rubble.length,2,'rock and tree each create one loot pile');
  const rockBatch=scene.children.find(node=>node.name==='shattercask_rock_piles_instanced'); // Real blast path must build the textured instance batch.
  assert.equal(rockBatch.geometry,stoneArt.geometry);
  assert.equal(rockBatch.material,stoneArt.material);
  assert.strictEqual(rockBatch.frustumCulled,false,'world-positioned rock instances must not be culled by source-rock bounds');
  const treeBatch=scene.children.find(node=>node.name==='shattercask_tree_piles_instanced'); // The same source-geometry bounds issue affects other debris types.
  assert.strictEqual(treeBatch.frustumCulled,false,'world-positioned tree debris must also bypass invalid bounds');
  const drawBudget=game.Shattercasks.debugSnapshot().performance;
  assert.equal(drawBudget.activePileDrawCalls,2,'all debris uses only two instanced draw calls');
  assert.equal(drawBudget.activeDebrisInstances,8,'two piles each contain four GPU instances');
  assert.equal(drawBudget.textureBatchesCreated,1,'texture uploads and material allocation occur only once');
  player.x=5.5*64;
  assert.equal(game.Shattercasks.contextButtons({col:1,row:1}),null,'rubble the reticle is not on owns no arch slot');
  const rubbleButtons=game.Shattercasks.contextButtons({col:5,row:3});
  assert(rubbleButtons?.length===1&&rubbleButtons[0].action==='shattercask_collect'&&rubbleButtons[0].worldInteraction
    &&rubbleButtons[0].promptRoot,'aimed rubble is an ordinary arch button with a floating-prompt anchor (touch, E and controller)');
  assert.strictEqual(game.Shattercasks.contextButtons({col:5,row:3}),rubbleButtons,'per-frame arch query reuses the cached button list');
  assert(game.Shattercasks.collectAimedPile({col:5,row:3}),'rubble is looted with one interaction');
  assert(inventory.stone>=4&&inventory.stone<=5,'blast rubble pays more stone than breaking the rock by hand (2-3)');
  assert.equal(inventory.pebble,2,'stone pile also gives pebbles');
  assert.equal(game.Shattercasks.debugSnapshot().rubble.length,1,'looting does not remove the other pile');
  assert.equal(game.Shattercasks.debugSnapshot().performance.activeDebrisInstances,4,
    'looting changes only instance count, not per-tile mesh ownership');
  assert.equal(game.Shattercasks.debugSnapshot().performance.pileSaveQueued,true,
    'collecting rubble queues a save without serializing its history on the pickup frame');
  assert.equal(deferredSaves.length,1,'rubble collection uses one browser idle callback');
  const savedPileKey='hobunji.shattercasks.piles.v1:'+(coop?'regression-coop':'regression')+'|1'; // Compare persisted history before and after pagehide.
  const savedBefore=JSON.parse(storage.get(savedPileKey));
  assert.equal(Object.keys(savedBefore[area]).length,2,'storage still has both rubble drops until the deferred save flushes');
  pagehideCallbacks.forEach(cb=>cb()); // Simulated browser exit must save the newly collected rubble.
  const savedAfter=JSON.parse(storage.get(savedPileKey));
  assert.equal(Object.keys(savedAfter[area]).length,1,'pagehide flushes collected rubble before reload');
  assert.equal(game.Shattercasks.debugSnapshot().performance.pileSaveQueued,false);
  deferredSaves.shift()(); // A previously scheduled idle callback must be idempotent after the exit flush.
  assert.equal(Object.keys(JSON.parse(storage.get(savedPileKey))[area]).length,1);
  // A second blast must reuse the first blast's geometry/textures.
  const phantom=new Node();phantom.position.set(4.5,0,3.5);
  const phantomCask={id:'performance-repeat',kind:'shattercask',mapId:area,col:4,row:3,
    group:phantom,exploded:false,carried:false};
  assert(game.Shattercasks.detonate(phantomCask,'regression'));
  assert.equal(playedSfx.length,2,'each separate explosion requests one sound');
  assert.equal(game.Shattercasks.detonate(phantomCask,'duplicate-regression'),false,
    'a repeated detonation request is rejected');
  assert.equal(playedSfx.length,2,'the one-shot guard prevents duplicate explosion audio');
  assert.equal(game.Shattercasks.debugSnapshot().performance.textureBatchesCreated,1,
    'repeated explosions reuse pooled GPU source assets');
  const shardGroup=scene.children.find(node=>node.children?.filter(child=>child instanceof InstancedMesh).length===2);
  assert(shardGroup,'the live pottery effect owns two shard batches');
  const reusableMeshes=shardGroup.children.filter(child=>child instanceof InstancedMesh);
  for(let frame=0;frame<15;frame++)game.Combat.update(.1); // Fade both effects until eligible for reuse.
  assert(game.Shattercasks.debugSnapshot().performance.pooledPotteryBursts>=2,
    'retired simultaneous sprays retain separate GPU instance buffers');
  const thirdGroup=new Node();thirdGroup.position.set(4.5,0,3.5);
  const writesBeforeReuse=reusableMeshes.map(mesh=>mesh.matrixWrites);
    { // Empower Flasks reaches the player's own Shattercasks at half its flask strength; NPC strikes get none.
      const priorPerks=game.PerkSystem; game.PerkSystem={rank:(skill,id)=>skill==='alchemy'&&id==='empowerFlasks'?2:0};
      assert(game.Shattercasks.detonate({id:'empowered-cask',kind:'shattercask',mapId:area,col:4,row:3,group:new THREE.Group()},'melee',player));
      let snap=game.Shattercasks.debugSnapshot().lastBlastAttribution;
      assert(Math.abs(snap.power-1.15)<1e-9 && Math.abs(snap.radius-1.1)<1e-9,'rank 2 adds 15% strength and 10% reach');
      assert(game.Shattercasks.detonate({id:'npc-cask',kind:'shattercask',mapId:area,col:4,row:3,group:new THREE.Group()},'melee',{id:'npc'}));
      snap=game.Shattercasks.debugSnapshot().lastBlastAttribution;
      assert(snap.power===1 && snap.radius===1,'NPC strikes never inherit the player perk');
      game.PerkSystem=priorPerks;
    }
  assert(game.Shattercasks.detonate({id:'performance-reused',kind:'shattercask',mapId:area,col:4,row:3,
    group:thirdGroup,exploded:false,carried:false},'regression'));
  assert(reusableMeshes.some((mesh,index)=>mesh.matrixWrites>writesBeforeReuse[index]),
    'retired pottery particle instances reset before the reused effect is rendered');
  assert(game.Shattercasks.debugSnapshot().performance.burstPoolHits>=1,
    'another blast reuses a retired instanced mesh');
  if(coop) {
    // Use the actual shared destruction system, away from the earlier rubble fixture.
    tiles[9][9]={type:'rock',rockKind:'diggableRockOre',oreKey:'tinOre'};
    tiles[9][10]={type:'tree',treeKind:'pine'};
    tiles[10][9]={type:'rock'}; // Immutable shell.
    tiles[9][6]={type:'rock',rockKind:'diggableRockOre'}; // Outside the two-tile radius.
    tiles[8][9]={type:'rock',rockKind:'diggableRockOre',surfaceY:10}; // Same horizontal range, different elevation.
    const before=game.Shattercasks.debugSnapshot(); // Verify one save and one rubble rebuild for multiple cuts.
    const pet={id:'flask-pet',isCompanion:true,health:100,x:9.5*64,y:9.5*64,areaId:area}; // The ordinary flask query includes companions outside hostileObjects.
    const hidden={id:'hidden',isCompanion:true,_denHidden:true,health:100,x:9.5*64,y:9.5*64,areaId:area};
    const petHits=[]; deps.damageCreature=(...args)=>petHits.push(args);
    const flaskPopups=[]; // Capture the accepted extra Footing loss, not requested blast strength.
    game.ResourceSystem.spendFooting=actor=>actor===pet?3.5:0;
    game.WorldPopupText={isLocalCombatSource:actor=>actor===player,showCombatEffect:(...args)=>flaskPopups.push(args)};
    const opts={y:0,radius:2,terrainRadius:2,damage:18,minimumDamage:4,responsibleActor:player,extraTargets:[pet,pet,hidden]};
    assert.equal(game.Shattercasks.blastFromFlask('map_elsewhere',9.5,9.5,opts),0);
    assert.equal(tiles[9][9].type,'rock','off-area flasks cannot cut the active grid');
    game.Shattercasks.blastFromFlask(area,9.5,9.5,opts);
    assert.equal(petHits.length,1,'nearby companion is hit exactly once; hidden companions are ignored');
    assert.equal(petHits[0][0],pet);
    assert.equal(petHits[0][5].attacker,player,'blast keeps actual attacker, including NPCs');
    assert.equal(petHits[0][5].ranged,true,'spherical flask damage is not subject to player melee reach checks');
    assert.deepEqual(flaskPopups,[[pet,'footing',3.5,true,'flask']],'blasting flask reports actual extra Footing once per eligible target');
    assert.equal(tiles[9][9].type,'grass','blasting flask breaks mineable ore');
    assert.equal(tiles[9][10].type,'grass','blasting flask fells harvestable trees');
    assert.equal(tiles[10][9].type,'rock','immutable rock is preserved');
    assert.equal(tiles[9][6].type,'rock','terrain outside flask radius is preserved');
    assert.equal(tiles[8][9].type,'rock','terrain above the blast sphere is preserved');
    const after=game.Shattercasks.debugSnapshot();
    assert.equal(after.rubble.length,before.rubble.length+2);
    assert.equal(after.performance.blastPersistenceWrites,before.performance.blastPersistenceWrites+1);
    assert.equal(after.performance.blastRubbleRebuilds,before.performance.blastRubbleRebuilds+1);
    assert.equal(JSON.parse(storage.get(savedPileKey))[area].rock_9_9.oreKey,'tinOre','flask rubble retains persisted ore identity');
  }
  // Both physical landing paths must use the same initial shatter sound as flasks.
  for(const cause of ['throw-impact','throw-cover-impact']){
    const group=new Node();group.position.set(4.5,0,3.5);
    const charge={id:'audio-'+cause,kind:'shattercask',mapId:area,col:4,row:3,group,exploded:false,carried:false,flying:true};
    const start=playedSfx.length; // Observe only this impact, independently of earlier weapon blasts.
    assert(game.Shattercasks.detonate(charge,cause));
    assert.deepEqual(playedSfx.slice(start),['flaskImpact','shattercaskBlast'],'thrown impact plays shared shatter before the distinct blast');
    assert.equal(game.Shattercasks.detonate(charge,cause),false);
    assert.equal(playedSfx.length,start+2,'repeated contact cannot replay either sound');
  }
}
async function arenaScenario() {
  let currentArea='map_dev_arena',modelBuilds=0;
  let groundProjectionBinds=0; // Spherical previews must not bind terrain projection.
  const tiles=Array.from({length:9},()=>Array.from({length:9},()=>({type:'grass',water:0})));
  tiles[2][3]={type:'rock',rockKind:'diggableRockOre'};
  tiles[3][2]={type:'water',water:1};
  tiles[4][2]={type:'wall'};
  tiles[5][2]={type:'grass',solid:true};
  const activeScene=new Node();
  const player={x:4.5*64,y:4.5*64,angle:0,health:100,lastAttackReceivedAt:100};
  const deps={TILE:64,player,getCurrentArea:()=>currentArea,getActiveScene:()=>activeScene,
    worldSurfaceY:()=>0,hostileObjects:new Set(),showToast(){}};
  const blasts=[]; // Captures the canonical WorldEvents blast origin to check carrier-centered detonation.
  const windowListeners=[]; // Captures capture-phase pointer handlers so equipment-button taps can be dispatched.
  const game={console,THREE,localStorage,performance:{now:()=>1000},__hobunjiPlayerProfile:{worldId:'arena-regression'},
    OreRockTextures:{smallStoneArt:()=>stoneArt},
    WorldEvents:{emit:(type,detail)=>{if(type==='blast')blasts.push(detail);}},
    EnvironmentSurfaceMicroPlateau:{bindGroundProjection(mesh){groundProjectionBinds++;mesh.userData.environmentGroundProjection=true;}},
    Combat:{deps,init(){},update(){},beginStagedAction(){},spawnMeleeTrail(){}},
    GridTileAccessors:{getActiveScene:()=>activeScene,getActiveGrid:()=>tiles,
      isTownBuildingCollisionTile:(c,r)=>c===6&&r===6},
    AuthoredFurniture:{load:async()=>asset,buildGroup:()=>{modelBuilds++;return authoredGroup();}},
    addEventListener:(name,cb,capture)=>windowListeners.push({name,cb,capture}),
    DevSpawner:{init(){}},__farmLog(){}};
  game.window=game;
  vm.createContext(game);
  vm.runInContext(claimsCode,game,{filename:'world-action-input-claims.js'});
  vm.runInContext(fs.readFileSync(path.join(root,'docs/js/throw-cover-trajectory.js'),'utf8'),game,{filename:'throw-cover-trajectory.js'});
  vm.runInContext(code,game,{filename:'shattercasks.js'});
  for(let i=0;i<4;i++){
    const p=await game.Shattercasks.spawnRandomInDevArena();
    assert(p.col>0&&p.col<8&&p.row>0&&p.row<8,'spawn keeps clear of arena border');
    assert(![ 'rock','water','wall' ].includes(tiles[p.row][p.col].type),'spawn is on walkable ground');
    assert(!(p.col===2&&p.row===5),'solid tiles are excluded');
    assert(!(p.col===6&&p.row===6),'building-collision tiles are excluded');
    assert(!(p.col===4&&p.row===4),'spawn avoids standing on player');
    assert.equal(game.Shattercasks.debugSnapshot().vases.length,i+1,'one live Shattercask per click');
    assert.equal(activeScene.children.length,i+1,'real authored meshes appear in scene');
  }
  assert.equal(modelBuilds,4,'each explicit spawn creates one authored Shattercask');
  for(const vase of game.Shattercasks.activeBurdenRecords()){
    const model=vase.group.userData.meshById.values().next().value; // Grounded geometry must occlude sprites before pickup too.
    assert.equal(model.material.transparent,false);
    assert.equal(model.material.alphaTest,.1,'alpha holes survive opaque-queue drawing');
    assert.equal(model.material.depthWrite,true);
    assert.equal(model.material.depthTest,true);
    assert.equal(vase.group.userData.authoredDecalMeshes[0].material.transparent,true,'decals retain blended rendering');
  }
  // Tool Select is a pickup input even with equipment out; holding the
  // physical object replaces standard Action 1/2 with charged Throw/Drop.
  const first=game.Shattercasks.debugSnapshot().vases[0];
  player.x=(first.col+.5)*64;player.y=(first.row+.5)*64;
  let heldMode='tool';
  game.ActionArcUI={heldMode:()=>heldMode};
  assert.equal(game.Shattercasks.toolArchAction(),'pickup','faced Shattercask claims Tool Select with tool equipped');
  { // A Key Statue seated in a plinth cannot be lifted by any direct pickup path.
    const record=game.Shattercasks.getBurden(first.id,currentArea),original=record.kind;
    Object.assign(record,{kind:'keyStatue',plinthAttached:true,plinthSurfaceId:'burden-top'});
    const others=game.Shattercasks.activeBurdenRecords().filter(other=>other!==record); // Random neighbours may be in reach too.
    others.forEach(other=>{other.hanging=true;});
    assert.equal(game.Shattercasks.toolArchAction(),null,'Tool Select ignores a seated Key Statue');
    assert.equal(game.Shattercasks.pickUp(record),false,'direct pickup refuses a seated Key Statue');
    Object.assign(record,{kind:original,plinthAttached:false,plinthSurfaceId:''});
    others.forEach(other=>{other.hanging=false;});
  }
  // This game mode renders the player as ONE skinned avatar with two material
  // groups, not a separate npc_avatar_back_plane. A carry effect must isolate
  // the rear group without hiding the front or drawing through world geometry.
  const body=new Node(),portrait=new SkinnedMesh({groups:[{materialIndex:0},{materialIndex:1}]},[
    new Material({name:'npc_avatar_skinned_front_material',visible:true,depthWrite:true}),
    new Material({name:'npc_avatar_skinned_back_material',visible:true,depthTest:true,depthWrite:true})
  ]);
  portrait.name='player_skinned_plane_assembly';
  portrait.renderOrder=2; // Original front PNG draw order for held/stowed restoration checks.
  portrait.bind({bones:[]},{});
  body.position.set(player.x/64,0,player.y/64); // Mirror live game.js: the avatar root tracks the actor's tile position.
  body.add(portrait);
  const rearHeadwear=new Mesh({},new Material({depthTest:true,depthWrite:false,visible:true}));
  rearHeadwear.name='player_avatar_back_hat_xray_plane';
  rearHeadwear.renderOrder=2;
  body.add(rearHeadwear);
  game.ProceduralHandAttachments={gameDeps:{playerMesh:body}};
  assert(game.Shattercasks.toolArchTap(),'contextual tool tap picks up and stows gear');
  assert.equal(game.Shattercasks.actionButtons().map(button=>button.inputAction).join(','),'action1,action2',
    'carrying populates exactly the two standard action slots');
  assert.equal(game.WorldActionInputClaims.claimFor('action1')?.ownerId,'shattercask',
    'standard Action 1 owns the hold-to-throw input');
  assert.equal(game.WorldActionInputClaims.claimFor('action2')?.ownerId,'shattercask',
    'standard Action 2 owns drop');
  assert.equal(game.WorldActionInputClaims.claimFor('interact'),null,
    'carrying never requires the extra Interact input');
  let rearState=game.Shattercasks.debugSnapshot().rearPortraitXray;
  const heldMesh=game.Shattercasks.getBurden(first.id,currentArea).group.userData.meshById.values().next().value; // Solid model must establish depth before portrait overlays.
  assert.equal(rearState.skinnedBackOnlyPasses,0,'a held Shattercask does not create a rear portrait x-ray');
  assert.equal(rearState.rearHeadwearOverlays,0);
  assert.equal(rearState.solidShattercaskHands,true);
  assert.equal(rearState.heldPartsWithoutDepthWrite,0);
  assert.equal(heldMesh.material.depthWrite,true);
  assert.equal(heldMesh.material.depthTest,true);
  assert.equal(heldMesh.renderOrder,0);
  assert.equal(rearHeadwear.renderOrder,2);
  assert.equal(rearHeadwear.material.depthWrite,false);
  assert.equal(portrait.material[0].visible,true);
  assert.equal(portrait.material[1].visible,true);
  // Execute the production classifier: render order 1.5 silently opts a mesh
  // into a separate post-world weapon draw, overriding portrait ordering.
  const heldRenderer=fs.readFileSync(path.join(root,'docs/js/held-object-render-order.js'),'utf8');
  const isLegacyHeldPlane=vm.runInNewContext('('+heldRenderer.match(/function isLegacyHeldPlane\(object\) \{[\s\S]*?\n  \}/)[0]+')',
    {LEGACY_HELD_RENDER_ORDER:1.5});
  assert(isLegacyHeldPlane({isMesh:true,renderOrder:1.5,userData:{}}),'fixture exercises the reserved weapon replay order');
  for(const mesh of game.Shattercasks.getBurden(first.id,currentArea).group.userData.meshById.values())
    assert.equal(isLegacyHeldPlane(mesh),false,'carried physical cask stays in the world colour pass below rear portrait');
  // A late portrait rebuild must not reintroduce a rear x-ray for a solid cask.
  const rebuilt=new SkinnedMesh(portrait.geometry,[
    new Material({name:'npc_avatar_skinned_front_material',visible:true,depthWrite:true}),
    new Material({name:'npc_avatar_skinned_back_material',visible:true,depthTest:true,depthWrite:true})
  ]);
  rebuilt.name='player_rebuilt_skinned_plane_assembly';
  rebuilt.renderOrder=2; // The rebuilt avatar retains the same native front/back sort order.
  rebuilt.bind(portrait.skeleton,portrait.bindMatrix);
  body.remove(portrait);body.add(rebuilt);
  game.Combat.update(.18);
  rearState=game.Shattercasks.debugSnapshot().rearPortraitXray;
  assert.equal(rearState.skinnedBackOnlyPasses,0,'avatar rebuild cannot reintroduce the x-ray');
  assert.equal(portrait.material[1].visible,true);
  assert.equal(rebuilt.material[1].visible,true);
  assert.equal(game.Shattercasks.toolArchAction(),'pickup','held Burden claims Tool Select for the back slot');
  assert(game.Shattercasks.toolArchTap(),'tool selection stows the original Burden on the back');
  assert.equal(game.Shattercasks.debugSnapshot().held,null,'back stow frees both hands');
  assert.equal(game.Shattercasks.debugSnapshot().backCarried?.id,first.id,'back slot references the physical original Burden');
  const stowed=game.Shattercasks.getBurden(first.id,currentArea); // Confirms the original burden is attached to the current rendered portrait, not a copy.
  assert.equal(stowed.group.parent,rebuilt,'stowed charge is parented directly to the rebuilt portrait plane');
  assert.equal(game.Shattercasks.debugSnapshot().backCarryMount.portraitAttached,true);
  const stowedMesh=stowed.group.userData.meshById.values().next().value; // Solid modeled part remains in the opaque world pass.
  const stowedDecal=stowed.group.userData.authoredDecalMeshes[0]; // The noncolliding visual child must use the same face ordering as the modeled part.
  assert(!stowed.meshColliders.includes(stowedDecal),'decals are not borrowed into the hit-detection colliders');
  assert.equal(stowedMesh.renderOrder,0,'back-stowed cask uses authored depth order');
  assert.equal(stowedDecal.renderOrder,0,'decals keep their native order');
  assert.equal(stowedDecal.material.depthWrite,false,'decals keep their original depth rule');
  assert.equal(stowedMesh.material.transparent,false);
  assert.equal(stowedMesh.material.depthTest,true);
  assert.equal(stowedMesh.material.depthWrite,true,'back-stowed cask retains solid depth');
  assert.equal(rearHeadwear.renderOrder,2);
  assert.equal(rebuilt.renderOrder,2);
  assert.equal(rebuilt.material[0].visible,true);
  assert.equal(rebuilt.material[1].visible,true);
  assert.equal(game.Shattercasks.debugSnapshot().rearPortraitXray.solidShattercaskBack,true);
  assert.equal(game.Shattercasks.isStowedSortMesh(stowedMesh),false,'solid cask does not enter portrait sandwich');
  assert.equal(game.Shattercasks.hitProjectile({vase:stowed}),false,'stowed charge cannot receive an independent projectile hit');
  const beforePortraitYaw=stowed.group.getWorldPosition(new Vector3()); // A visual-only deadzone turn must reach its child.
  const authoredStowLocal=stowed.group.position.clone();
  rebuilt.quaternion.setFromEuler(new Euler(0,.8,0));
  game.Combat.update(.016);
  const afterPortraitYaw=stowed.group.getWorldPosition(new Vector3());
  assert(Math.hypot(afterPortraitYaw.x-beforePortraitYaw.x,afterPortraitYaw.z-beforePortraitYaw.z)>1e-4,
    'stowed charge follows its portrait when the deadzone changes the plane yaw');
  assert.deepEqual(stowed.group.position,authoredStowLocal,'the authored back offset is not reset against the portrait yaw');
  assert.equal(game.Shattercasks.actionButtons(),null,'normal tool actions return while a back burden is stowed');
  assert(game.Shattercasks.takeFromBack(),'the tool arch takes the back Burden into the hands');
  assert.equal(game.Shattercasks.debugSnapshot().held,first.id,'retrieval does not replace the burden with an inventory copy');
  assert.equal(game.Shattercasks.debugSnapshot().backCarried,null,'retrieval clears the back slot');
  assert.equal(rebuilt.renderOrder,2);
  assert.equal(rearHeadwear.renderOrder,2);
  assert.equal(rearHeadwear.material.depthWrite,false);
  assert.equal(stowedMesh.renderOrder,0);
  assert.equal(stowedDecal.renderOrder,0);
  assert.equal(stowedMesh.material.transparent,false);
  assert.equal(stowedMesh.material.depthWrite,true);
  assert.equal(game.Shattercasks.debugSnapshot().rearPortraitXray.solidShattercaskHands,true);
  deps.getPlayerInteractionRay=()=>({origin:{x:player.x/64-2,y:1,z:player.y/64},direction:{x:1,y:-.5,z:0}});
  assert(game.WorldActionInputClaims.dispatch('action1','press',{source:'desktop-mouse'}),
    'Action 1 press starts aiming through the shared cross-device input claim');
  const aimSnapshot=game.Shattercasks.debugSnapshot().throwAim;
  assert(aimSnapshot.target.x>player.x/64+1,
    'low camera angle can hit ground behind the player, but the Shattercask reticle stays forward');
  const ring=activeScene.children.find(node=>node.name==='throw_reticle_spherical_preview');
  assert(ring?.visible,'holding throw displays a spherical preview');
  assert.equal(ring.scale.x,game.Shattercasks.RADIUS,'preview matches actual blast radius');
  assert.equal(ring.scale.y,ring.scale.x,'vertical radius matches horizontal radius');
  assert.equal(ring.renderOrder,40);
  deps.getGroundYAtWorld=(x,z)=>.2*x-.1*z;
  game.Combat.update(.1);
  assert.equal(ring.position.y,game.Shattercasks.debugSnapshot().throwAim.target.y,'preview center follows the actual target height');
  assert.equal(game.Shattercasks.debugSnapshot().throwPreview.spherical,true,'mobile diagnostics report sphere');
  deps.getPlayerInteractionRay=()=>({origin:{x:player.x/64,y:1,z:player.y/64},direction:{x:1,y:-.1,z:0}});
  assert(game.WorldActionInputClaims.dispatch('action1','release',{source:'controller'}),
    'Action 1 release completes the original claimed aim');
  assert.equal(ring.position.x,game.Shattercasks.debugSnapshot().throwAim.target.x,
    'release preview uses the final aim point rather than the preceding polling sample');
  assert.equal(ring.visible,true,'preview remains visible through release windup');
  game.Shattercasks.cancelShatterAim();
  assert.equal(ring.visible,false,'cancel hides the preview');
  assert(game.WorldActionInputClaims.dispatch('action1','press',{source:'controller'}),
    'Action 1 can aim again after a cancelled throw');
  assert(game.WorldActionInputClaims.dispatch('action1','cancel',{source:'controller'}),
    'Action 1 cancellation returns to the same owner');
  assert.equal(game.Shattercasks.debugSnapshot().throwAim,null,'cancel leaves no ongoing aim');
  assert(game.WorldActionInputClaims.dispatch('action2','press',{source:'desktop-mouse'}),
    'standard Action 2 drops the physically carried cask');
  assert.equal(game.Shattercasks.actionButtons(),null,'normal tool/item slots return on drop');
  assert(game.WorldActionInputClaims.dispatch('action2','release',{source:'desktop-mouse'}),
    'Action 2 release stays consumed even after dropping');
  assert.equal(game.Shattercasks.debugSnapshot().held,null,'no ghost held charge remains');
  assert.equal(rebuilt.material[1].visible,true,'drop restores real skinned back PNG rendering');
  assert.equal(rebuilt.renderOrder,2,'drop restores the original front PNG render order');
  assert.equal(stowedMesh.renderOrder,0,'drop restores the furniture normal render order');
  assert.equal(stowedDecal.renderOrder,0,'drop restores the furniture decal native draw order');
  assert.equal(stowedMesh.material.depthWrite,true,'drop retains the furniture original depth-write configuration');
  assert.equal(rearHeadwear.renderOrder,2,'drop restores the native rear head render order');
  assert.equal(rearHeadwear.material.depthWrite,false,'drop restores the native headwear depth semantics');
  assert.equal(body.children.filter(node=>node.userData?.shattercaskRearOverlay).length,0,
    'drop disposes the back-only overlay and detaches its render pass');
  assert.equal(game.Shattercasks.debugSnapshot().rearPortraitXray.skinnedBackOnlyPasses,0,
    'post-drop diagnostics confirm there is no leftover overlay');
  // Held throw: holding Action 1 aims with the shared windup (burdenCarry
  // entry), an equipment-selection change mid-hold must not drop the burden
  // out of the throw, and release launches instead of putting it down.
  {
    const throwAnim={durationS:1.04,windupFrac:.49,strikeFrac:.57,holdFrac:.82,gripMode:'palm-parallel',
      poses:{neutral:{},windup:{},strike:{}}};
    game.HeldActionAnimations={throwFlask:throwAnim};
    const visualCalls=[];let refuseVisual=false,cancelVisualCalls=0;
    const socketHolder=new Node();socketHolder.position.set(0,.5,0);body.add(socketHolder);
    game.ProceduralHandAttachments.gameDeps.heldItemHolder=socketHolder; // The throw socket game.js exposes in carry deps.
    const firePointerDown=id=>{for(const listener of windowListeners.filter(entry=>entry.name==='pointerdown'))
      listener.cb({target:{closest:()=>({id})},pointerId:99,clientX:0,clientY:0,preventDefault(){},stopImmediatePropagation(){}});};
    game.RangedWeapons={
      triggerPlayerVisual(durationS,options){visualCalls.push({durationS,options});
        if(options.burdenCarry)socketHolder.position.set(0,.5,0); // Pose owner seats the socket at authored neutral on trigger.
        return refuseVisual===undefined?undefined:!refuseVisual;},
      releasePlayerHold(){},cancelPlayerHold(){cancelVisualCalls++;},playerWindupPoseProgress:()=>1,
      thrownAimDirection:()=>({x:1,y:.5,z:0}),predictThrownFlight:()=>null,
      createThrownFlight:launch=>({x:launch.origin.x,y:launch.origin.y,z:launch.origin.z,vy:1}),
      stepThrownFlight:()=>null,
    };
    let equippedWeapon='hatchet';
    deps.getEquippedWeaponKey=()=>equippedWeapon;
    const heldThrow=game.Shattercasks.registerHangingBurden({id:'held-throw-check',mapId:currentArea,scene:activeScene,group:authoredGroup(),data:asset,kind:'shattercask',hanging:false});
    assert(game.Shattercasks.pickUp(heldThrow));
    assert(game.WorldActionInputClaims.dispatch('action1','press',{source:'desktop-mouse'}),
      'holding Action 1 starts burden aim');
    assert.equal(visualCalls.length,1);
    assert.equal(visualCalls[0].options.burdenCarry,true,'burden aim requests the carry-state windup entry');
    assert.equal(visualCalls[0].options.animation,throwAnim,'authored throw animation reaches the pose owner');
    assert.equal(game.Shattercasks.debugSnapshot().throwAim.sharedPose,true,'accepted visual is reported honestly');
    equippedWeapon='crossbow'; // Selection changes during the hold (wheel/second input).
    game.Combat.update(.2);game.Combat.update(.2); // Cross the 140ms equipment poll while aiming.
    assert.equal(game.Shattercasks.debugSnapshot().held,heldThrow.id,
      'equipment poll does not drop the burden mid-aim');
    assert(game.Shattercasks.debugSnapshot().throwAim,'aim survives the equipment poll');
    assert(game.WorldActionInputClaims.dispatch('action1','release',{source:'desktop-mouse'}),
      'releasing Action 1 releases the held throw');
    game.Combat.update(.2);
    assert.equal(game.Shattercasks.debugSnapshot().held,null,'release launches the burden instead of putting it down');
    assert(game.Shattercasks.debugSnapshot().throwFlight,'launched burden is in flight');
    assert(game.Shattercasks.discardBurden(heldThrow));
    // Socket lift: the burden follows the animated socket delta from the
    // neutral captured at aim start. M2: a capture-phase equipment-button
    // tap (arch/second pointer) mid-aim must not drop it either.
    {
      const socketThrow=game.Shattercasks.registerHangingBurden({id:'held-throw-socket',mapId:currentArea,scene:activeScene,group:authoredGroup(),data:asset,kind:'shattercask',hanging:false});
      assert(game.Shattercasks.pickUp(socketThrow));
      game.Combat.update(.01);
      const carryY=socketThrow.group.position.y;
      assert(game.Shattercasks.startShatterAim());
      assert.equal(game.Shattercasks.debugSnapshot().throwAim.socketMissing,false);
      socketHolder.position.set(0,.9,0); // Windup lifts the socket .4 above neutral.
      game.Combat.update(.01);
      assert(Math.abs(socketThrow.group.position.y-(carryY+.4))<1e-6,
        `burden lifts with the throw socket (carry ${carryY}, aiming ${socketThrow.group.position.y})`);
      firePointerDown('btnWeaponSwap');
      assert.equal(game.Shattercasks.debugSnapshot().held,socketThrow.id,
        'equipment-button tap mid-aim does not drop the burden');
      assert(game.Shattercasks.debugSnapshot().throwAim,'aim survives the equipment-button tap');
      equippedWeapon='longbow'; // Absorbed by the poll during this aim...
      game.Combat.update(.2);game.Combat.update(.2);
      game.Shattercasks.cancelShatterAim();
      game.Combat.update(.2);game.Combat.update(.2); // ...and forgiven permanently after it ends.
      assert.equal(game.Shattercasks.debugSnapshot().held,socketThrow.id,
        'selection absorbed mid-aim stays forgiven after the aim ends');
      equippedWeapon='hatchet'; // A fresh change while not aiming still drops.
      game.Combat.update(.2);game.Combat.update(.2);
      assert.equal(game.Shattercasks.debugSnapshot().held,null,
        'equipment poll still drops on a selection change while not aiming');
      assert(game.Shattercasks.discardBurden(socketThrow));
    }
    // A refused visual reports sharedPose false so release uses fallback timing.
    refuseVisual=true;
    const fallbackThrow=game.Shattercasks.registerHangingBurden({id:'held-throw-fallback',mapId:currentArea,scene:activeScene,group:authoredGroup(),data:asset,kind:'looseCrate',hanging:false});
    assert(game.Shattercasks.pickUp(fallbackThrow));
    assert(game.Shattercasks.startShatterAim());
    assert.equal(game.Shattercasks.debugSnapshot().throwAim.sharedPose,false,
      'refused visual is not reported as a shared pose');
    game.Shattercasks.cancelShatterAim();
    assert.equal(game.Shattercasks.debugSnapshot().held,fallbackThrow.id,'cancel leaves the burden held');
    assert(game.WorldActionInputClaims.dispatch('action2','press',{source:'desktop-mouse'}),
      'Action 2 still drops when not aiming');
    assert.equal(game.Shattercasks.debugSnapshot().held,null);
    game.WorldActionInputClaims.dispatch('action2','release',{source:'desktop-mouse'});
    assert(game.Shattercasks.discardBurden(fallbackThrow));
    // Fallback timing: with no shared pose, release launches at the .28s
    // fallback, not at the authored strike delay and not immediately.
    {
      const timed=game.Shattercasks.registerHangingBurden({id:'held-throw-fallback-timing',mapId:currentArea,scene:activeScene,group:authoredGroup(),data:asset,kind:'looseCrate',hanging:false});
      assert(game.Shattercasks.pickUp(timed));
      assert(game.Shattercasks.startShatterAim());
      assert.equal(game.Shattercasks.debugSnapshot().throwAim.sharedPose,false);
      assert(game.Shattercasks.releaseShatterAim());
      game.Combat.update(.1);game.Combat.update(.1); // .2s < .28s fallback.
      assert.equal(game.Shattercasks.debugSnapshot().held,timed.id,
        'fallback release has not launched before .28s');
      game.Combat.update(.1); // .3s >= .28s fallback.
      assert.equal(game.Shattercasks.debugSnapshot().held,null,
        'fallback release launches at .28s');
      assert(game.Shattercasks.debugSnapshot().throwFlight);
      assert(game.Shattercasks.discardBurden(timed));
    }
    // An undefined visual result is not a shared pose either.
    refuseVisual=undefined;
    {
      const ambiguous=game.Shattercasks.registerHangingBurden({id:'held-throw-ambiguous',mapId:currentArea,scene:activeScene,group:authoredGroup(),data:asset,kind:'looseCrate',hanging:false});
      assert(game.Shattercasks.pickUp(ambiguous));
      assert(game.Shattercasks.startShatterAim());
      assert.equal(game.Shattercasks.debugSnapshot().throwAim.sharedPose,false,
        'undefined visual result is reported honestly');
      game.Shattercasks.cancelShatterAim();
      assert(game.Shattercasks.discardBurden(ambiguous));
    }
    // Socket-null: a started pose whose socket is unreachable is cancelled
    // and diagnosed instead of silently leaving the burden behind.
    refuseVisual=false;
    {
      const orphanHolder=new Node(); // Not under the player body.
      game.ProceduralHandAttachments.gameDeps.heldItemHolder=orphanHolder;
      const socketless=game.Shattercasks.registerHangingBurden({id:'held-throw-socketless',mapId:currentArea,scene:activeScene,group:authoredGroup(),data:asset,kind:'looseCrate',hanging:false});
      assert(game.Shattercasks.pickUp(socketless));
      const cancelsBefore=cancelVisualCalls;
      assert(game.Shattercasks.startShatterAim());
      const aim=game.Shattercasks.debugSnapshot().throwAim;
      assert.equal(aim.sharedPose,false,'socketless pose is not reported as shared');
      assert.equal(aim.socketMissing,true,'socketless pose is diagnosed in the snapshot');
      assert.equal(cancelVisualCalls,cancelsBefore+1,'socketless pose visual is cancelled');
      game.Shattercasks.cancelShatterAim();
      assert.equal(game.Shattercasks.debugSnapshot().held,socketless.id,'cancel still leaves the burden held');
      assert(game.Shattercasks.discardBurden(socketless));
      game.ProceduralHandAttachments.gameDeps.heldItemHolder=socketHolder;
    }
    // Non-aiming equipment-button tap still drops (M2 exemption is aim-only).
    {
      const tapped=game.Shattercasks.registerHangingBurden({id:'held-throw-tap-drop',mapId:currentArea,scene:activeScene,group:authoredGroup(),data:asset,kind:'looseCrate',hanging:false});
      assert(game.Shattercasks.pickUp(tapped));
      firePointerDown('btnWeaponSwap');
      assert.equal(game.Shattercasks.debugSnapshot().held,null,
        'equipment-button tap drops while not aiming');
      assert(game.Shattercasks.discardBurden(tapped));
    }
    // Toddler/baby burdens share the identical held-throw path.
    refuseVisual=false;
    const baby=game.Shattercasks.registerHangingBurden({id:'held-throw-baby',mapId:currentArea,scene:activeScene,group:authoredGroup(),data:asset,kind:'familyBaby',hanging:false});
    assert(game.Shattercasks.pickUp(baby));
    assert.equal(game.Shattercasks.actionButtons()[0].label,'Throw Baby');
    assert(game.Shattercasks.startShatterAim());
    assert.equal(visualCalls[visualCalls.length-1].options.burdenCarry,true,
      'baby burden aim uses the same carry-state windup');
    game.Shattercasks.cancelShatterAim();
    assert.equal(game.Shattercasks.debugSnapshot().held,baby.id,'baby cancel leaves the baby held');
    assert(game.Shattercasks.startShatterAim());
    assert(game.Shattercasks.releaseShatterAim());
    game.Combat.update(.2);
    assert.equal(game.Shattercasks.debugSnapshot().held,null,'baby release launches instead of putting down');
    assert(game.Shattercasks.debugSnapshot().throwFlight,'baby is in flight after release');
    assert(game.Shattercasks.discardBurden(baby));
    body.remove(socketHolder);
    delete game.ProceduralHandAttachments.gameDeps.heldItemHolder;
    delete game.HeldActionAnimations;delete game.RangedWeapons;delete deps.getEquippedWeaponKey;
  }
  // Non-cask Burdens still use their legacy carrier-specific ordering.
  const legacy=game.Shattercasks.registerHangingBurden({id:'legacy-carry-depth',mapId:currentArea,scene:activeScene,group:authoredGroup(),data:asset,kind:'looseCrate',hanging:false});
  assert(game.Shattercasks.pickUp(legacy));
  let crateSurfaceQueries=0; // Every carried object aims like a thrown weapon; struck walls drop it rather than suspend it.
  game.HobunjiRangedCameraFocus={firstSurfacePoint(){crateSurfaceQueries++;return {x:3,y:10,z:3};}};
  assert(game.Shattercasks.startShatterAim());
  assert(crateSurfaceQueries>0,'crates share the weapon-like surface aim');
  assert.equal(game.Shattercasks.debugSnapshot().throwAim.target.surfaceHit,true);
  game.Shattercasks.cancelShatterAim();delete game.HobunjiRangedCameraFocus;
  const legacyMesh=legacy.group.userData.meshById.values().next().value; // Same authored model, different carry policy.
  assert.equal(legacyMesh.material.depthWrite,false);
  assert.equal(game.Shattercasks.debugSnapshot().rearPortraitXray.skinnedBackOnlyPasses,1);
  assert.equal(rebuilt.material[1].visible,false);
  const legacyRear=body.children.find(node=>node.userData?.shattercaskRearOverlay); // Non-cask legacy back-only pass still shares the source rig.
  assert.equal(legacyRear.skeleton,rebuilt.skeleton);
  assert.equal(legacyRear.material[0].visible,false);
  assert.equal(legacyRear.material[1].depthTest,true);
  assert.equal(legacyRear.material[1].depthWrite,true);
  assert(game.Shattercasks.stowOnBack());
  assert.equal(legacyRear.material[1].depthWrite,false);
  assert.equal(legacyMesh.renderOrder,2.15);
  assert.equal(rebuilt.renderOrder,2.25);
  assert(game.Shattercasks.pickUp(stowed),'solid hand cask can coexist with legacy back carry');
  assert.equal(stowedMesh.material.depthWrite,true);
  assert.equal(stowedMesh.renderOrder,0);
  assert.equal(legacyMesh.material.depthWrite,false);
  assert(game.Shattercasks.drop());
  assert(game.Shattercasks.discardBurden(legacy));
  assert.equal(rebuilt.material[1].visible,true);
  assert.equal(rebuilt.renderOrder,2);
  assert.equal(game.Shattercasks.debugSnapshot().rearPortraitXray.skinnedBackOnlyPasses,0);
  // The flame variant takes the identical construction and carry path, including mixed slots.
  const flame=game.Shattercasks.registerHangingBurden({id:'flame-depth-check',mapId:currentArea,scene:activeScene,group:authoredGroup(),data:asset,kind:'flameShattercask',hanging:false});
  const flameMesh=flame.group.userData.meshById.values().next().value; // Registered ceiling/ground variant also writes solid depth.
  assert.equal(flameMesh.material.transparent,false);
  assert.equal(flameMesh.material.alphaTest,.1);
  // Exercise the real lazy emitter path with the actual found-flask recipe.
  const originalEmitters=JSON.stringify(asset.particleEmitters); // Shared furniture data must never be recolored in place.
  const createdEmitters=[]; // Capture the exact authored records passed to the shared particle renderer.
  game.AuthoredFurniture.createEmitterVisual=(group,record,cap)=>{
    const fx={points:{visible:true},update(){},dispose(){}};
    createdEmitters.push({group,record,cap,fx});
    return fx;
  };
  const regular=game.Shattercasks.activeBurdenRecords().find(v=>v.kind==='shattercask');
  game.Combat.update(.1);
  game.Combat.update(.1);
  assert.equal(flame.emitters,null,'flame bubbles wait for the standard alchemy palette rather than caching the wrong colors');
  assert.equal(regular.emitters.length,2,'normal bubbles are unaffected by alchemy availability');
  vm.runInContext(fs.readFileSync(path.join(root,'docs/js/alchemy-system.js'),'utf8'),game,{filename:'alchemy-system.js'});
  game.Combat.update(.1);
  const flameStreams=createdEmitters.filter(entry=>entry.group===flame.group); // Each mouth retains its own emitter.
  const foundPalette=game.AlchemySystem.throwingFlaskColors(game.AlchemySystem.standardRecipeFor('fireFlask'));
  const expectedColors=[foundPalette.primaryColor,foundPalette.afflictColor].map(color=>'#'+color.toString(16).padStart(6,'0'));
  assert.equal(flameStreams.length,2);
  assert.notEqual(expectedColors[0],expectedColors[1]);
  for(let i=0;i<2;i++){
    assert.equal(flameStreams[i].cap,24);
    assert.equal(flameStreams[i].record.colorA,expectedColors[i]);
    assert.equal(flameStreams[i].record.colorB,expectedColors[i]);
    assert.equal(JSON.stringify(flameStreams[i].record),JSON.stringify({...asset.particleEmitters[i],colorA:expectedColors[i],colorB:expectedColors[i]}),'only the opening colors change');
  }
  assert.deepEqual(Array.from(flame.flameBubbleColors),expectedColors);
  assert.equal(JSON.stringify(asset.particleEmitters),originalEmitters);
  const regularStreams=createdEmitters.filter(entry=>entry.group===regular.group);
  assert.equal(regularStreams.length,2);
  assert(regularStreams.every((entry,i)=>entry.record===asset.particleEmitters[i]),'normal charges retain original authored emitters');
  game.Combat.update(.1);
  assert.equal(createdEmitters.filter(entry=>entry.group===flame.group).length,2,'existing visible bubbles are not rebuilt each frame');
  assert(!code.includes('flame_shattercask_indicator'),'no floating cone mesh in the procedural spawn path');
  assert(game.Shattercasks.pickUp(flame));
  assert(game.Shattercasks.stowOnBack());
  const reverseLegacy=game.Shattercasks.registerHangingBurden({id:'legacy-reverse-depth',mapId:currentArea,scene:activeScene,group:authoredGroup(),data:asset,kind:'looseCrate',hanging:false});
  assert(game.Shattercasks.pickUp(reverseLegacy));
  assert.equal(flameMesh.material.depthWrite,true);
  assert.equal(flameMesh.renderOrder,0);
  assert(game.Shattercasks.discardBurden(reverseLegacy));
  assert.equal(game.Shattercasks.debugSnapshot().rearPortraitXray.skinnedBackOnlyPasses,0);
  assert(game.Shattercasks.discardBurden(flame));
  const before=game.Shattercasks.debugSnapshot().vases.length;
  currentArea='town';
  await assert.rejects(game.Shattercasks.spawnRandomInDevArena(),/Testing Arena/);
  assert.equal(game.Shattercasks.debugSnapshot().vases.length,0,'out-of-area spawn does not create a charge');
  currentArea='map_dev_arena';
  assert.equal(before,4);
  let cancelledThrows=0; // Counts cancellation of the shared held throw pose after an incoming hit.
  game.HeldActionAnimations={throwFlask:{poses:{}}};
  const hitSocketHolder=new Node();body.add(hitSocketHolder);
  game.ProceduralHandAttachments.gameDeps.heldItemHolder=hitSocketHolder; // Reachable socket, so the shared pose really starts.
  game.RangedWeapons={triggerPlayerVisual(){return true;},cancelPlayerHold(){cancelledThrows++;}};
  assert(game.Shattercasks.toolArchTap(),'dropped charge can be picked up again');
  assert(game.Shattercasks.startShatterAim(),'aim can restart with the same preview');
  assert.equal(groundProjectionBinds,0,'spherical preview never binds ground projection');
  assert.equal(activeScene.children.find(node=>node.name==='throw_reticle_spherical_preview'),ring,'repeated aim reuses the same sphere');
  const carried=game.Shattercasks.activeBurdenRecords().find(vase=>vase.carried); // Actual physical burden; its original tile is not its position while held.
  const rayAt=(sx,sy,sz,ex,ey,ez)=>game.Shattercasks.projectileHit({x:sx,y:sy,z:sz},{x:ex,y:ey,z:ez},0,1,currentArea);
  const world=carried.group.getWorldPosition(new Vector3()); // Weapon/portrait transforms move the carried geometry in world space.
  const cx=world.x,cy=world.y+.35,cz=world.z; // Shoot through the modeled body, never its stale spawn coordinates.
  const impact=[rayAt(cx-.5,cy,cz,cx+.5,cy,cz),rayAt(cx+.5,cy,cz,cx-.5,cy,cz),
    rayAt(cx,cy,cz-.5,cx,cy,cz+.5),rayAt(cx,cy,cz+.5,cx,cy,cz-.5)]
    .find(hit=>hit?.vase===carried); // Still tests an incoming projectile hitting the held burden, independent of its carrier.
  assert(impact,'a projectile can hit a charge during aiming');
  assert(game.Shattercasks.hitProjectile(impact),'incoming projectile detonates the held charge');
  assert.equal(ring.visible,false,'a charge destroyed while aiming cannot leave its preview behind');
  assert.equal(cancelledThrows,1,'incoming hit also cancels the shared held throw pose');
  assert.equal(game.Shattercasks.debugSnapshot().throwAim,null,'detonation clears aim');
  assert.equal(rebuilt.material[1].visible,true,'detonation restores the rear portrait');
  const spareTile=await game.Shattercasks.spawnRandomInDevArena();
  const spare=game.Shattercasks.getBurden(spareTile.id,currentArea);
  assert(spare,'a fresh real Burden is available for back impact validation after chain reactions');
  player.x=(spare.col+.5)*64;player.y=(spare.row+.5)*64;
  body.position.set(player.x/64,0,player.y/64); // The physical body root follows the actor between item pickups.
  assert(game.Shattercasks.pickUp(spare),'pickup of a spare charge succeeds');
  assert(game.Shattercasks.stowOnBack(),'spare charge is stowed on the back');
  assert.equal(game.Shattercasks.debugSnapshot().backCarried?.id,spare.id);
  const carrierX=player.x/64,carrierZ=player.y/64;
  const backBlastIndex=blasts.length;
  player.lastAttackReceivedAt+=500; // ResourceSystem's direct-hit timestamp advances for a real impact.
  game.Combat.update(.016);
  assert.equal(game.Shattercasks.debugSnapshot().backCarried,null,'taking a hit detonates the back charge');
  assert.equal(game.Shattercasks.getBurden(spare.id,currentArea),null,'the real charge is consumed exactly once');
  assert.equal(blasts[backBlastIndex]?.x,carrierX,'back explosion uses the carrier exact world X');
  assert.equal(blasts[backBlastIndex]?.z,carrierZ,'back explosion uses the carrier exact world Z');
  // Real held Burden input and flight, with a deterministic raised-floor profile for each Witch-bomb tradition.
  delete game.HeldActionAnimations;delete game.RangedWeapons;
  require('./load-thrown-flight.js')(game,{canOccupyAt:(...args)=>deps.canOccupyAt?deps.canOccupyAt(...args):true,
    worldSurfaceY:()=>4,getCurrentArea:()=>currentArea,player}); // Real thrown flight; the raised floor is at 4.
  game.performance={now:()=>1000}; // VM has no browser clock; registration captures an unchanged fuse origin.
  const bombKinds=['hronalWitchBomb','tothalWitchBomb','kanthicWitchBomb']; // Same production kind keys used by the fuse module.
  game.HronalWitchBombs={isWitchBombKind:kind=>bombKinds.includes(kind),LANDING_CENTER_HEIGHT:.45,BLAST_RADIUS:2.4};
  vm.runInContext(fs.readFileSync(path.join(root,'docs/js/throw-cover-trajectory.js'),'utf8'),game,{filename:'throw-cover-trajectory.js'});
  player.x=1.5*64;player.y=1.5*64;body.position.set(1.5,4,1.5);
  deps.getGroundYAtWorld=()=>0;
  deps.getPlayerInteractionRay=()=>({origin:{x:1.5,y:5.5,z:1.5},direction:{x:1,y:-.5,z:0}});
  for(const kind of bombKinds){
    const group=authoredGroup(),impacts=[]; // Record actual shared throw resolution, not a synthetic call to the impact handler.
    group.position.set(1.5,4.45,1.5);
    group.getWorldPosition=target=>target.set(1.5,5,1.5); // The mock has no parent transforms; pin the raised hand socket.
    const bomb=game.Shattercasks.registerHangingBurden({id:'throw-'+kind,mapId:currentArea,scene:activeScene,group,data:asset,kind,hanging:false,fuseSeconds:10,fallGroundY:()=>4.45,onImpact:(record,cause)=>{impacts.push({cause,y:record.group.position.y});return false;}});
    const fuseStart=bomb.spawnedAtMs;
    assert(game.Shattercasks.pickUp(bomb));
    assert(game.Shattercasks.startShatterAim());
    assert.equal(game.Shattercasks.debugSnapshot().throwPreview.radius,2.4,'preview uses the actual Witch-bomb blast radius');
    assert.equal(game.Shattercasks.debugSnapshot().throwAim.target.y,4.45,'preview aims at the sphere center above the raised floor');
    assert(game.Shattercasks.releaseShatterAim());
    let flew=false;for(let i=0;i<20;i++){game.Shattercasks.tick(.1);flew ||= !!game.Shattercasks.debugSnapshot().throwFlight;}
    assert(flew,'all three traditions use the native ballistic throw');
    assert.deepEqual(impacts,[{cause:'throw-ground-impact',y:4.45}],'landing resolves once at the actual story elevation');
    assert.equal(bomb.flying,false);assert.equal(bomb.exploded,false);assert.equal(bomb.spawnedAtMs,fuseStart);
    assert.equal(bomb.col,Math.floor(bomb.group.position.x),'landed bomb is interactable on its new column');
    assert.equal(bomb.row,Math.floor(bomb.group.position.z),'landed bomb is interactable on its new row');
    assert.notEqual(bomb.col,1,'test flight actually left its original tile');
    game.Shattercasks.discardBurden(bomb);
  }
  // A door/wall appearing after release must stop the arc at contact and let the intact bomb fall, not teleport.
  for(const burden of game.Shattercasks.activeBurdenRecords())game.Shattercasks.discardBurden(burden); // Isolate this physical collision from earlier arena targets.
  const coverGroup=authoredGroup(),coverImpacts=[]; // Record only the real shared falling-burden contact.
  coverGroup.position.set(1.5,4.45,1.5);
  coverGroup.getWorldPosition=target=>target.set(1.5,5,1.5);
  const coverBomb=game.Shattercasks.registerHangingBurden({id:'throw-live-cover',mapId:currentArea,scene:activeScene,group:coverGroup,data:asset,kind:'hronalWitchBomb',hanging:false,fuseSeconds:10,fallGroundY:()=>4.45,onImpact:(record,cause)=>{coverImpacts.push({cause,y:record.group.position.y});return false;}});
  assert(game.Shattercasks.pickUp(coverBomb));assert(game.Shattercasks.startShatterAim());assert(game.Shattercasks.releaseShatterAim());
  for(let i=0;i<10&&!game.Shattercasks.debugSnapshot().throwFlight;i++)game.Shattercasks.tick(.1);
  const launched=game.Shattercasks.debugSnapshot().throwFlight;
  assert(launched,'test wall closes only after launch');
  const coverX=launched.origin.x+(launched.target.x-launched.origin.x)*.75;
  deps.canOccupyAt=x=>x/64<coverX;
  for(let i=0;i<30;i++)game.Shattercasks.tick(.1);
  delete deps.canOccupyAt;
  assert.equal(coverBomb.flying,false);assert.equal(coverBomb.exploded,false);
  assert(coverBomb.group.position.x<coverX,'live cover keeps the bomb on the near side');
  assert.deepEqual(coverImpacts,[{cause:'throw-cover-ground-impact',y:4.45}],'cover hit falls to the proper story and lands once');
  assert.equal(coverBomb.col,Math.floor(coverBomb.group.position.x));
  game.Shattercasks.discardBurden(coverBomb);
  for(let r=1;r<8;r++)for(let c=1;c<8;c++)tiles[r][c]={type:'rock'};
  await assert.rejects(game.Shattercasks.spawnRandomInDevArena(),/No unoccupied walkable tile/);
  assert.equal(modelBuilds,5,'no art created for rejected requests');
}
(async()=>{
  await arenaScenario();
  await scenario(false,false,null,true); // Real procedural Flame Shattercask and loot palette lifecycle.
  await scenario(false,false,.32);
  await scenario(false,false,-.12);
  await scenario(false);
  await scenario(true);
  await scenario(false,true); // Co-op: guests in, out of, and on another map from the radius.
  console.log('PASS shattercasks: model silhouette raycast + 5-tile area effect + loot + reload');
})().catch(error=>{console.error(error);process.exitCode=1;});
