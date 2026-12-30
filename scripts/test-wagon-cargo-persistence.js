'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

// Use real wagon slot, garage save, and burden lifecycle code; stub only the
// renderer and world storage. A new VM represents reloading the page.
const read = file => fs.readFileSync(file, 'utf8');
class Vector3 {
  constructor(x=0,y=0,z=0) { this.set(x,y,z); }
  set(x,y,z) { Object.assign(this,{x,y,z}); return this; }
  copy(p) { return this.set(p.x,p.y,p.z); }
}
class Group {
  constructor() {
    this.isObject3D=true; this.position=new Vector3(); this.children=[]; this.userData={};
    this.quaternion={identity(){}}; this.scale={setScalar(){}}; this.parent=null;
  }
  add(o) { o.parent?.remove(o); this.children.push(o); o.parent=this; }
  remove(o) { this.children=this.children.filter(c=>c!==o); o.parent=null; }
  traverse(fn) { fn(this); this.children.forEach(c=>c.traverse(fn)); }
  updateWorldMatrix() {}
  getWorldPosition(out) {
    out.copy(this.position);
    for(let p=this.parent;p;p=p.parent)out.set(out.x+p.position.x,out.y+p.position.y,out.z+p.position.z);
    return out;
  }
  getWorldScale(out) { return out.set(1,1,1); }
}
class Box3 {
  constructor() { this.min=new Vector3(); }
  setFromObject(o) { o.getWorldPosition(this.min); return this; }
}
const initial = () => ({wagons:[{id:'a',name:'A'},{id:'b',name:'B'}],storage:new Map(),writes:0});
function boot(memory) {
  let scene=new Group(), area='farm', now=1000, loadGate=null;
  const player={x:10,y:10};
  const window = {
    THREE:{Group,Vector3,Box3},
    __hobunjiPlayerProfile:{worldId:'test'},
    GridTileAccessors:{getCurrentArea:()=>area,getActiveScene:()=>scene},
    Combat:{deps:{player,TILE:1,getCurrentArea:()=>area,getActiveScene:()=>scene}},
    AuthoredFurniture:{
      async load(key) { if(loadGate) await loadGate; return {key,carryable:{}}; },
      buildGroup:()=>new Group(),
    },
  };
  const context=vm.createContext({
    window, console, structuredClone, performance:{now:()=>now},
    localStorage:{getItem:k=>memory.storage.get(k)||null,setItem:(k,v)=>memory.storage.set(k,v)},
  });
  for(const file of ['docs/js/shattercasks.js','docs/js/vehicles/vehicle-defs.js','docs/js/vehicles/wagon-sim.js',
    'docs/js/vehicles/wagon-deck.js','docs/js/vehicles/wagon-garage.js','docs/js/crate-piles.js'])vm.runInContext(read(file),context);
  // Exercise the real spawn/restore slot helpers without needing a GPU wagon model.
  vm.runInContext(read('docs/js/vehicles/wagon-prototype.js').replace(/\}\)\(\);\s*$/, `
    window.testRig = {
      attach(d,r) { deps=d; rig=r; }, restoreCargo, unload, trackCargo, flushCargoBeforeUnloading,
    };
  })();`),context);
  window.WagonGarage.init({
    loadWagons:()=>structuredClone(memory.wagons),
    saveWagons:list=>{memory.wagons=structuredClone(list);memory.writes++;return true;},
  });
  const deps={player,TILE:1,worldId:()=> 'test',getCurrentArea:()=>area,getActiveScene:()=>scene,showToast(){}};
  const api=window.WagonPrototype, burdens=window.Shattercasks;
  let rig;
  function attach(id='a') {
    const record=window.WagonGarage.get(id);
    const cargo=Array(4).fill(null), anchors=cargo.map(()=>new Group());
    anchors.forEach(a=>scene.add(a));
    rig={world:'test',area,scene,record,anchors,cargo,
      cargoData:cargo.map((_,i)=>record.cargo?.[i]||null),cargoRestoring:new Set(),cargoRetryAt:0,cargoDirty:false,
      sim:window.WagonSim.create(10,10,0,window.VehicleDefs.wagon,window.VehicleDefs.drafts.uumkaoii),
      group:new Group(),fx:{root:new Group()},audio:{stop(){}},
    };
    window.testRig.attach(deps,rig);
    return rig;
  }
  return {window,api,burdens,attach,restore:()=>window.testRig.restoreCargo(),
    unload:()=>window.testRig.unload(),track:()=>window.testRig.trackCargo(false),
    advance:()=>{now+=1001;},
    setArea(id){area=id;scene=new Group();return scene;},
    gate(p){loadGate=p;},get scene(){return scene;},
    make(kind,id){return burdens.registerBurden({id,kind,group:new Group(),hanging:false,scene,mapId:area});},
  };
}
const settle = () => new Promise(resolve=>setImmediate(resolve));

