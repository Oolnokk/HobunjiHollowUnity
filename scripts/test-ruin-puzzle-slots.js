'use strict';
// Generation-only shared slot contract plus actual chamber plan producers.
const assert=require('node:assert/strict');
const Slots=require('../docs/js/ruin-puzzle-slots.js');
const Challenges=require('../docs/js/ruin-layer-challenges.js');
const LayerPlan=require('../docs/js/ruin-layer-plan.js');
const Composer=require('../docs/js/ruin-composer.js');
const {planLayout}=require('../docs/js/dev-ruin-find-blocks.js');
const room={id:'slot-test',x:0,z:0,w:14,d:14};
const key=p=>p.x+','+p.z;
{
  const allocator=Slots.create(room,{seed:31,start:{x:2,z:7},walkable:p=>!(p.x>6.5&&p.x<7.5)});
  assert(allocator.isReached({x:2,z:7}));
  assert(!allocator.isReached({x:11,z:7}),'a static wall separates the far bank');
  assert.equal(allocator.reserve({x:11,z:7},{id:'unreachable',hx:.4}),null);
  assert.equal(allocator.reserve({x:6.6,z:7},{id:'unsupported',hx:.6}),null);
  const site=allocator.pick({id:'real-site',hx:.4,solid:true});
  assert(site&&site.approach&&allocator.validate());
  assert.equal(allocator.reserve(site,{id:'overlap',hx:.2}),null);
  assert.equal(allocator.snapshot().length,1,'rejected reservation leaves no residue');
}
{
  const cliff=Slots.create(room,{seed:1,start:{x:2,z:7},heightAt:p=>p.x<7?0:1.5});
  assert(!cliff.isReached({x:11,z:7}),'different height islands cannot be reached through a sheer cliff');
  const gentle=Slots.create(room,{seed:1,start:{x:2,z:7},heightAt:p=>p.x*.3});
  assert(gentle.isReached({x:11,z:7}),'ordinary step-sized height transitions remain traversable');
}
{
  // Endpoints on both sides are standable, but the traversed segment hits a
  // narrow unsupported seam that never intersects a half-grid node.
  const seam=Slots.create(room,{seed:2,playerRadius:.05,start:{x:2,z:7},
    walkable:p=>Math.abs(p.x-7)>.035});
  assert(!seam.isReached({x:11,z:7}),'the flood cannot step across a thin unsupported seam');
  const ridge=Slots.create(room,{seed:2,playerRadius:.05,start:{x:2,z:7},
    heightAt:p=>Math.abs(p.x-7)<.035?1.5:0});
  assert(!ridge.isReached({x:11,z:7}),'a sheer ridge between nodes cannot be stepped over');
  const offGrid=Slots.create(room,{seed:2,playerRadius:.05,start:{x:2,z:7},
    heightAt:p=>Math.hypot(p.x-5,p.z-5)<.08?1.5:0});
  assert(!offGrid.isReached({x:5,z:5}),'off-grid mechanism on an isolated raised patch is unreachable');
  assert.equal(offGrid.walkDistance({x:5,z:5}),Infinity);
  // A solid thinner than lattice spacing still obstructs a swept connection.
  const pillar=Slots.create({x:0,z:0,w:5,d:3},{seed:2,playerRadius:.05,protectDoors:false,
    start:{x:.75,z:1.5},walkable:p=>p.z>1.19&&p.z<1.81});
  assert(pillar.isReached({x:4.25,z:1.5}));
  assert(pillar.reserve({x:2,z:1.5},{hx:.025,hz:.26,solid:true,approach:false,margin:0}));
  assert(!pillar.isReached({x:4.25,z:1.5}),'solid fixture between nodes blocks the route');
}
{
  // Native floor-only fire puzzles must also use the shared allocator, not the old
  // nearest-to-center/farthest-corner selectors. Extract the actual decision seam.
  const fs=require('node:fs'),vm=require('node:vm');
  const source=fs.readFileSync(require.resolve('../docs/js/dev-random-ruin-dungeon-fire.js'),'utf8');
  const window={THREE:{},DevRandomRuinSimplePuzzles:{registerComposer(){}},RuinPuzzleSlots:Slots};
  vm.runInNewContext(source.replace("  SP.registerComposer({id:'dungeonFire'", "  window.chooseFireSlot=choosePoint;\n  SP.registerComposer({id:'dungeonFire'"),{window});
  const floorSet=new Set();
  for(let z=0;z<14;z++)for(let x=0;x<14;x++)if(x!==7)floorSet.add(x+','+z);
  const kit={roomBounds:()=>({minX:0,maxX:14,minZ:0,maxZ:14}),sampleSupport:(x,z)=>floorSet.has(Math.floor(x)+','+Math.floor(z))?{y:0}:null};
  const sites=new Set();
  for(let seed=1;seed<=25;seed++){
    const context={seed,floorSet,spawn:{x:1.5,z:7.5},meta:{rooms:[room]}};
    const fire=window.chooseFireSlot(kit,context,room,'center');
    assert(fire&&fire.x<7,'source stays on the physically reachable entrance bank');
    sites.add(key(fire));
  }
  assert(sites.size>10,'native fire-source position also varies by seed');
}
const kinds=['pressurePlate','timedMelody','melodyEcho','dungeonFire','glyphObelisk','ceilingRailTargets','fireSconces','cavePressurePlate'];
let count=0,raised=0,groundSconces=0;
for(const kind of kinds){
  const seen=new Set();
  for(let seed=1;seed<=80;seed++){
    const cave=['fireSconces','cavePressurePlate'].includes(kind);
    const r=cave?{...room,w:9,d:9}:room;
    const options={ruinSeed:seed,authoredCliffDoor:cave,layeredWing:!cave,sconceCount:4};
    const p=Challenges.planRoomSlots(r,kind,options);
    if(seed===1)assert.deepEqual(p,Challenges.planRoomSlots(r,kind,options),'fixed seed reproduces the layout');
    assert(p.reservations.length>0&&p.attempt<=12);
    for(const a of p.reservations){assert(a.x-a.hx>=r.x&&a.x+a.hx<=r.x+r.w&&a.z-a.hz>=r.z&&a.z+a.hz<=r.z+r.d);}
    for(let i=0;i<p.reservations.length;i++)for(let j=i+1;j<p.reservations.length;j++){
      const a=p.reservations[i],b=p.reservations[j];
      assert(Math.abs(a.x-b.x)>=a.hx+b.hx||Math.abs(a.z-b.z)>=a.hz+b.hz,'mechanisms do not overlap');
    }
    if(p.fire){assert(Slots.distance(p.fire,p.seal)>=8);if(p.fire.rise){assert.equal(p.fire.steps.length,4);raised++;}}
    if(p.rail){const r=p.rail;assert(r.alongX?r.hx>=r.distance+.45:r.hz>=r.distance+.45);}
    if(p.pillars){assert.equal(p.pillars.filter(x=>x.hidden).length,3);assert(p.pillars.every(x=>x.side>=0));}
    if(p.sconces){assert.equal(p.sconces.length,4);assert(p.sconces.every(s=>s.z<6.2));if(p.sconces.every(s=>!s.mounted))groundSconces++;}
    seen.add(JSON.stringify(p.reservations.map(key)));count++;
  }
  assert(seen.size>=10,kind+' has meaningful seed-dependent variety');
}
assert(raised>0&&groundSconces>0,'height and mounted/ground variation both occur');
let generated=0;
// The real layered generator provides the actual room sizes, entrances, and IDs.
for(let seed=1;seed<=100;seed++){
  const plan=LayerPlan.compose({seed,anchorX:320,anchorZ:320,...LayerPlan.tierOptions(['cave','hole','lich'][seed%3])});
  assert(plan.ok);
  for(const f of plan.floors)for(const w of f.wings)for(const r of w.rooms){
    if(!kinds.includes(r.challenge))continue;
    const cx=r.x+r.w/2,cz=r.z+r.d/2;
    const slotStart={x:w.side==='E'?r.x+.65:w.side==='W'?r.x+r.w-.65:cx,z:w.side==='S'?r.z+.65:w.side==='N'?r.z+r.d-.65:cz};
    assert(Challenges.planRoomSlots(r,r.challenge,{ruinSeed:seed,id:r.id,layeredWing:true,slotStart}));
    generated++;
  }
}
for(let seed=1;seed<=100;seed++)assert(planLayout({...room,w:18,d:18},seed),'compound push proof must still work through the shared lattice');
const dispenserSites=new Set();
for(let seed=1;seed<=20;seed++){
  const result=Composer.compose(Composer.rooms.hall(),{archetype:'vaultHall',seed});
  assert(result.ok,result.reason);
  const supply=result.records.find(r=>r.piece==='statueDispenser'),plinth=result.records.find(r=>r.piece==='plinth');
  assert(Slots.distance(supply,plinth)>=2.19&&Slots.distance(supply,plinth)<=7.51);
  dispenserSites.add(key(supply));
}
assert(dispenserSites.size>=8,'statue dispenser is no longer at one authored offset');
console.log('PASS shared puzzle slots: '+count+' family plans, '+generated+' actual wing stages, 100 compound proofs, '+raised+' raised sources, '+groundSconces+' ground-only cave sconce plans, '+dispenserSites.size+' statue supply sites');
