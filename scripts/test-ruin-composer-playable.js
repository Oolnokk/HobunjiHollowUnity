#!/usr/bin/env node
'use strict';
// Integration contract: materialize a real RuinComposer plan through the same gameplay
// interfaces (authored pieces, plinth controls, rope hooks, Witch-bomb tubes and enemy encounters).
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const C=require('../docs/js/ruin-composer.js');
globalThis.window=globalThis;
globalThis.RuinComposer=C;
class Group {
  constructor(){this.children=[];this.userData={};this.position={x:0,y:0,z:0,set(x,y,z){this.x=x;this.y=y;this.z=z;}};this.rotation={y:0};this.parent=null;this.isObject3D=true;}
  add(item){item.parent?.remove(item);item.parent=this;this.children.push(item);}
  remove(item){const index=this.children.indexOf(item);if(index>=0){this.children.splice(index,1);item.parent=null;}}
}
class BoxGeometry { constructor(...size){this.size=size;this.disposed=false;} dispose(){this.disposed=true;} }
class MeshBasicMaterial { constructor(options){this.color=options.color;this.disposed=false;} dispose(){this.disposed=true;} }
class Mesh extends Group {constructor(geometry,material){super();this.geometry=geometry;this.material=material;}}
globalThis.THREE={Group,Mesh,BoxGeometry,MeshBasicMaterial};