test('owned wagon slots survive reload, remain individual, and clear on pickup or destruction', async () => {
  const memory=initial(), first=boot(memory), rig=first.attach();
  const source=first.make('shattercask','original_charge');
  assert.equal(first.burdens.pickUp(source),true);
  assert.equal(first.api.loadBurden(),true);
  const index=rig.cargo.indexOf(source), id=source.id;
  assert.ok(id.startsWith('wagon_cargo_'));
  assert.equal(memory.wagons[0].cargo[index].id,id);
  assert.ok(JSON.parse(memory.storage.get('hobunji.shattercasks.v1:test|1')).includes('farm:original_charge'));
  assert.equal(memory.wagons[1].cargo,undefined);
  const writes=memory.writes;
  for(let i=0;i<100;i++)first.track();
  assert.equal(memory.writes,writes,'stationary cargo does not serialize every frame');

  const second=boot(memory), loaded=second.attach();
  second.restore();second.restore();
  await settle();
  const item=loaded.cargo[index];
  assert.ok(item);
  assert.equal(item.id,id);
  assert.equal(item.group.parent,loaded.anchors[index]);
  assert.equal(item.plinthAttached,true);
  assert.equal(second.burdens.getBurden(id),item);
  assert.equal(second.burdens.activeBurdenRecords().length,1);
  assert.equal(second.api.unloadCargo(),true);
  assert.equal(memory.wagons[0].cargo[index],null);
  assert.equal(second.burdens.heldBurdenInfo().id,id);
  assert.equal(second.api.loadBurden(),true);
  assert.equal(second.burdens.discardBurden(item),true);
  assert.ok(memory.wagons[0].cargo.every(c=>c===null),'destroyed cargo is removed from storage immediately');
  const third=boot(memory);third.attach();third.restore();await settle();
  assert.equal(third.burdens.activeBurdenRecords().length,0);
});

test('pending saved slots cannot be overwritten; a stale scene cannot register a late model', async () => {
  const memory=initial();
  memory.wagons[0].cargo=Array.from({length:4},(_,i)=>({id:'wagon_cargo_'+i,kind:'shattercask',localY:.04}));
  const w=boot(memory), old=w.attach();
  let release;
  w.gate(new Promise(resolve=>{release=resolve;}));
  w.restore();
  assert.equal(old.cargoRestoring.size,4);
  assert.equal(w.api.loadBurden(),false);
  w.setArea('town');
  const next=w.attach('b');
  release();await settle();
  assert.ok(old.cargo.every(c=>!c));
  assert.ok(next.cargo.every(c=>!c));
  assert.equal(w.burdens.activeBurdenRecords('farm').length,0);
  assert.equal(memory.wagons[0].cargo.length,4);
  w.attach('a');w.restore();await settle();
  assert.equal(w.burdens.activeBurdenRecords('town').length,4);
});

test('crate cargo restores its native impact owner and stays saved when the wagon goes home', async () => {
  const memory=initial(), a=boot(memory), rig=a.attach();
  const crate=a.make('looseCrate','loose_crate_1');
  assert.equal(a.burdens.pickUp(crate),true);
  assert.equal(a.api.loadBurden(),true);
  const slot=rig.cargo.indexOf(crate), id=crate.id;
  a.unload();
  assert.equal(a.burdens.getBurden(id),null);
  assert.equal(memory.wagons[0].cargo[slot].id,id);
  const b=boot(memory);
  const different=b.attach('b');b.restore();await settle();
  assert.ok(different.cargo.every(c=>!c));
  const recalled=b.attach('a');b.restore();await settle();
  const restored=recalled.cargo[slot];
  assert.ok(restored);
  assert.equal(restored.impactHandler,b.window.CratePiles.shatterBurden);
  b.setArea('town');
  assert.equal(b.burdens.rehomeWagonBurden(restored,'town'),true);
  assert.equal(b.burdens.getBurden(id,'farm'),null);
  assert.equal(b.burdens.getBurden(id,'town'),restored);
  assert.equal(restored.id,id);
});
