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
const initial = () => ({
  meta:{worlds:[{id:'test',wagons:[{id:'a',name:'A'},{id:'b',name:'B'}]}]},
  get wagons(){return this.meta.worlds[0].wagons;},
  storage:new Map(),writes:0,failMetaWrites:false,
});
function boot(memory) {
  let scene=new Group(), area='farm', now=1000, loadGate=null, cycle=1;
  const player={x:10,y:10};
  const window = {
    THREE:{Group,Vector3,Box3},
    __hobunjiPlayerProfile:{worldId:'test'},
    CalendarSystem:{tothalCycle:()=>cycle},
    GridTileAccessors:{getCurrentArea:()=>area,getActiveScene:()=>scene},
    Combat:{deps:{player,TILE:1,getCurrentArea:()=>area,getActiveScene:()=>scene}},
    AuthoredFurniture:{
      async load(key) { if(loadGate) await loadGate; return {key,carryable:{}}; },
      buildGroup:()=>new Group(),
    },
  };
  const context=vm.createContext({
    window, console, structuredClone, performance:{now:()=>now},
    localStorage:{
      getItem:k=>k==='hobunjiSaveMeta'?JSON.stringify(memory.meta):memory.storage.get(k)||null,
      setItem(k,v){
        if(k==='hobunjiSaveMeta'){
          if(memory.failMetaWrites)throw Error('storage quota');
          memory.meta=JSON.parse(v);memory.writes++;
        }else memory.storage.set(k,v);
      },
    },
  });
  for(const file of ['docs/js/world-meta-store.js','docs/js/vehicles/vehicle-defs.js','docs/js/vehicles/wagon-sim.js',
    'docs/js/vehicles/wagon-deck.js','docs/js/vehicles/wagon-garage.js'])vm.runInContext(read(file),context);
  vm.runInContext(read('docs/js/shattercasks.js').replace(/\}\)\(\);\s*$/, `
    window.testBurdenPersistence = { loadPersistence, persisted, looseFruitHistory, syncToolArchPickup };
  })();`),context);
  vm.runInContext(read('docs/js/crate-piles.js'),context);
  // Exercise the real spawn/restore slot helpers without needing a GPU wagon model.
  vm.runInContext(read('docs/js/vehicles/wagon-prototype.js').replace(/\}\)\(\);\s*$/, `
    window.testRig = {
      attach(d,r) { deps=d; rig=r; }, restoreCargo, unload, trackCargo, flushCargoBeforeUnloading,
    };
  })();`),context);
  window.WagonGarage.init({
    loadWagons:()=>window.WorldMetaStore.loadWagons('test'),
    saveWagons:list=>window.WorldMetaStore.saveWagons('test',list),
    loadLivestock:()=>[{id:'ox',kind:'uumkaoii'}],isMountable:()=>true,canManage:()=>true,
  });
  const deps={player,TILE:1,worldId:()=> 'test',getCurrentArea:()=>area,getActiveScene:()=>scene,showToast(){}};
  const api=window.WagonPrototype, burdens=window.Shattercasks;
  window.testBurdenPersistence.loadPersistence();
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
    shiftCycle(){cycle++;window.testBurdenPersistence.loadPersistence();},
    setArea(id){area=id;scene=new Group();return scene;},
    gate(p){loadGate=p;},get scene(){return scene;},
    pickupLabel(){
      const button={dataset:{},setAttribute(){}};
      context.document={getElementById:()=>button};
      try{window.testBurdenPersistence.syncToolArchPickup();return button.title;}
      finally{delete context.document;}
    },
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
  assert.deepEqual(memory.meta.worlds[0].wagonCargoOrigins,{cycle:'1',sources:[{mapId:'farm',id:'original_charge',kind:'charge'}]});
  assert.ok(first.window.testBurdenPersistence.persisted.has('farm:original_charge'));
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
  assert.ok(third.window.testBurdenPersistence.persisted.has('farm:original_charge'),'source stays retired after cargo removal');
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