const nodes=new Map(); // Verifies the native puzzle registration receives the correct authored piece and override.
const ropes=new Map(); // Records the exact ruin rider rope registered for burden use and subsequent disposal.
let ropeRuntimeReady=false; // Simulates the native V50 traversal runtime initializing after the composed wing mounts.
const surfaces=new Map(), pits=new Map(); // Verifies solid shore support and explicit chasm fall volume.
const encounters=new Map(); // Verifies encounter receives world coordinates, not local room coordinates.
const statuary=new Map(), tubes=new Map(); // Verifies Key Statue and Witch-bomb dispenser registration.
const toast=[]; // Captures contextual in-game feedback from action presses.
const rangedTargets=new Set(); // The existing ranged interception registry owns each composed switch and its cleanup.
let dispenseRequests=0; // Counts ranged-only activation of the authored witch-bomb factory.
let rangedRuntimeReady=true; // Simulates the V50 ranged runtime becoming ready after a composed wing has already mounted.
globalThis.DynamicSurfaces={
  registerSurface(entry){surfaces.set(entry.id,entry);},
  registerPit(entry){pits.set(entry.id,entry);},
  clearScope(scope){for(const map of [surfaces,pits])for(const [id,r] of map)if(r.scope===scope)map.delete(id);},
};
globalThis.AuthoredFurniture={
  async load(key){
    const filename=path.join(__dirname,'../docs/config/furniture-authored',key+'.json');
    return JSON.parse(fs.readFileSync(filename,'utf8'));
  },
  buildGroup(data){
    const group=new Group();
    group.userData.furniturePuzzle=data.puzzle||null;
    group.userData.authoredFurnitureKey=data.key;
    group.userData.meshById=new Map(data.parts.map(part=>[part.id,{}]));
    return group;
  },
};
globalThis.FurniturePuzzleRuntime={
  registerNode(mapId,record,group,options={}){
    if(!group.userData.furniturePuzzle)return false;
    group.userData.furniturePuzzle={...group.userData.furniturePuzzle,...record.puzzle};
    nodes.set(record.id,{mapId,record,group,setBlocked:options.setBlocked});
    if(group.userData.furniturePuzzle.role==='mechanism')
      options.setBlocked?.(record,group.userData.furniturePuzzle.blocksMovement!==false);
    return true;
  },
  unregisterNode(_mapId,id){return nodes.delete(id);},
  getNode(_mapId,id){return nodes.get(id)?.group||null;}, // Offering reward unlock reads the real puzzle completion flag.
  burdenPlateButtons:(_mapId,id)=>[{label:'Insert Key Statue',action:'obj_burden_plate_'+id,allowed:true}],
  keyStatueButtons:(_mapId,id)=>[{label:'Take Key Statue',action:'obj_key_statue_'+id,allowed:true}],
  interactBurdenPlate:()=>({ok:true,message:'Burden plinth engaged.'}),
  interactKeyStatue:()=>({ok:true,message:'Key Statue acquired.'}),
};
globalThis.HangingRopes={
  registerRope(){throw new Error('Composed ruin ropes must not start a second outdoor rope controller');},
};
globalThis.HronalWitchBombs={
  registerDispenser(_map,id,root){tubes.set(id,root);return true;},
  dispenseFromMechanism:async()=>{dispenseRequests++;return {id:'witch-bomb-test'};},
};
globalThis.DevRandomRuinSimplePuzzles={
  hasActiveRuinState(){return ropeRuntimeReady;},
  addFurnitureRope(spec,mount){
    assert(ropeRuntimeReady && mount,'rope can only register into the live ruin traversal runtime');
    const rope={...spec,attached:false,burden:null}; // Shared instance that would be adopted by HangingRopes in production.
    ropes.set(rope.id,rope);
    return rope;
  },
  removeFurnitureRope(rope){return ropes.delete(rope.id);},
  registerExternalProjectileTarget(target){if(!rangedRuntimeReady)return null;rangedTargets.add(target);return ()=>rangedTargets.delete(target);},
};
globalThis.KeyStatues={registerDispenser(_map,id,root,_puzzle,options={}){statuary.set(id,{root,feedPlinthId:options.feedPlinthId,statueVisual:options.statueVisual});return true;}};
const burdens=new Map(),rewardChests=[]; // Tracks the optional physical Shattercask source and its reward chest.
globalThis.Shattercasks={
  registerHangingBurden(options){const burden={...options,exploded:false};burdens.set(burden.id,burden);return burden;},
  discardBurden(burden){burden.exploded=true;burden.group?.parent?.remove(burden.group);burdens.delete(burden.id);return true;},
};
globalThis.DevRandomRuinDungeonChests={
  create(options){
    const group=new Group();options.parent.add(group);
    const chest={...options,group,opened:false,control:{kind:'dungeonChest',label:()=>'Open bonus chest',onPress:()=>true}};
    rewardChests.push(chest);return chest;
  },
};
globalThis.RuinEncounters={
  create(options){encounters.set(options.id,options);return options;},
  remove(id){return encounters.delete(id);},
};
const Playable=require('../docs/js/ruin-composer-playable.js');
function makeRecord(){
  const cols=18,rows=20; // Existing V50 footprint used to prove the wing only appends to the map.
  const grid=Array.from({length:rows},()=>Array.from({length:cols},()=>({type:'grass'})));
  const floorSet=new Set(['1,1']);
  const scene=new Group();
  return {cols,rows,grid,floorSet,mapData:{cols,rows,floor:[[1,1]]},scene,spawn:{x:1.5,z:1.5}};
}
const mkTile=walkable=>({type:walkable?'grass':'rock'});
(async()=>{
  const rec=makeRecord(),existing=rec.grid[1][1];
  const seed=3;
  const {composition}=Playable.plan(seed);
  assert.equal(composition.ok,true,'the full defence + crossing trial must solve');
  const wing=await Playable.mount({rec,ruin:{},seed,mapId:'map_i_dev_random_ruin',scope:'composed_test',makeTile:mkTile,
    originX:3,originZ:24,DynamicSurfaces:DynamicSurfaces,THREE,isCurrent:()=>true,
    showToast:(message,ok)=>toast.push([message,ok])});
  assert(wing.ok && wing.placed===composition.records.filter(r=>!r.marker).length,'all planned furniture must exist in the scene');
  assert.strictEqual(rec.grid[1][1],existing,'composing a wing must not alter the V50 grid');
  assert(rec.cols>18 && rec.rows>20 && rec.mapData.cols===rec.cols && rec.mapData.rows===rec.rows,'the live map was expanded');
  assert(rec.floorSet.has('4,32'),'the near bank is part of the navigable map');
  const gap=rec.grid[32][13]; // World x=13.5 = wing x=10.5, inside the gap.
  assert(gap.bottomless && gap.type==='grass','the pit permits physical entry but destroys falling burdens');
  assert([...pits.values()].some(p=>p.scope==='composed_test'),'a real DynamicSurfaces chasm pit is registered');
  assert.equal([...surfaces.values()].filter(s=>s.scope==='composed_test').length,2,'both banks have floor support');
  const pillar=composition.records.find(r=>r.piece==='crackedPillar');
  const pillarNode=nodes.get(pillar.id);
  assert(pillarNode,'pillar is registered as a blast-reactive puzzle mechanism');
  assert.equal(pillarNode.group.position.x,3+pillar.x);
  assert(Math.abs(pillarNode.group.rotation.y+Math.PI/2)<.001,'the falling shaft faces straight across the chasm');
  const footCol=Math.floor(3+pillar.x+2),footRow=Math.floor(24+pillar.z); // The upright base occupies the far bank, never the abyss.
  const originalFoot=rec.grid[footRow][footCol];
  assert.equal(originalFoot.type,'rock','an upright pillar blocks native walking and ground enemy paths');
  pillarNode.setBlocked(pillarNode.record,false); // Real FurniturePuzzleRuntime does this at collisionOpenProgress.
  assert.equal(rec.grid[footRow][footCol].type,'grass','a toppled pillar releases the far-bank collision tile');
  assert.equal(pillarNode.group.userData.furniturePuzzle.standingSurface?.partId,'part_mvzye4ag_g0i3g');
  assert.equal(ropes.size,0,'an early-mounted wing defers rope registration until the ruin traversal runtime is ready');
  assert.equal(wing.update(),false);
  assert.equal(ropes.size,0,'retries before player entry do not create an outdoor-only rope');
  ropeRuntimeReady=true;
  assert.equal(wing.update(),false);
  assert(ropes.size>0 && [...ropes.values()].every(r=>r.anchor && Number.isFinite(r.length)),
    'composed rope mounts register with the real ruin airborne rider data shape');
  const initialRopeCount=ropes.size; // Confirms update idempotence while V50 continues to tick.
  wing.update();
  assert.equal(ropes.size,initialRopeCount,'repeated ticks never create duplicate ropes');
  assert.equal(tubes.size,1,'Witch-bomb tubes are registered with the live factory');
  assert.equal(statuary.size,1,'Key Statue mount is registered with the live factory');
  assert.equal(wing.feedPlinthId,composition.records.find(r=>r.piece==='plinth').id,'the composer publishes its own defense plinth as the statue destination');
  assert.equal([...statuary.values()][0].feedPlinthId,wing.feedPlinthId,'the dispenser always feeds its own Key Statue plinth');
  assert.equal([...statuary.values()][0].statueVisual,'harlyaoGhostArmy','composed defense statue uses the army carving');
  assert.equal(encounters.size,1,'defence spawners create exactly one live encounter');
  const enc=[...encounters.values()][0];
  assert(enc.spawners.every(s=>s.x>3+12.9 && s.z>=24),'enemy spawners are translated into world coordinates');
  assert(nodes.get(composition.records.find(r=>r.piece==='plinth').id).group.userData.furniturePuzzle.channel.startsWith('Trial-Plinth-'),'plinth inputs do not switch unrelated V50 mechanisms');
  assert(nodes.get(composition.records.find(r=>r.piece==='bombDispenser').id).group.userData.furniturePuzzle.channel.startsWith('Trial-Bomb-'),'bomb tube uses an independent activation channel');
  assert.equal(nodes.get(wing.feedPlinthId).record.encounterDrivenPress,true,'composed defense plinth uses the encounter clock');
  assert.equal(nodes.get(wing.feedPlinthId).group.userData.furniturePuzzle.motion.durationSeconds,60);
  assert.equal(wing.controls.length,2,'only the Key Statue and plinth expose contextual interactions');
  assert(!wing.controls.some(control=>control.kind==='composed-bombDispenser'),'the bomb tube never exposes an Action 1 prompt');
  assert.equal(rangedTargets.size,1,'each composed witch-bomb tube has one nearby registered projectile target');
  const target=[...rangedTargets][0];
  assert(target.hittable() && target.object?.name.includes('witch_bomb_projectile_target'));
  const switchPoint=target.object.parent?.position,tubePoint=tubes.values().next().value.position;
  assert(Math.hypot(switchPoint.x-tubePoint.x,switchPoint.z-tubePoint.z)>1,
    'the projectile glyph is a distinct nearby fixture, not part of the ceiling tube');
  await target.onHit();assert.equal(dispenseRequests,1,'hitting the glyph activates the actual tube');
  for(const control of wing.controls) {
    assert(control.point && control.promptRoot && typeof control.onPress==='function','mobile/controller action has a world-space owner');
    const response=await control.onPress();
    assert(response.ok,'a gameplay interaction resolves through its runtime');
  }
  assert.equal(toast.length,2,'only the two retained interactions produce toast messages');
  wing.dispose();
  assert.equal(rec.grid[footRow][footCol].type,'grass','undoing the wing restores the original V50 tile instead of leaving a phantom obstacle');
  assert.equal(nodes.size,0,'furniture puzzle graph is cleaned up on exit');
  assert.equal(ropes.size,0,'the rope runtime is cleaned up');
  assert.equal(rangedTargets.size,0,'wing teardown unregisters every externally wired projectile switch');
  assert.equal(encounters.size,0,'the defence encounter is cleaned up');
  assert.equal(surfaces.size,0);assert.equal(pits.size,0);
  assert.equal(rec.scene.children.length,0,'wing geometry is detached from the game scene');
  wing.dispose(); // Idempotent: reroll and ruin exit may both request disposal.
  // The original Burden Plinth is separately authored from the long Key Statue defense plinth.
  // Its own replenishable Key Statue dispenser supplies it; completion (not mere placement) unlocks a bonus chest exactly once.
  const bonusRec=makeRecord(),revealed=[];
  rangedRuntimeReady=false; // Cover a composed wing mounted before the native projectile interceptors initialize.
  const bonus=await Playable.mount({rec:bonusRec,ruin:{theme:'hronal'},seed,archetype:'trialHall',burdenOffering:true,
    mapId:'map_i_dev_random_ruin',scope:'bonus_test',makeTile:mkTile,DynamicSurfaces,THREE,originX:3,originZ:24,
    addControl:control=>revealed.push(control),isCurrent:()=>true});
  assert(bonus.offering,'full trial can include the separately authored generic Burden Plinth');
  assert.equal(rangedTargets.size,0,'the bomb target cannot register while V50 projectile handling is unavailable');
  rangedRuntimeReady=true;
  bonus.update();
  assert.equal(rangedTargets.size,1,'the later wing update installs its deferred external ranged target');
  const offering=[...nodes.entries()].find(([id])=>id.startsWith('composed_offering_'));
  assert(offering&&offering[1].group.userData.furniturePuzzle.requiredBurdenKind==='keyStatue');
  const feed=[...statuary.entries()].find(([id])=>id.startsWith('composed_offering_')&&id.endsWith('_dispenser')); // The bonus plinth owns a different statue source from the defense.
  assert(feed&&feed[1].feedPlinthId===offering[0],'the short plinth is fed by its own replaceable dispenser');
  assert.equal(feed[1].statueVisual,'harlyaoGhostArmy','short offering puzzle uses the same army carving');
  assert(bonus.controls.some(control=>control.kind==='composed-offering-dispenser'),'the dispenser is accessible from the normal world interaction list');
  assert.equal(rewardChests.at(-1).group.visible,false,'reward starts genuinely hidden');
  assert.notEqual(offering[1].record.encounterDrivenPress,true,'optional ordinary offering retains its authored animation clock');
  assert.equal(bonus.update(),false,'merely registering a plinth does not unlock a chest');
  const action=bonus.controls.find(c=>c.kind==='composed-burden-offering');
  assert(action&& (await action.onPress()).ok,'the bonus plinth is interactive through normal gameplay');
  offering[1].group.userData.burdenPlateComplete=true; // Same flag set by FurniturePuzzleRuntime only after its real motion ends.
  assert.equal(bonus.update(),true);assert.equal(bonus.update(),false,'completion only unlocks once');
  assert.equal(rewardChests.at(-1).group.visible,true);
  assert.equal(revealed.length,1);assert.equal(revealed[0].kind,'dungeonChest');
  bonus.dispose();
  assert.equal(rangedTargets.size,0,'optional offerings do not leak the bomb tube target');
  assert(!nodes.has(feed[0]),'ruin exit unregisters the bonus dispenser node');
  assert.equal(bonusRec.scene.children.length,0);

  // A defense-only vault is a separate generator archetype: no phantom chasm or inaccessible reward floor.
  const vaultRec=makeRecord();
  const vault=await Playable.mount({rec:vaultRec,ruin:{theme:'hronal'},seed,archetype:'vaultHall',
    mapId:'map_i_dev_random_ruin',scope:'vault_test',makeTile:mkTile,DynamicSurfaces,THREE,originX:3,originZ:24});
  assert.equal(vault.composition.archetype,'vaultHall');
  assert(vault.composition.records.some(r=>r.piece==='plinth'));
  assert(!vault.composition.records.some(r=>r.piece==='crackedPillar'),'a vault-only encounter does not need a falling bridge');
  assert.equal(pits.size,0,'a vault-only hall has no invisible lethal gap');
  assert.equal([...surfaces.values()].filter(x=>x.scope==='vault_test').length,1,'a vault-only hall has one continuous support plane');
  assert(vaultRec.floorSet.has('15,32'),'defense-only center is walkable, not a former chasm');
  vault.dispose();

  const before=makeRecord();
  const nativeLoad=AuthoredFurniture.load;
  AuthoredFurniture.load=async key=>key==='ruinPillarBridge'?null:nativeLoad(key);
  await assert.rejects(()=>Playable.mount({rec:before,ruin:{},seed,mapId:'map_i_dev_random_ruin',scope:'missing_asset',makeTile:mkTile,
    DynamicSurfaces,THREE}),/Missing authored ruin piece/);
  assert.equal(before.rows,20,'an asset failure leaves the existing room untouched');
  assert.equal(before.scene.children.length,0);
  AuthoredFurniture.load=nativeLoad;
  // A saved completed defence chamber still has its authored hardware but
  // must not re-register a dispenser, controls, or a second enemy encounter.
  const LayerDefense=require('../docs/js/ruin-layer-defense.js');
  const completedParent=new Group(),beforeNodes=nodes.size,beforeEncounters=encounters.size,beforeStatues=statuary.size;
  let completionCalls=0,controlCalls=0;
  const runtime={...FurniturePuzzleRuntime,applyMechanism(node,progress){node.userData.puzzleProgress=progress;}};
  const restored=LayerDefense.create({THREE,parent:completedParent,room:{x:0,z:0,w:18,d:18},id:'restored-defence',y:8,
    isActive:()=>false,getPlayerY:()=>8,onSolved:()=>completionCalls++,addControl:()=>controlCalls++,
    FurniturePuzzleRuntime:runtime,RuinComposer:C});
  restored.restorePuzzle();restored.restorePuzzle();
  restored.tick(.05);
  assert.equal(restored.ready,false,'inactive completed defence does not allocate furniture every frame');
  restored.animate(.05);
  await new Promise(resolve=>setImmediate(resolve));
  assert(restored.solved&&restored.ready,restored.error);
  assert(completedParent.children[0].children.length>0,'the cleared room restores physical authored furniture');
  assert(completedParent.children[0].children.some(node=>node.userData.puzzleProgress===1),'the restored plinth is posed completed');
  assert.equal(nodes.size,beforeNodes,'completed furniture has no live puzzle registration');
  assert.equal(encounters.size,beforeEncounters,'a saved defence must not spawn combat again');
  assert.equal(statuary.size,beforeStatues,'a saved defence must not register a replenishing payload');
  assert.equal(completionCalls,0);assert.equal(controlCalls,0);
  restored.dispose();
  assert.equal(completedParent.children.length,0,'restored visual assets are released on exit');
  console.log('ok test-ruin-composer-playable');
})().catch(error=>{console.error(error);process.exitCode=1;});

