'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs');
const source=fs.readFileSync('docs/js/aux-pass-root-prune.js','utf8');
const outline=fs.readFileSync('docs/js/outline-render-performance.js','utf8');
class Layers {
  constructor(){this.mask=1;}
  set(n){this.mask=1<<n;}
  enable(n){this.mask|=1<<n;}
  disable(n){this.mask&=~(1<<n);}
  toggle(n){this.mask^=1<<n;}
  enableAll(){this.mask=-1;}
  disableAll(){this.mask=0;}
}
class Object3D {
  constructor(){this.isObject3D=true;this.parent=null;this.children=[];this.visible=true;this.layers=new Layers();this.userData={};this.name='';}
  add(...ns){for(const n of ns){n.parent?.remove(n);this.children.push(n);n.parent=this;}return this;}
  remove(...ns){for(const n of ns){const i=this.children.indexOf(n);if(i>=0){this.children.splice(i,1);n.parent=null;this.onRemoved?.();}}return this;}
  clear(){return this.remove(...this.children.slice());}
  attach(n){n.parent?.remove(n);this.children.push(n);n.parent=this;return this;}
}
class Group extends Object3D{constructor(){super();this.isGroup=true;}}
class Scene extends Object3D{constructor(){super();this.isScene=true;}}
const THREE={Object3D,Group,Scene,Layers},window={THREE,ProbePerformanceCapture:{active:true}};
const begin=outline.indexOf('  const worldTextCandidates ='),end=outline.indexOf('  function collectWorldTextOverlayEntries(',begin);
assert.ok(begin>=0&&end>begin);
new Function('window','THREE',outline.slice(begin,end))(window,THREE);
window.OutlineRenderPerformance={staticWallTopologyNotifications:true};
new Function('window','performance','WeakRef',source)(window,performance,WeakRef);
const P=window.AuxPassRootPrune,PNG=16,SHELL=2,WATER=1<<27,HELD=1<<29,scene=new Scene();
function make(s=scene,owned=true){
  const g=new Group();Object.assign(g.userData,{denseForestWall:true,backgroundScenery:true});
  const mid=new Group(),leaf=new Object3D();g.add(mid);mid.add(leaf);s.add(g);
  if(owned)assert.equal(P.enrollStaticRoot(g),true);
  return {g,mid,leaf};
}
const a=make(),b=make(),hidden=make(),uncertain=make(scene,false);
hidden.g.visible=false;b.leaf.layers.enable(1);
const actor=new Group(),portrait=new Object3D();portrait.layers.mask=PNG|HELD;actor.add(portrait);scene.add(actor);
const state=()=>{const out=[];function visit(n){out.push([n.visible,n.layers.mask]);for(const c of n.children)visit(c);}visit(scene);return out;};
function draw(mask){const out=[];function visit(n){if(n.visible===false)return;if(!n.children.length&&(n.layers.mask&mask))out.push(n);for(const c of n.children)visit(c);}visit(scene);return out;}
function capture(mask){const before=state(),done=P.beginPass(scene,mask);try{return draw(mask);}finally{done();assert.deepEqual(state(),before);}}
assert.equal(P.isEventDrivenEnabled(),false);
P.beginFrame(scene);const masks=[PNG,SHELL,WATER,HELD,1,0x80000000],baseline=masks.map(capture);
assert.equal(P.measurementCounters().eventWatchNodes,0);
assert.equal(P.measurementCounters().enrollmentNodes,9,'only explicitly owned nodes indexed');
P.setEventDrivenEnabled(true);P.beginFrame(scene);
assert.deepEqual(masks.map(capture),baseline,'stable draw list and order match legacy');
let before=P.measurementCounters();for(let i=0;i<8;i++){P.beginFrame(scene);masks.forEach(capture);}
let after=P.measurementCounters();
assert.equal(after.eventRevalidatedNodes,before.eventRevalidatedNodes);
assert.ok(after.legacyRevalidatedNodes>before.legacyRevalidatedNodes);
assert.ok(after.eventCacheHits>before.eventCacheHits);
function visible(mask,expected,root=a.g){const end=P.beginPass(scene,mask);try{assert.equal(root.visible,expected);}finally{end();}}
a.leaf.layers.mask=PNG;visible(PNG,true);a.leaf.layers.set(1);visible(PNG,false);visible(SHELL,true);
a.leaf.layers.enable(4);visible(PNG,true);a.leaf.layers.disable(4);visible(PNG,false);
a.leaf.layers.toggle(4);visible(PNG,true);a.leaf.layers.enableAll();visible(0x80000000,true);
a.leaf.layers.disableAll();visible(PNG,false);a.leaf.layers.mask=HELD;visible(HELD,true);a.leaf.layers.mask=1;visible(HELD,false);
let outer=P.beginPass(scene,PNG);assert.equal(a.g.visible,false);
let inner=P.beginPass(scene,1);assert.equal(a.g.visible,true);inner();assert.equal(a.g.visible,false);outer();assert.equal(a.g.visible,true);
// Explicit out-of-order unwind and stale close after forced rollback.
outer=P.beginPass(scene,PNG);inner=P.beginPass(scene,1);outer();inner();
assert.equal(P.passActive(),false);assert.equal(a.g.visible,true);
const stale=P.beginPass(scene,PNG);P.restore();
const current=P.beginPass(scene,PNG);stale();assert.equal(a.g.visible,false,'old cleanup cannot release new scope after reset');current();
// The frame boundary must unwind only the leaked inner scope.
outer=P.beginPass(scene,PNG);const outerDepth=P.scopeDepth();
const leaked=P.beginPass(scene,1);P.finishFrame(outerDepth);
assert.equal(P.scopeDepth(),outerDepth);assert.equal(a.g.visible,false);
const replacement=P.beginPass(scene,1);leaked();assert.equal(P.scopeDepth(),outerDepth+1);replacement();outer();
const saved=state();assert.throws(()=>{const end=P.beginPass(scene,PNG);try{throw Error('render failed');}finally{end();}},/render failed/);
assert.deepEqual(state(),saved);assert.equal(hidden.g.visible,false);
outer=P.beginPass(scene,PNG);assert.equal(a.g.visible,false);a.leaf.layers.mask=PNG;assert.equal(a.g.visible,true);outer();
a.leaf.layers.mask=1;visible(PNG,false);
const newLeaf=new Object3D();newLeaf.layers.mask=PNG;a.mid.add(newLeaf);visible(PNG,true);assert.equal(P.enrollStaticRoot(a.g),false);
const c=make(),d=make();visible(PNG,false,c.g);visible(PNG,false,d.g);
d.mid.attach(c.leaf);visible(PNG,true,c.g);visible(PNG,true,d.g);
const e=make();visible(PNG,false,e.g);e.mid.onRemoved=()=>assert.equal(e.g.visible,true);
outer=P.beginPass(scene,PNG);e.mid.remove(e.leaf);outer();
const f=make();visible(PNG,false,f.g);scene.remove(f.g);scene.add(f.g);visible(PNG,true,f.g);
const g=make();visible(PNG,false,g.g);g.mid.clear();visible(PNG,true,g.g);
const h=make();visible(PNG,false,h.g);h.leaf.layers=new Layers();h.leaf.layers.enable(4);visible(PNG,true,h.g);
const bad=make();bad.leaf.add=function(){};visible(PNG,true,bad.g);
const frozen=make();Object.freeze(frozen.leaf.layers);visible(PNG,true,frozen.g);
const coercion=make();visible(PNG,false,coercion.g);coercion.leaf.layers.mask={valueOf:()=>PNG};visible(PNG,true,coercion.g);
assert.equal(P.enrollStaticRoot(coercion.g),false,'non-numeric mask permanently retires owner');
// Deliberately bypass the supported observer to verify shadow retirement.
const audited=make();visible(PNG,false,audited.g);P.setShadowAuditEnabled(true);
const sneaky=new Object3D();sneaky.layers.mask=PNG;audited.mid.children.push(sneaky);sneaky.parent=audited.mid;
visible(PNG,true,audited.g);assert.equal(P.snapshot().auditViolations,1);assert.equal(P.snapshot().lastAuditViolation.passMask,PNG);
assert.equal(P.enrollStaticRoot(audited.g),false);P.setShadowAuditEnabled(false);
const rollback=make();visible(PNG,false,rollback.g);
assert.equal(typeof Object.getOwnPropertyDescriptor(rollback.leaf.layers,'mask').get,'function');
P.setEventDrivenEnabled(false);assert.equal(Object.getOwnPropertyDescriptor(rollback.leaf.layers,'mask').value,1);
assert.equal(Object.getOwnPropertyDescriptor(rollback.leaf,'layers').value,rollback.leaf.layers);
rollback.leaf.layers.mask=PNG;P.beginFrame(scene);visible(PNG,true,rollback.g);
P.setEventDrivenEnabled(true);visible(PNG,true,rollback.g);
outer=P.beginPass(scene,SHELL);P.setEnabled(false);outer();assert.equal(rollback.g.visible,true);
assert.equal(Object.getOwnPropertyDescriptor(rollback.leaf.layers,'mask').value,PNG,'coarse disable releases watches');
P.setEnabled(true);visible(PNG,true,rollback.g);
assert.equal(typeof Object.getOwnPropertyDescriptor(rollback.leaf.layers,'mask').get,'function');
const beforeFirst=make();beforeFirst.mid.add(new Object3D());visible(PNG,true,beforeFirst.g);
assert.equal(P.enrollStaticRoot(beforeFirst.g),false,'topology changed before watches installed');
const unrelated=new Group();scene.add(unrelated);let invalidations=P.snapshot().topologyInvalidations;
for(let i=0;i<100;i++)unrelated.add(new Object3D());
assert.equal(P.snapshot().topologyInvalidations,invalidations,'unrelated edits do not invalidate owner');
const unloaded=new Scene(),u=make(unloaded),stop=P.beginPass(unloaded,PNG);
assert.equal(u.g.visible,false);unloaded.clear();assert.equal(u.g.visible,true);stop();
// Mixed scene: cached node counts preserve the round-robin schedule for
// legacy roots, without revalidating the owned half or increasing root scans.
const mixed=new Scene();
for(let i=0;i<40;i++){
  const g=new Group();Object.assign(g.userData,{denseForestWall:true,backgroundScenery:true});
  for(let k=0;k<79;k++)g.add(new Object3D());mixed.add(g);
  if(i%2===0)assert.equal(P.enrollStaticRoot(g),true);
}
function sampleMixed(on){
  P.setEventDrivenEnabled(on);const start=P.measurementCounters();
  for(let i=0;i<40;i++)P.beginFrame(mixed);
  const end=P.measurementCounters();
  return ['revalidatedNodes','legacyRootsVisited','legacyBudgetChargedNodes'].map(k=>end[k]-start[k]);
}
const mixedOff=sampleMixed(false),mixedOn=sampleMixed(true);
assert.equal(mixedOff[1],mixedOn[1],'same shallow scan cadence');
assert.equal(mixedOff[2],mixedOn[2],'same charged budget');
assert.equal(mixedOn[0],mixedOff[0]/2,'only unowned subtrees are polled');
console.log('PASS auxiliary event unions: draw list/order, deep layers, topology, rollback, nesting, exceptions and audit');
// Identical warm static fixture; counts are deterministic, elapsed times are not a GPU benchmark.
const bench=new Scene();
for(let i=0;i<40;i++){
  const g=new Group();Object.assign(g.userData,{denseForestWall:true,backgroundScenery:true});
  for(let k=0;k<79;k++)g.add(new Object3D());bench.add(g);assert.equal(P.enrollStaticRoot(g),true);
}
function frame(){P.beginFrame(bench);for(const mask of [PNG,SHELL,WATER,HELD,1])P.beginPass(bench,mask)();}
function run(on){
  P.setEventDrivenEnabled(on);for(let i=0;i<10;i++)frame();
  const start=P.measurementCounters(),t=performance.now();for(let i=0;i<300;i++)frame();
  const elapsed=performance.now()-t,end=P.measurementCounters(),delta={};
  for(const key of ['revalidatedNodes','legacyRevalidatedNodes','eventRevalidatedNodes','rootsTested','rootsHidden','unionMs','rootCheckMs','framePollOverheadMs','eventWatchMs','topologyInvalidationMs','layerInvalidationMs','legacyRootsVisited','legacyBudgetChargedNodes'])delta[key]=end[key]-start[key];
  return {on,frames:300,elapsedMs:elapsed,...delta};
}
const pairs=[run(false),run(true),run(true),run(false)];
assert.ok(pairs[0].revalidatedNodes>0);assert.equal(pairs[1].revalidatedNodes,0);
assert.equal(pairs[0].rootsHidden,pairs[1].rootsHidden);
console.log('AUX synthetic fixture (not native GPU): '+JSON.stringify(pairs));