test('failed cargo load or pickup never commits only one side of the transfer', async () => {
  const memory=initial(), w=boot(memory), rig=w.attach();
  const item=w.make('shattercask','source');
  assert.equal(w.burdens.pickUp(item),true);
  memory.failMetaWrites=true;
  assert.equal(w.api.loadBurden(),true,'drop action is consumed while the item stays in hand');
  assert.equal(w.burdens.heldBurdenInfo().id,'source');
  assert.equal(memory.wagons[0].cargo,undefined);
  assert.equal(memory.meta.worlds[0].wagonCargoOrigins,undefined);
  assert.equal(w.window.testBurdenPersistence.persisted.has('farm:source'),false);
  assert.ok(rig.cargo.every(c=>!c));
  assert.equal(w.burdens.getBurden('source'),item);
  memory.failMetaWrites=false;
  assert.equal(w.api.loadBurden(),true);
  const slot=rig.cargo.indexOf(item),savedId=item.id;
  assert.equal(memory.wagons[0].cargo[slot].id,savedId);
  memory.failMetaWrites=true;
  assert.equal(w.api.unloadCargo(),false);
  assert.equal(w.burdens.heldBurdenInfo(),null);
  assert.equal(rig.cargo[slot],item);
  assert.equal(memory.wagons[0].cargo[slot].id,savedId);
  memory.failMetaWrites=false;
  assert.equal(w.api.unloadCargo(),true);
  assert.equal(memory.wagons[0].cargo[slot],null);
});

test('world-cycle and zone registry invalidation rebinds an intact live burden', async () => {
  const memory=initial(), w=boot(memory), rig=w.attach();
  const item=w.make('shattercask','source');
  w.burdens.pickUp(item);w.api.loadBurden();
  const id=item.id;
  w.shiftCycle();
  assert.equal(w.burdens.getBurden(id),null);
  assert.equal(w.window.testBurdenPersistence.persisted.has('farm:source'),false,'new cycle may regenerate the procedural source');
  w.restore();
  assert.equal(w.burdens.getBurden(id),item);
  w.burdens.releaseZone('farm');
  assert.equal(w.burdens.getBurden(id),null);
  w.restore();
  assert.equal(w.burdens.getBurden(id),item);
  assert.equal(rig.cargo.filter(Boolean).length,1);
  assert.equal(w.api.unloadCargo(),true);
});

test('draft reassignment never refreshes a displaced wagon before its save commits', () => {
  const memory=initial(), w=boot(memory);
  memory.wagons[0].livestockId='ox';
  const calls=[];
  w.window.WagonPrototype.refresh=record=>calls.push(record.id);
  memory.failMetaWrites=true;
  assert.equal(w.window.WagonGarage.assign('b','ox').ok,false);
  assert.deepEqual(calls,[]);
  assert.equal(memory.wagons[0].livestockId,'ox');
  memory.failMetaWrites=false;
  assert.equal(w.window.WagonGarage.assign('b','ox').ok,true);
  assert.deepEqual(calls,['b','a']);
  assert.equal(memory.wagons[0].livestockId,null);
  assert.equal(memory.wagons[1].livestockId,'ox');
});

test('destruction retries a failed storage write without restoring the destroyed burden', async () => {
  const memory=initial(), w=boot(memory), rig=w.attach();
  const item=w.make('shattercask','source');
  w.burdens.pickUp(item);w.api.loadBurden();
  const slot=rig.cargo.indexOf(item);
  memory.failMetaWrites=true;
  assert.equal(w.burdens.discardBurden(item),true);
  assert.equal(rig.cargo[slot],null);
  assert.equal(rig.cargoDirty,true);
  assert.ok(memory.wagons[0].cargo[slot]);
  assert.equal(w.window.testRig.flushCargoBeforeUnloading(),false);
  memory.failMetaWrites=false;
  w.advance();w.restore();await settle();
  assert.equal(rig.cargoDirty,false);
  assert.equal(memory.wagons[0].cargo[slot],null);
  assert.equal(w.burdens.activeBurdenRecords().length,0);
});

test('Tool Select retrieves wagon cargo only through the transactional path', () => {
  const memory=initial(), w=boot(memory), rig=w.attach();
  const item=w.make('shattercask','source');
  w.burdens.pickUp(item);w.api.loadBurden();
  const slot=rig.cargo.indexOf(item);
  item.col=10;item.row=10; // In ordinary ground pickup range.
  assert.equal(w.burdens.pickUp(item),false,'ordinary pickup cannot bypass the saved slot');
  assert.equal(w.burdens.toolArchAction(),'pickup');
  assert.equal(w.pickupLabel(),'Pick up wagon cargo');
  memory.failMetaWrites=true;
  assert.equal(w.burdens.toolArchTap(),false);
  assert.equal(rig.cargo[slot],item);
  assert.equal(w.burdens.heldBurdenInfo(),null);
  memory.failMetaWrites=false;
  assert.equal(w.burdens.toolArchTap(),true);
  assert.equal(memory.wagons[0].cargo[slot],null);
  assert.equal(w.burdens.heldBurdenInfo().id,item.id);
});
