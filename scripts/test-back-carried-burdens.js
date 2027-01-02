// Regression for one real back-carried Burden, carrier-hit explosions, continuing witch-bomb fuses,
// and editable Furniture Author back-carry transforms.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8'); // Loads the actual production modules being tested.
class Vector3 {
  constructor(x=0,y=0,z=0) { Object.assign(this,{x,y,z}); }
  copy(v) { Object.assign(this,{x:v.x,y:v.y,z:v.z}); return this; }
  set(x,y,z) { return this.copy({x,y,z}); }
  add(v) { this.x+=v.x;this.y+=v.y;this.z+=v.z;return this; }
  sub(v) { this.x-=v.x;this.y-=v.y;this.z-=v.z;return this; }
  multiplyScalar(s) { this.x*=s;this.y*=s;this.z*=s;return this; }
  multiply(v) { this.x*=v.x;this.y*=v.y;this.z*=v.z;return this; }
  divide(v) { this.x/=v.x||1;this.y/=v.y||1;this.z/=v.z||1;return this; }
  clone() { return new Vector3(this.x,this.y,this.z); }
  applyQuaternion(q) {
    const yaw=Number(q?.yaw)||0,c=Math.cos(yaw),s=Math.sin(yaw),x=this.x,z=this.z;
    this.x=x*c+z*s;this.z=z*c-x*s;return this; // Yaw is sufficient for root-vs-neck parentage regression.
  }
}
class Euler {
  constructor(x=0,y=0,z=0) { this.set(x,y,z); }
  set(x,y,z) { Object.assign(this,{x,y,z});return this; }
}
class Quaternion {
  constructor() { this.yaw=0; }
  setFromEuler(euler) { this.yaw=euler.y;return this; }
  invert() { this.yaw=-this.yaw;return this; }
  copy(other) { this.yaw=other.yaw;return this; }
  multiply(other) { this.yaw+=other.yaw;return this; }
  clone() { const result=new Quaternion();return result.copy(this); }
}
class Group {
  constructor() {
    this.isObject3D=true;this.userData={};this.position=new Vector3();this.children=[];this.parent=null;
    this.quaternion=new Quaternion(); // Used to verify back mounting ignores head/neck yaw but inherits body yaw.
    this.scale=new Vector3(1,1,1); // Transform tests cover portrait-local scale preservation when mounting to the skinned mesh.
    this.scale.setScalar=function(v){this.set(v,v,v);return this;};
  }
  add(child) { child.parent?.remove?.(child);this.children.push(child);child.parent=this; }
  remove(child) { this.children=this.children.filter(item=>item!==child);child.parent=null; }
  localToWorld(point) {
    for(let node=this;node;node=node.parent)point.multiply(node.scale).applyQuaternion(node.quaternion).add(node.position);
    return point;
  }
  worldToLocal(point) {
    const chain=[];for(let node=this;node;node=node.parent)chain.unshift(node);
    for(const node of chain)point.sub(node.position).applyQuaternion(node.quaternion.clone().invert()).divide(node.scale);
    return point;
  }
  getWorldPosition(target) { return this.localToWorld(target.set(0,0,0)); }
  getWorldScale(target) {
    target.set(1,1,1);
    for(let node=this;node;node=node.parent)target.multiply(node.scale);
    return target;
  }
  traverse(callback) { callback(this);for(const child of this.children)child.traverse?.(callback); }
  updateWorldMatrix() {}
}
class MeshBasicMaterial {
  constructor(options={}) { Object.assign(this,{visible:true,depthTest:true,depthWrite:true,...options}); }
  clone() { return new MeshBasicMaterial({...this}); }
  dispose() {}
}
class Matrix4 {
  constructor(value=0){this.value=value;}
  copy(other){this.value=other.value;return this;}
}
class SkinnedMesh extends Group {
  constructor(geometry,material) {
    super();this.isMesh=this.isSkinnedMesh=true;this.geometry=geometry;
    this.material=material;this.skeleton={};this.bindMatrix={};
    this.matrix=new Matrix4();this.matrixWorld=new Matrix4();
  }
  bind(skeleton,matrix) { this.skeleton=skeleton;this.bindMatrix=matrix; }
}

function testEditorAuthoring() {
  const author=read('docs/tools/furniture-avatar-author/carryable-objects.js'); // The editor's exported normalization is tested directly.
  const begin=author.indexOf('  function normalized(value) {');
  const end=author.indexOf('\n  state.carryable=normalized(',begin);
  assert(begin>=0&&end>begin,'find the actual furniture author normalization function');
  const normalize=vm.runInNewContext(author.slice(begin,end)+'\nnormalized');
  const original={position:{x:.1,y:.5,z:.2},rotation:{x:5,y:20,z:7},posteriorOffset:{x:0,y:.1,z:.3},size:1.2};
  const defaultBack=normalize({billboardAnchor:original}).backCarry;
  assert.equal(defaultBack.position.x,.1);
  assert.equal(defaultBack.position.y,.5);
  assert.equal(defaultBack.rotation.x,5);
  assert.equal(defaultBack.rotation.y,200,'legacy furniture defaults to 180 degrees around portrait vertical');
  assert.equal(defaultBack.posteriorOffset.z,.3);
  assert.equal(defaultBack.size,1.2);
  assert.equal(defaultBack.portraitAnchor.x,0);
  assert.equal(defaultBack.portraitAnchor.y,0);
  assert.equal(defaultBack.portraitAnchor.z,0);
  const customBack=normalize({billboardAnchor:original,backCarry:{
    position:{x:-.4,y:.8,z:.7},rotation:{x:11,y:93,z:4},
    posteriorOffset:{x:.2,y:-.3,z:.4},portraitAnchor:{x:.1,y:.15,z:-.2},size:.75,
  }}).backCarry;
  assert.equal(customBack.position.x,-.4,'back attachment position can be authored independently');
  assert.equal(customBack.rotation.y,93,'back rotation is stored without the fallback flip');
  assert.equal(customBack.posteriorOffset.y,-.3);
  assert.equal(customBack.size,.75);
  assert.equal(customBack.portraitAnchor.y,.15);
}

function testCarryableTabBoot() {
  const html=read('docs/tools/furniture-avatar-author/index.html'); // The static tab must remain visible even when the optional authoring script fails.
  const author=read('docs/tools/furniture-avatar-author/carryable-objects.js'); // Reuses the built-in tab rather than appending another after boot.
  assert.match(html,/id="carryModeTab"[^>]*data-left-tab="carry"/,'the Carryable tab is part of the HTML');
  assert.match(html,/id="tab-carry"[^>]*class="hidden"/,'the Carryable fallback panel exists without JavaScript');
  assert.match(html,/id="carryAuthorLoadStatus"/,'loading failures have visible mobile-safe diagnostics');
  assert.match(html,/'avatar','carry','base','io'/,'base mode switches include the Carryable pane');
  assert.match(html,/carryable-objects\.js\?v=[A-Za-z0-9_-]+[^>]+onerror=/,'the separate authoring script exposes load errors');
  assert.match(author,/getElementById\('carryModeTab'\)\|\|document\.createElement\('button'\)/,'authoring reuses the static tab');
  assert.match(author,/getElementById\('tab-carry'\)\|\|document\.createElement\('div'\)/,'authoring reuses the static panel');
}

function testCarryableAutomaticAvatarPreview() {
  const author=read('docs/tools/furniture-avatar-author/carryable-objects.js'); // Automatic preview must be visible even while cosmetics render asynchronously.
  assert.match(author,/if\(previewActive\(\)\)startPreview\(\)/,'opening an active Carryable tab automatically requests its preview');
  assert.match(author,/if\(mode==='carry'\)select\(furniturePreviewPose\|\|\(state\.carryable\.npcOnly\?'back':'anchor'\)\);[^\n]*\n\s*setHoldingVisibility\(\)/,'changing to Carryable mode activates avatar visibility');
  assert.match(author,/speciesSelect\.onchange=.*replaceCarrierPreview\(\)/,'species changes rebuild the actual preview');
  assert.match(author,/if\(ticket!==previewTicket\)return;/,'stale portrait requests cannot overwrite the selected species');
  const fallback=author.indexOf("installPreviewPortrait({front:placeholderAvatarCanvas('runtimePortrait'),back:null,profile:null},true)");
  const asyncLoad=author.indexOf("const portrait=await renderSeatPortrait(species,gender)");
  assert(fallback>=0&&asyncLoad>fallback,'avatar placeholder is constructed synchronously before waiting on actual portrait assets');
  assert.match(author,/previewRig\.add\(model\);previewPortraitModel=model/,'the automatic fallback is attached as a visible model');
  assert.match(author,/previewRig\.remove\(previewPortraitModel\)/,'the real portrait replaces rather than duplicates the placeholder');
  assert.match(author,/if\(previewActor\)\{[\s\S]{0,110}reference shown \(portrait assets unavailable\)/,'a failed portrait load keeps the fallback visible');
  assert.match(author,/if\(activeEditorMode==='carry'&&previewActive\(\)\)frameHoldingPreview\(\)/,'opening the tab frames the automatically shown avatar');
  assert.match(author,/source:previewSource/,'mobile diagnostics distinguish placeholder and actual portrait');
  assert.match(author,/neckRig:true,meshBudget:'npc',headCanvas:portrait\.head/,'use the NPC skinned portrait and head scan');
  assert.match(author,/HobunjiCharacterRigScale\?\.applyToParent\?\.\(previewRig,previewSpecies,previewGender\)/,'apply the selected species and gender to the floor-relative rig');
  assert.match(author,/ProceduralLegAnimation\?\.attach\?\.\(THREE,previewRig/,'feet share the gameplay anatomy solver');
  assert.match(author,/previewLegs\?\.dispose\?\.\(\);previewLegs=null/,'dispose old species feet before replacing the portrait');
  assert.match(author,/previewLegs\?\.standingPosteriorY/,'mount uses the live procedural posterior, not a stale sprite estimate');
  assert.match(author,/avatarRoot:model,profile:portrait\.profile,sourceCanvas:portrait\.front/,'hand solver reads the actual portrait source and shoulder metadata');
  assert.match(author,/onFootVisualsReplaced:[\s\S]{0,600}refreshCarrierPosterior\(model\);syncHoldingPreview\(\)/,'late GLB foot swaps refresh attachment only on asset completion');
  assert.match(author,/onHandVisualReplaced:\(_side,visual\)=>disableReferencePicking\(visual\)/,'late hand meshes cannot intercept picking');
  assert.match(author,/PNGPlaneAvatar\.disposeAvatarModel\(previewPortraitModel\)/,'retired skinned portraits unregister from runtime mesh budget');
  assert.match(author,/const originalBuildAvatarFromCanvas=buildAvatarFromCanvas/,
    'Carryable preview must remain selected even when the Avatar tab builds its portrait later');
  assert.match(author,/if\(avatarGroup\)avatarGroup\.visible=!!state\.avatar\.visible&&!\(previewActive\(\)&&!!previewActor\)/,
    'late main-avatar rebuild must not overlay a second avatar over the carry preview');
}

async function testRuntime() {
  const scene=new Group(),player={x:4.5*64,y:3.5*64,health:100,angle:0,lastAttackReceivedAt:100};
  const grid=Array.from({length:10},()=>Array.from({length:10},()=>({type:'grass'})));
  let activeScene=scene; // Simulates area unload during bomb detonation without creating WebGL art.
  let currentArea='map_back_test'; // Mutable map identity exercises moving one physical burden between populated zones.
  let clock=1000; // Deterministic fuse clock for the witch-bomb behavior.
  const deps={player,TILE:64,getCurrentArea:()=>currentArea,getActiveScene:()=>activeScene,
    worldSurfaceY:()=>0,refreshActionBar(){},showToast(){},hostileObjects:new Set(),npcWalkers:new Set()};
  const bodyRoot=new Group();bodyRoot.name='player_body_root'; // Canonical composer root for back attachment.
  bodyRoot.userData={speciesId:'nuhongan',gender:'female',portraitModelHeight:.46}; // Short Nuhongan fixture reproduces the misplaced Mao'ao-height stow.
  bodyRoot.scale.setScalar(.72); // A shorter whole-character rig scale must also apply to the shared posterior mount.
  const headJoint=new Group();headJoint.name='player_neck_joint'; // Held burden continues to use this preexisting dependency unchanged.
  bodyRoot.add(headJoint);
  headJoint.position.set(.25,.3,.15);
  const portrait=new SkinnedMesh(null,[
    new MeshBasicMaterial({name:'npc_avatar_skinned_front_material'}),
    new MeshBasicMaterial({name:'npc_avatar_skinned_back_material'})]);
  portrait.name='player_avatar_skinned_plane_assembly'; // Active skinned portrait and its back-only x-ray clone.
  portrait.renderOrder=2; // The native PNG draw order must be restored after back carry or avatar rebuild.
  portrait.position.set(.08,.65,-.12);portrait.scale.setScalar(1.2); // A high-centered portrait makes accidental portrait-origin placement obvious.
  const firstAvatar=new Group();firstAvatar.name='original_player_avatar'; // Live avatar instance can be swapped without removing its predecessor immediately.
  firstAvatar.userData.neckRig={skinnedPlane:portrait};
  bodyRoot.add(firstAvatar);firstAvatar.add(portrait);
  let activeAvatar=firstAvatar; // Canonical WorldPortraitLife instance used to distinguish current portrait from stale ancestors.
  let posteriorY=.19; // Mutable live carrier-posterior fixture checks posture transitions without changing the body root.
  let currentBodyRoot=bodyRoot; // Simulates an asynchronously rebuilt avatar root.
  deps.playerMesh=headJoint;
  const targetSources=new Map(); // Holds actual Targetables source functions so stale entries can be tested after state transitions.
  const outlineDepthMeshes=new Set(); // Observe registration of the actual rear-only draw, not its hidden source.
  const window={
    PngPlaneOutlineOccluder:{registerDepthMesh:mesh=>outlineDepthMeshes.add(mesh)},
    PNGPlaneAvatar:{buildSinglePlaneAvatarModel(){}},
    THREE:{Vector3,Group,Euler,Quaternion,Matrix4,MeshBasicMaterial,SkinnedMesh},Combat:{deps,update(){},init(){}},
    Targetables:{addSource:(key,fn)=>targetSources.set(key,fn),makeActor:entry=>({entry})},
    ProceduralHandAttachments:{gameDeps:deps},
    PlayerBodyTransformComposer:{getPlayerMesh:()=>currentBodyRoot,getPosteriorY:()=>posteriorY},
    WorldPortraitLife:{getPlayerAvatar:()=>({group:activeAvatar})},
    GridTileAccessors:{getActiveScene:()=>activeScene,getCurrentArea:()=>currentArea,getActiveGrid:()=>grid},
    __farmLog(){},WorldEvents:{emit(){}},AudioSystem:{playObjectSfxKey(){}},
    ResourceSystem:{spendFooting(){}},ActionArcUI:{stowForCarry(){}},
  };
  const context={window,console,performance:{now:()=>clock},localStorage:{getItem:()=>null,setItem(){}}};
  vm.runInNewContext(read('docs/js/portrait-plane-outline-parity.js'),context,{filename:'portrait-plane-outline-parity.js'});
  vm.runInNewContext(read('docs/js/shattercasks.js'),context,{filename:'shattercasks.js'});
  // Saved cargo may be built before the first regular Shattercasks poll.
  const sh = window.Shattercasks;
  sh.registerBurdenFactory('savedTest', async () => ({ group: new Group(), data: { carryable: {} } }));
  const restored = await sh.createHangingBurden({ id: 'saved-back', payloadId: 'saved-back', kind: 'savedTest', hanging: false, x: 4, y: 0, z: 3 });
  assert(restored);
  sh.tick(.2);
  assert.equal(sh.getBurden(restored.id), restored, 'first poll must not erase a saved ground model from its interaction registry');
  const hands = await sh.createHangingBurden({ id: 'saved-hands', payloadId: 'saved-hands', kind: 'savedTest', hanging: false, x: 4, y: 0, z: 3 });
  assert(sh.restorePlayerCarry(hands, 'hands'));
  assert(sh.restorePlayerCarry(restored, 'back'), 'restore a saved back burden even if the hands are already occupied');
  assert.equal(sh.backCarriedInfo().payloadId, 'saved-back');
  assert.equal(sh.heldBurdenInfo().payloadId, 'saved-hands');
  assert.equal(restored.group.parent, portrait);
  assert.equal(hands.group.parent, headJoint);
  assert(sh.discardBurden(hands));
  assert(sh.takeFromBack(), 'restored burden is retrievable');
  assert(sh.discardBurden(restored));
  // Exercise both real module owners together, including an invalid registry with a still-visible model.
  vm.runInNewContext(read('docs/js/persistent-burdens.js'),context,{filename:'persistent-burdens.js'});
  const saved = window.PersistentBurdens;
  let store = {}, cycle = 1; // Durable world data outlives Shattercasks' cycle-scoped registry.
  window.CalendarSystem = { tothalCycle: () => cycle };
  window.__hobunjiPlayerProfile = { characterId: 'test-character' };
  saved.init({
    worldId: () => 'test-world', loadStore: () => store, saveStore: next => { store = next; return true; },
    getArea: () => currentArea, getScene: () => activeScene, ready: () => true,
    openSpot: (x,z) => ({x,z}), groundY: () => 0, playerTile: () => ({x:player.x/64,z:player.y/64}),
    zoneIds: () => [], loadWagons: () => [],
  });
  saved.registerKind('savedTest', { build: async () => ({group:new Group(),data:{carryable:{}}}), label: () => 'Meat barrel', interaction: () => ({label:'Fill',run(){}}) });
  const record = saved.create({kind:'savedTest',area:currentArea,x:4.5,z:3.5,data:{contents:[{key:'meat',count:20}]}});
  const original = await saved.spawn(record);
  assert(original && sh.isRegisteredBurden(original,scene));
  sh.releaseZone(currentArea);
  assert.equal(original.group.parent,scene,'reproduce the visible orphan after a registry eviction');
  assert(!sh.isRegisteredBurden(original,scene));
  const reconcileSaved = async () => { saved.tick({deltaMs:400}); for(let i=0;i<12;i++)await Promise.resolve(); };
  await reconcileSaved();
  const repaired = saved.live(record);
  assert(repaired && repaired !== original && sh.isRegisteredBurden(repaired,scene));
  assert.equal(original.group.parent,null,'old model is retired rather than duplicated');
  assert.equal(repaired.primaryInteraction.label,'Fill','rebuilt barrel is interactable');
  assert(sh.pickUp(repaired)); assert(sh.stowOnBack());
  assert.equal(store.__persistentBurdens.records[0].carrySlot,'back','stowing writes immediately through real APIs');
  sh.releaseZone(currentArea);
  await reconcileSaved();
  assert(sh.isRegisteredBurden(repaired,scene),'live player carry rebinds instead of being discarded');
  assert.equal(saved.live(record),repaired);
  cycle = 2;
  sh.tick(.2);
  assert.equal(sh.backCarriedInfo(),null,'cycle reset clears the physical slot');
  await reconcileSaved();
  const rebuiltCarry = saved.live(record);
  assert(rebuiltCarry && rebuiltCarry !== repaired);
  assert.equal(sh.backCarriedInfo().payloadId,record.id,'durable carry restores after a full cycle reset');
  assert.equal(record.data.contents[0].count,20);
  assert(sh.setDownAt(rebuiltCarry,5.5,3.5));
  const ground = store.__persistentBurdens.records[0];
  assert.equal(ground.where,'ground','direct set-down persists before another scheduler tick');
  assert.equal(ground.at.x,5.5); assert.equal(ground.carrySlot,undefined);
  saved.remove(record.id);
  const causes=[]; // Tracks the custom impact callback invoked by the real carrier-damage path.
  const charge=window.Shattercasks.registerBurden({mapId:'map_back_test',scene,group:new Group(),
    id:'test-carrier-charge',kind:'otherExplosive',hanging:false,
    data:{carryable:{explodeOnHit:true,backCarry:{
      position:{x:.13,y:.22,z:-.16},rotation:{x:0,y:12,z:0},
      posteriorOffset:{x:.08,y:0,z:.18},portraitAnchor:{x:.12,y:-.08,z:.04},size:1,
    }}},
    onImpact:(burden,cause)=>{
      causes.push(cause);
      window.Shattercasks.discardBurden(burden);
      return true;
    },
  });
  assert(charge);
  const chargePart={renderOrder:0,material:new MeshBasicMaterial({transparent:false,depthTest:true,depthWrite:true})}; // Physical part used to verify held/back layer transitions.
  charge.meshColliders=[chargePart];
  const decal=new Group();decal.isMesh=true;decal.visible=true;decal.renderOrder=0; // Authored decals are visible but deliberately not collider meshes.
  decal.userData.furnitureDecal=true;
  decal.material=new MeshBasicMaterial({transparent:true,depthTest:true,depthWrite:false});
  charge.group.add(decal);
  charge.meshBounds={isEmpty:()=>false,getCenter:target=>target.set(4,.5,3)}; // Legacy cached geometric target, not a carrier-hitbox proxy.
  const originalTarget=targetSources.get('shattercasks')('map_back_test').find(entry=>entry.owner===charge);
  assert(originalTarget?.hitbox(),'the same physical Burden is independently targetable before being carried');
  assert(window.Shattercasks.pickUp(charge));
  assert.equal(window.Shattercasks.toolArchAction(),'pickup','Tool Select owns the context before back stow');
  assert(window.Shattercasks.toolArchTap(),'Tool Select stows an actual physical Burden');
  assert.equal(window.Shattercasks.debugSnapshot().held,null);
  assert.equal(window.Shattercasks.backCarriedInfo()?.id,charge.id);
  assert.equal(charge.group.parent,portrait,'stowed burden is a DIRECT child of the live skinned portrait plane');
  assert.equal(chargePart.renderOrder,2.15,'the back Burden renders after the rear PNG');
  assert.equal(window.Shattercasks.isStowedSortMesh(chargePart),true,'the sorter can identify a stowed physical part');
  assert.equal(chargePart.material.transparent,true,'opaque furniture joins the transparent PNG sort queue while stowed');
  assert.equal(chargePart.material.depthTest,true,'world terrain can still occlude the back Burden');
  assert.equal(chargePart.material.depthWrite,false,'back furniture cannot hide the front PNG by writing depth');
  assert.equal(decal.renderOrder,2.15,'non-colliding furniture decal must x-ray through the back PNG alongside its parent');
  assert.equal(portrait.renderOrder,2.25,'the real skinned front PNG renders after the stowed Burden');
  const rearPass=firstAvatar.children.find(child=>child.userData?.shattercaskRearOverlay);
  assert.equal(rearPass?.renderOrder,2.05,'the isolated skinned back PNG renders before the Burden');
  assert.equal(rearPass?.material[1].depthWrite,false,'rear pixels do not prevent the stowed Burden from rendering');
  assert(outlineDepthMeshes.has(rearPass),'visible skinned rear overlay supplies outline occlusion depth');
  assert.equal(rearPass.userData.__hobunjiPortraitOutlineParity,true,'rear replacement also uses the visible-pose adapter');
  const rearMaterial=rearPass.material[1];
  portrait.matrixWorld.value=12;
  rearPass.onBeforeRender(null,scene,null,null,rearMaterial); rearPass.onAfterRender();
  assert.equal(rearPass.matrixWorld.value,12,'existing source-follow hook still runs');
  portrait.matrixWorld.value=27; rearMaterial.colorWrite=false;
  rearPass.onBeforeRender(null,scene,null,null,rearMaterial);
  assert.equal(rearPass.matrixWorld.value,12,'rear depth replay uses the visible source-follow pose');
  rearPass.onAfterRender();rearMaterial.colorWrite=true;
  assert.equal(rearPass.matrixWorld.value,27,'rear depth replay restores the prior hook pose');
  assert.equal(portrait.material[0].visible,true,'front PNG remains visible');
  assert.equal(portrait.material[1].visible,false,'the original skinned back pass is not drawn twice');
  const lateDetail=new Group();lateDetail.isMesh=true;lateDetail.visible=true;lateDetail.renderOrder=0; // Simulates an asynchronous authored GLB child after pickup.
  lateDetail.material=new MeshBasicMaterial({transparent:false,depthWrite:true,depthTest:true});
  charge.group.add(lateDetail);
  const modeledPart=new Group(); // Simulates the separately attached hands/feet of a baby.
  modeledPart.isMesh=true;modeledPart.userData.shattercaskKeepsOwnDepth=true;
  modeledPart.material=new MeshBasicMaterial({transparent:false,depthWrite:true,depthTest:true});
  charge.group.add(modeledPart);
  const priorMaterial=chargePart.material;
  chargePart.material=new MeshBasicMaterial({transparent:false,depthWrite:true,depthTest:true}); // Recolored furniture can replace its original material while carried.
  window.Shattercasks.tick(.2); // Force the normal 7 Hz render-state reconciliation.
  assert.equal(lateDetail.renderOrder,2.15,'late-loaded furniture detail enters the correct stowed layer');
  assert.equal(lateDetail.material.transparent,true,'late-loaded opaque detail enters the PNG sorting queue');
  assert.equal(lateDetail.material.depthWrite,false,'late-loaded furniture cannot cover the front PNG');
  assert.equal(window.Shattercasks.isStowedSortMesh(modeledPart),true,'late modeled parts participate in stowed sort');
  assert.deepEqual(Array.from(window.Shattercasks.stowedDepthParts()),[modeledPart],'only modeled parts need the temporary color sort');
  assert.equal(modeledPart.material.transparent,false,'the carrier runtime preserves the original limb material');
  assert.equal(modeledPart.material.depthWrite,true,'modeled parts retain physical depth');
  assert.equal(chargePart.material.transparent,true,'replacement material inherits the stowed render flags');
  assert.equal(chargePart.material.depthWrite,false,'replacement material cannot mask the front PNG');
  assert.equal(priorMaterial.depthWrite,true,'detached original material is restored on replacement');
  const authoredBurdenPoint=new Vector3(.13,.22,-.16); // Object-space contact point; the actual stow transform determines its world location.
  const actualAttachment=charge.group.localToWorld(authoredBurdenPoint.clone());
  const expectedAttachment=bodyRoot.localToWorld(new Vector3(.08+.12,.19-.08,.18+.04)); // Hip position plus both back-only offsets.
  for(const axis of ['x','y','z'])
    assert(Math.abs(actualAttachment[axis]-expectedAttachment[axis])<1e-8,'back uses the same species-adjusted posterior frame as holding on '+axis);
  assert(Math.abs(actualAttachment.y-(portrait.position.y-.08))>.01,
    'stow must not use the portrait-plane center as the species height origin');
  assert.equal(window.Shattercasks.debugSnapshot().backCarryMount.portraitAttached,true);
  assert.equal(window.Shattercasks.debugSnapshot().backCarryMount.collision,'carrier-hitbox');
  assert.equal(originalTarget.hitbox(),null,'stowing also invalidates hitboxes exposed by previously cached Targetables entries');
  assert(!targetSources.get('shattercasks')('map_back_test').some(entry=>entry.owner===charge),
    'the targetables source cannot serve a separately hittable stowed burden');
  assert(!window.Shattercasks.senseTargets(scene).includes(charge.group),
    'back Burden disappears from world-raycast targets while the carrier is exposed');
  assert.equal(window.Shattercasks.hitProjectile({vase:charge}),false,
    'stale separate-burden projectile contacts cannot trigger the stowed charge');
  const originalWorld=charge.group.getWorldPosition(new Vector3()); // Baseline for independent head motion.
  headJoint.position.set(-1,.9,.75);
  headJoint.quaternion.setFromEuler(new Euler(0,Math.PI*.7,0));
  window.Shattercasks.tick(.02);
  const afterHeadMotion=charge.group.getWorldPosition(new Vector3());
  for(const axis of ['x','y','z'])assert(Math.abs(afterHeadMotion[axis]-originalWorld[axis])<1e-8,
    'neck pose must not move the stowed burden along '+axis);
  const savedLocal=charge.group.position.clone(); // Must not be rewritten to counter independent portrait deadzone yaw.
  const savedQuaternion=charge.group.quaternion.yaw; // Verifies the item's authored orientation remains fixed in portrait space.
  portrait.quaternion.setFromEuler(new Euler(0,Math.PI*.65,0)); // Simulates the portrait plane's independent camera deadzone turn.
  window.Shattercasks.tick(.02);
  assert.equal(charge.group.parent,portrait);
  assert(Math.hypot(charge.group.getWorldPosition(new Vector3()).x-originalWorld.x,
    charge.group.getWorldPosition(new Vector3()).z-originalWorld.z)>.01,
    'stowed burden rotates WITH the portrait plane on camera deadzone changes');
  for(const axis of ['x','y','z'])assert(Math.abs(charge.group.position[axis]-savedLocal[axis])<1e-8,
    'portrait-relative position is not reset each tick along '+axis);
  assert.equal(charge.group.quaternion.yaw,savedQuaternion,'portrait-relative rotation remains fixed when the plane turns');
  bodyRoot.position.set(2,.5,-1);
  bodyRoot.quaternion.setFromEuler(new Euler(0,Math.PI/2,0));
  window.Shattercasks.tick(.02);
  const afterBodyMotion=charge.group.getWorldPosition(new Vector3());
  const expectedBodyMotion=portrait.localToWorld(charge.group.position.clone()); // Nested body rotation still reaches plane and burden once.
  for(const axis of ['x','y','z'])assert(Math.abs(afterBodyMotion[axis]-expectedBodyMotion[axis])<1e-8,
    'the burden follows the rotated/moved character root along '+axis);
  const nextPortrait=new SkinnedMesh(null,[
    new MeshBasicMaterial({name:'npc_avatar_skinned_front_material'}),
    new MeshBasicMaterial({name:'npc_avatar_skinned_back_material'})]); // A same-root cosmetic rebuild gives the old portrait time to linger.
  nextPortrait.name='replaced_player_skinned_plane';
  const nextAvatar=new Group();nextAvatar.name='replacement_player_avatar';
  nextAvatar.userData.neckRig={skinnedPlane:nextPortrait};
  bodyRoot.add(nextAvatar);nextAvatar.add(nextPortrait);
  activeAvatar=nextAvatar; // The previous, fully mounted avatar remains in the scene graph to expose a stale-cache bug.
  window.Shattercasks.tick(.02);
  assert.equal(firstAvatar.parent,bodyRoot,'old portrait remains attached during asynchronous rebuild');
  assert.equal(charge.group.parent,nextPortrait,'stowed burden follows the canonical live portrait, not the stale cached plane');
  window.Shattercasks.tick(.2); // Let the rear-only pass prune the previous avatar while its source hierarchy is still attached.
  assert.equal(firstAvatar.children.filter(node=>node.userData?.shattercaskRearOverlay).length,0,
    'previous avatar loses its rear overlay even while its original portrait still exists in the body');
  assert.equal(portrait.material[1].visible,true,'old avatar back material is restored after a canonical avatar swap');
  assert.equal(nextAvatar.children.filter(node=>node.userData?.shattercaskRearOverlay).length,1,
    'only the canonical new avatar owns an x-ray overlay');
  assert.equal(window.Shattercasks.debugSnapshot().backCarryMount.portraitAttached,true);
  const newRigPlane=new SkinnedMesh(null,[
    new MeshBasicMaterial({name:'npc_avatar_skinned_front_material'}),
    new MeshBasicMaterial({name:'npc_avatar_skinned_back_material'})]); // A later head/skin rebuild may replace the skinned mesh without replacing its avatar root.
  nextAvatar.add(newRigPlane);
  nextAvatar.userData.neckRig.skinnedPlane=newRigPlane;
  window.Shattercasks.tick(.02);
  assert.equal(nextPortrait.parent,nextAvatar,'previous skinned plane is still in the active avatar hierarchy');
  assert.equal(charge.group.parent,newRigPlane,'live rig metadata overrides the cached portrait mesh during in-place rebuild');
  window.Shattercasks.tick(.2); // Same-root skinned replacement should also clean up stale material and overlay state.
  assert.equal(nextAvatar.children.filter(node=>node.userData?.shattercaskRearOverlay).length,1,
    'same-avatar skinned rebuild does not create a duplicate rear pass');
  assert(outlineDepthMeshes.has(nextAvatar.children.find(node=>node.userData?.shattercaskRearOverlay)), 'replacement rear overlay participates in PNG outline depth');
  assert.equal(nextAvatar.children.find(node=>node.userData?.shattercaskRearOverlay).userData.__hobunjiPortraitOutlineParity,true,'rebuilt rear installs the same adapter');
  assert.equal(nextPortrait.material[1].visible,true,
    'replaced skinned plane restores its native rear material while it remains in the active avatar group');
  currentBodyRoot=new Group();currentBodyRoot.name='player_rebuilt_body_root';
  activeAvatar=new Group();activeAvatar.name='loading_player_avatar';currentBodyRoot.add(activeAvatar);
  window.Shattercasks.tick(.02);
  assert.equal(charge.group.parent,currentBodyRoot,'missing portrait temporarily falls back to the rebuilt character root');
  assert.equal(window.Shattercasks.debugSnapshot().backCarryMount.rootFallback,true);
  const rigidPortrait=new Group();rigidPortrait.name='npc_avatar_front_plane';rigidPortrait.isMesh=true; // Rebuilt legacy avatar lacks the skinned plane.
  rigidPortrait.position.set(0,.14,.02);
  rigidPortrait.renderOrder=2;
  rigidPortrait.material=new MeshBasicMaterial({depthTest:true,depthWrite:true,transparent:true}); // Native rigid front face must obscure the stowed geometry.
  activeAvatar.add(rigidPortrait);
  const rigidBack=new Group();rigidBack.name='npc_avatar_back_plane';rigidBack.isMesh=true; // Separate legacy back face has independent depth state.
  rigidBack.renderOrder=2;
  rigidBack.material=new MeshBasicMaterial({depthTest:true,depthWrite:true,transparent:true});
  activeAvatar.add(rigidBack);
  window.Shattercasks.tick(.02);
  assert.equal(charge.group.parent,rigidPortrait,'late-loaded rigid portrait replaces the root fallback automatically');
  assert.equal(window.Shattercasks.debugSnapshot().backCarryMount.portraitAttached,true);
  const second=window.Shattercasks.registerBurden({mapId:currentArea,scene,group:new Group(),
    id:'test-hand-burden',kind:'inertStatue',hanging:false,data:{carryable:{}}});
  const secondPart={renderOrder:0,material:new MeshBasicMaterial({transparent:false,depthTest:true,depthWrite:true})}; // Checks that held and stowed materials remain independently classified.
  second.meshColliders=[secondPart];
  assert(window.Shattercasks.pickUp(second),'hands can still carry a different burden while the back is occupied');
  assert.equal(chargePart.renderOrder,2.15,'picking up a second burden does not remove the back object x-ray');
  assert.equal(chargePart.material.transparent,true,'the back object keeps the transparent PNG queue while hands are occupied');
  assert.equal(secondPart.renderOrder,1.4,'the additional hand burden keeps its ordinary held-order layer');
  assert.equal(window.Shattercasks.isStowedSortMesh(secondPart),false,'the hand-carried burden is outside the stowed sort stage');
  assert.equal(secondPart.material.transparent,false,'hand burden does not inherit the back object blend mode');
  assert.equal(rigidBack.renderOrder,2.05,'rigid rear plane precedes the stowed burden even with another item held');
  assert.equal(rigidBack.material.depthWrite,false,'rigid rear PNG does not block the stowed burden depth');
  assert(outlineDepthMeshes.has(rigidBack),'rigid rear also participates in PNG outline depth');
  assert.equal(rigidPortrait.renderOrder,2.25,'rigid front PNG follows the stowed burden and remains opaque to it');
  assert.equal(rigidPortrait.material.depthWrite,true,'rigid front PNG retains its occluding depth');
  assert(!window.Shattercasks.stowOnBack(),'a second held burden cannot overwrite the occupied back slot');
  assert.equal(window.Shattercasks.backCarriedInfo()?.id,charge.id,'the first back burden remains untouched');
  assert(window.Shattercasks.discardBurden(second),'clear the extra hand burden before retrieving from back');
  assert.equal(secondPart.renderOrder,0,'discard restores the second Burden original render order');
  assert.equal(secondPart.material.depthWrite,true,'discard restores the second Burden depth writing');
  assert(window.Shattercasks.takeFromBack(),'tool-arch selection retrieves the same instance');
  assert.equal(rigidBack.renderOrder,2,'retrieving from the back restores the native rigid rear order');
  assert.equal(rigidBack.material.depthWrite,true,'retrieving from the back restores rear PNG depth writing');
  assert.equal(rigidPortrait.renderOrder,2,'retrieving from the back restores the native rigid front order');
  assert.equal(window.Shattercasks.debugSnapshot().held,charge.id);
  assert(originalTarget.hitbox(),'retrieval restores the held burden own hitbox, separate from stowed carrier hits');
  assert.equal(charge.group.parent,headJoint,'retrieval restores the ORIGINAL held-object mount');
  assert.equal(chargePart.renderOrder,1.4,'retrieved furniture returns to the existing held-order layer');
  assert.equal(window.Shattercasks.isStowedSortMesh(chargePart),false,'retrieval immediately clears the stowed sort role');
  assert.equal(window.Shattercasks.isStowedSortMesh(modeledPart),false,'retrieving also clears the modeled parts from the stow layer');
  assert.deepEqual(Array.from(window.Shattercasks.stowedDepthParts()),[]);
  assert.equal(chargePart.material.transparent,false,'retrieval restores the authored opaque material');
  assert.equal(chargePart.material.depthWrite,false,'hand-held furniture retains the established rear-PNG behavior');
  assert.equal(decal.renderOrder,0,'the authored decal regains its native drawing order when retrieved into the hands');
  assert.equal(lateDetail.renderOrder,0,'late-loaded decorative geometry regains its authored drawing order on retrieval');
  assert.equal(lateDetail.material.depthWrite,true,'late-loaded decorative geometry regains its original depth mode');
  assert(window.Shattercasks.stowOnBack());
  assert.equal(charge.group.parent,rigidPortrait,'restowing reattaches directly to the rebuilt portrait');
  player.health-=10; // Affliction damage alone must never trigger a back-mounted collision.
  window.Shattercasks.tick(.02);
  assert.equal(causes.length,0,'health loss without a physical hit does not detonate the burden');
  player.lastAttackReceivedAt+=500; // Same marker written by ResourceSystem.applyDamage on real impacts.
  window.Shattercasks.tick(.02);
  assert.equal(causes.length,1,'a direct impact triggers even if enhanced Health absorbs damage');
  assert.equal(causes[0],'carrier-direct-hit');
  assert.equal(chargePart.renderOrder,0,'explosion restores the stowed Burden original order');
  assert.equal(chargePart.material.transparent,false,'explosion restores the stowed Burden original material mode');
  assert.equal(chargePart.material.depthWrite,true,'explosion restores the stowed Burden original depth state');
  assert.equal(decal.renderOrder,0,'explosion restores the decal original drawing order');
  assert.equal(lateDetail.renderOrder,0,'explosion restores asynchronously loaded details');
  assert.equal(window.Shattercasks.backCarriedInfo(),null,'hit-triggered explosion clears the back slot');
  assert.equal(window.Shattercasks.getBurden(charge.id),null,'the original physical item is consumed');

  // Exercise the ACTUAL wild-crate authoring, not just a synthetic back pose:
  // a Nuhongan-height character should resolve the supplied 180-degree stow
  // in the same body-posterior frame as its held crate.
  const crateData=JSON.parse(read('docs/config/furniture-authored/looseCrate.json')); // Authored wild-crate runtime asset.
  const crate=window.Shattercasks.registerBurden({mapId:currentArea,scene,group:new Group(),
    id:'test-authored-loose-crate',kind:'looseCrate',hanging:false,data:crateData});
  assert(window.Shattercasks.pickUp(crate),'real authored crate can be held after previous back Burden was consumed');
  assert(window.Shattercasks.stowOnBack(),'real authored crate can be stowed');
  assert.equal(crate.group.parent,rigidPortrait,'real crate stows on the currently active portrait');
  const crateBack=crateData.carryable.backCarry; // Separate authored pose; the contact point must still meet the live species posterior.
  const crateContact=crate.group.localToWorld(new Vector3(
    crateBack.position.x,crateBack.position.y,crateBack.position.z));
  const expectedCrateContact=currentBodyRoot.localToWorld(new Vector3(
    crateBack.posteriorOffset.x,.19+crateBack.posteriorOffset.y,crateBack.posteriorOffset.z));
  for(const axis of ['x','y','z'])
    assert(Math.abs(crateContact[axis]-expectedCrateContact[axis])<1e-8,
      'the actual crate back contact point uses the species posterior on '+axis);
  const crateCenter=crate.group.getWorldPosition(new Vector3()); // Detects an incorrect 180-degree Z flip or Mao'ao-height offset.
  assert(Math.abs(crateCenter.y-(.19-.02+.186))<1e-8,'authored -0.186 Y moves the stowed crate below its held height');
  assert(Math.abs(crateCenter.z-(-.256))<1e-8,'the authored 180-degree stow moves the crate onto the character back');
  assert(window.Shattercasks.takeFromBack(),'the actual crate returns to hands without losing its authoring');
  assert(window.Shattercasks.discardBurden(crate),'the real crate fixture cleans up before movement tests');

  // A carried shattercask moving between rooms must never replace a static
  // shattercask with the same area-local ID, or respawn at its original source.
  const travel=window.Shattercasks.registerBurden({mapId:currentArea,scene,group:new Group(),
    id:'same-room-local-id',kind:'shattercask',hanging:false,data:{carryable:{}}});
  assert(window.Shattercasks.pickUp(travel));
  assert(window.Shattercasks.stowOnBack());
  assert.equal(travel.group.parent,rigidPortrait,'default back stow mounts to the available rigid portrait');
  const travelWorld=travel.group.getWorldPosition(new Vector3());
  const defaultPosteriorWorld=currentBodyRoot.localToWorld(new Vector3(0,.19,0)); // Even unconfigured Burdens inherit the carrier's anatomical hip.
  for(const axis of ['x','y','z'])assert(Math.abs(travelWorld[axis]-defaultPosteriorWorld[axis])<1e-8,
    'a burden without authored back coordinates defaults to the species-adjusted posterior on '+axis);
  const secondScene=new Group(); // Mimics a destination ruin with a static object using the same local ID.
  currentArea='map_back_destination';
  activeScene=secondScene;
  const incumbent=window.Shattercasks.registerBurden({mapId:currentArea,scene:secondScene,group:new Group(),
    id:'same-room-local-id',kind:'shattercask',hanging:false,data:{carryable:{}}});
  window.Shattercasks.tick(.2);
  assert.equal(window.Shattercasks.getBurden(incumbent.id,currentArea),incumbent,
    'incoming back burden may not overwrite destination static furniture');
  assert.equal(window.Shattercasks.getBurden(travel.id,currentArea),travel,
    'the back burden has its own live identity at its destination');
  assert.notEqual(travel.id,incumbent.id,'conflicting area-local IDs must be disambiguated');
  assert.equal(window.Shattercasks.getBurden('same-room-local-id','map_back_test'),null,
    'the original room no longer owns the carried object');
  assert.equal(window.Shattercasks.backCarriedInfo()?.id,travel.id);
  // The next room has not generated its static furniture yet. It must still
  // be free to generate an original Shattercask using the ordinary room ID.
  const thirdScene=new Group(); // Simulates the async load order used by authored ruin placements.
  currentArea='map_back_destination_late';
  activeScene=thirdScene;
  window.Shattercasks.tick(.2);
  assert(window.Shattercasks.getBurden(travel.id,currentArea)===travel);
  const lateStatic=window.Shattercasks.registerBurden({mapId:currentArea,scene:thirdScene,group:new Group(),
    id:'same-room-local-id',kind:'shattercask',hanging:false,data:{carryable:{}}});
  assert(lateStatic,'late static registration must remain possible');
  assert.equal(window.Shattercasks.getBurden(lateStatic.id,currentArea),lateStatic);
  assert.notEqual(travel.id,lateStatic.id,'traveling ID is independent of unspawned static ID');
  window.Shattercasks.discardBurden(travel);
  currentArea='map_back_test';
  activeScene=scene;

  // Unlike furniture, an infant must be attached to the carrier's body frame:
  // back x-ray is a DRAW ORDER, not a reason to inherit the portrait's free yaw.
  // Real physical slot accessors, including both trade container types (same persistent kind).
  assert.equal(window.Shattercasks.tradeCargoSpeedMultiplier(),1);
  const tradeA=window.Shattercasks.registerBurden({mapId:currentArea,scene,group:new Group(),id:'trade-speed-barrel',kind:'tradeBarrel',hanging:false,travels:true});
  const tradeB=window.Shattercasks.registerBurden({mapId:currentArea,scene,group:new Group(),id:'trade-speed-crate',kind:'tradeBarrel',hanging:false,travels:true});
  assert(window.Shattercasks.pickUp(tradeA));
  assert.equal(window.Shattercasks.tradeCargoSpeedMultiplier(),0.5);
  assert(window.Shattercasks.stowOnBack());
  assert.equal(window.Shattercasks.tradeCargoSpeedMultiplier(),0.5);
  assert(window.Shattercasks.pickUp(tradeB));
  assert.equal(window.Shattercasks.tradeCargoSpeedMultiplier(),0.25);
  assert(window.Shattercasks.discardBurden(tradeB));
  assert.equal(window.Shattercasks.tradeCargoSpeedMultiplier(),0.5);
  assert(window.Shattercasks.discardBurden(tradeA));
  assert.equal(window.Shattercasks.tradeCargoSpeedMultiplier(),1);
  const baby=window.Shattercasks.registerBurden({mapId:currentArea,scene,group:new Group(),
    id:'test-baby-torso-stow',kind:'familyBaby',hanging:false,invulnerable:true,
    data:{carryable:{backCarry:{
      position:{x:-.008,y:.204,z:0},rotation:{x:-174.07,y:-.94,z:171.05},
      posteriorOffset:{x:.0581,y:.282,z:-.0603},portraitAnchor:{x:0,y:0,z:0},size:1,
    }}}});
  const babyArt=new Group(); babyArt.isMesh=true; babyArt.visible=true; // A real infant plane is rendered as the carrier's back Burden.
  babyArt.material=new MeshBasicMaterial({transparent:true,depthTest:true,depthWrite:false});
  baby.group.add(babyArt);
  assert(window.Shattercasks.pickUp(baby),'one physical newborn can be picked up');
  assert(window.Shattercasks.stowOnBack(),'newborn can be stowed behind player');
  assert.equal(baby.group.parent,currentBodyRoot,'baby is a CHILD OF THE PLAYER BODY, not its independently rotating portrait');
  assert.notEqual(baby.group.parent,rigidPortrait,'a back baby is never parented to front PNG artwork');
  assert.equal(window.Shattercasks.debugSnapshot().backCarryMount.frame,'carrier-posterior','mobile diagnosis exposes the actual baby mounting frame');
  assert.equal(window.Shattercasks.debugSnapshot().backCarryMount.portraitAttached,false);
  assert(baby.group.position.z < rigidPortrait.position.z,'baby mount origin stays behind the front portrait in body-local depth');
  window.Shattercasks.tick(.2); // Existing actor sorter/x-ray policy is unchanged even though the physical parent is the torso.
  assert.equal(babyArt.renderOrder,2.15,'infant is STILL rendered between carrier rear and front PNG passes');
  const babyLocal=baby.group.position.clone();
  const babyWorld=baby.group.getWorldPosition(new Vector3());
  rigidPortrait.position.x+=.45;
  rigidPortrait.quaternion.setFromEuler(new Euler(0,Math.PI*.78,0));
  window.Shattercasks.tick(.02);
  for(const axis of ['x','y','z']) assert(Math.abs(baby.group.getWorldPosition(new Vector3())[axis]-babyWorld[axis])<1e-8,
    'independent portrait motion cannot make stowed infant orbit the carrier on '+axis);
  currentBodyRoot.quaternion.setFromEuler(new Euler(0,Math.PI*.5,0));
  currentBodyRoot.position.set(.6,.2,.3);
  window.Shattercasks.tick(.02);
  const rotatedBaby=baby.group.getWorldPosition(new Vector3());
  const expectedBaby=currentBodyRoot.localToWorld(babyLocal.clone());
  for(const axis of ['x','y','z']) {
    assert(Math.abs(rotatedBaby[axis]-expectedBaby[axis])<1e-8,'baby follows carrier torso turn on '+axis);
    assert(Math.abs(baby.group.position[axis]-babyLocal[axis])<1e-8,'turns do not rewrite the baby mount on '+axis);
  }
  assert(Math.hypot(rotatedBaby.x-babyWorld.x,rotatedBaby.z-babyWorld.z)>.01,'carrier turning moves the baby WITH its rear-facing torso');
  const previousZ=baby.group.position.z;
  baby.data.carryable.backCarry.posteriorOffset.z-=.05; // An authored edit from the Carryables panel updates this runtime revision.
  baby.data.carryable._backCarryRevision=1;
  window.Shattercasks.tick(.02);
  assert(Math.abs(baby.group.position.z-previousZ)>.04,
    'a changed rear pose must invalidate the stable torso mount instead of leaving a floating stale attachment');
  const adjustedZ=baby.group.position.z;
  window.Shattercasks.tick(.02);
  assert(Math.abs(baby.group.position.z-adjustedZ)<1e-8,'unchanged back pose does not accumulate offset across frames');
  const previousY=baby.group.position.y;
  posteriorY=.30; // Live player posterior can change on crouch / other rig presentation states.
  window.Shattercasks.tick(.02);
  assert(Math.abs(baby.group.position.y-previousY-.11)<1e-8,
    'live carrier posterior shifts the rear baby by exactly the same height, without following portrait yaw');
  posteriorY=.19; window.Shattercasks.tick(.02);
  assert(Math.abs(baby.group.position.y-previousY)<1e-8,'restoring carrier posture restores the authored mount height');
  assert.equal(window.Shattercasks.debugSnapshot().backCarryMount.bodyAttached,true,
    'mobile diagnosis confirms the physical baby is on the actual carrier frame');
  assert(window.Shattercasks.takeFromBack(),'baby can move from rear to normal hand grip');
  assert.equal(baby.group.parent,headJoint,'retrieval restores existing hand carry rig');
  assert(window.Shattercasks.stowOnBack(),'retrieved baby can be restowed');
  assert.equal(baby.group.parent,currentBodyRoot,'restowing solves the body-relative mount again, never preserving the hand pose');
  assert.equal(window.Shattercasks.debugSnapshot().backCarryMount.frame,'carrier-posterior');
  assert(window.Shattercasks.discardBurden(baby),'test infant leaves no carried burden after cleanup');
  rigidPortrait.position.x-=.45;
  rigidPortrait.quaternion.setFromEuler(new Euler(0,0,0));
  currentBodyRoot.quaternion.setFromEuler(new Euler(0,0,0));
  currentBodyRoot.position.set(0,0,0);

  const bomb=window.Shattercasks.registerBurden({mapId:'map_back_test',scene,group:new Group(),
    id:'test-back-witch-bomb',kind:'hronalWitchBomb',hanging:false,data:{carryable:{}}});
  bomb.fuseSeconds=2;bomb.spawnedAtMs=clock;
  assert(window.Shattercasks.pickUp(bomb));
  assert(window.Shattercasks.stowOnBack());
  const blasts=[]; // Captures the original witch-bomb blast options without requiring Three.js geometry rendering.
  window.Shattercasks={...window.Shattercasks,
    applyBlast:(mapId,x,z,options)=>blasts.push({mapId,x,z,options}),
    triggerBurdenBlastAt:()=>0,
  };
  vm.runInNewContext(read('docs/js/hronal-witch-bombs.js'),context,{filename:'hronal-witch-bombs.js'});
  clock+=1500;
  window.HronalWitchBombs.tick(.02);
  assert.equal(blasts.length,0,'stowing a witch-bomb does not pause or prematurely trigger its fuse');
  assert(window.HronalWitchBombs.debugSnapshot().activeBombs[0].remainingSeconds>0);
  activeScene=null; // The fuse explosion's world logic must work even if the rendered scene is unavailable.
  clock+=800;
  window.HronalWitchBombs.tick(.02);
  assert.equal(blasts.length,1,'fuse triggers exactly once while the bomb is back-carried');
  assert.equal(blasts[0].x,player.x/64,'blast is centered exactly on the carrier X coordinate');
  assert.equal(blasts[0].z,player.y/64,'blast is centered exactly on the carrier Z coordinate');
  assert.equal(window.Shattercasks.backCarriedInfo(),null,'expired bomb is removed from the back');
}

testEditorAuthoring();
testCarryableTabBoot();
testCarryableAutomaticAvatarPreview();
testRuntime().then(() => console.log('PASS back-carried burdens: live portrait selection, deadzone parenting, carrier collision, transitions, rebuilds, explosions, editor')).catch(error => { console.error(error); process.exitCode = 1; });
