'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const read = name => fs.readFileSync('docs/js/'+name+'.js','utf8');
function section(source,start,end){
  const a=source.indexOf(start),b=source.indexOf(end,a);
  assert(a>=0&&b>a,'production fixture boundaries');
  return source.slice(a,b);
}
const cloud=read('wildlife-cloud-forest-behavior');
const grehlr=read('wildlife-grehlr-foraging');
const territorial=read('wildlife-territorial');
const fog=read('cloud-forest-fog');
let groundSamples=0;
let branches=Array.from({length:500},(_,col)=>({col,row:0,baseX:col,baseY:0,baseWorldY:2}));
const window={ClimbSystem:{debugBranchesFor:()=>branches.slice(),groundYAt(){groundSamples++;return 0;}},
  WildernessMapGenerator:{makeRng:key=>()=>Number(key.match(/_(\d+)_0$/)[1])/1000}};
const select=new Function('window', 'const MIN_PERCH_HEIGHT_WORLD=1,FRUIT_MAX_PER_ZONE=3; const rnd=()=>0;'+
  section(cloud,'  function branchKey(', '  let _fruitGeo')+'return eligibleFruitBranches;')(window);
const keys=items=>items.map(b=>b.col);
assert.deepEqual(keys(select('forest')),[0,1,2]);
assert.equal(groundSamples,500);
groundSamples=0;
assert.deepEqual(keys(select('forest')),[0,1,2]);
assert.equal(groundSamples,3,'only selected trees require terrain sampling while the selection is still valid');
const replacement={...branches[1],baseWorldY:3};
branches[1]=replacement;
assert.equal(select('forest')[1],replacement,'new streamed branch object is returned');
branches[0].felled=true;branches[1].nest={};branches[2].baseWorldY=0;
assert.deepEqual(keys(select('forest')),[3,4,5],'reselect exactly when every selected branch is unavailable');
branches=[];
assert.deepEqual(select('forest'),[],'no resident branches is valid');
branches=[{col:4,row:0,baseX:4,baseY:0,baseWorldY:2}];
assert.deepEqual(keys(select('forest')),[4],'retain prior selection through temporary absence');

let suppressed=true,fruitRuns=0,animalRuns=0,scans=0,debugRuns=0;
const actors=[{health:1,areaId:'forest',creatureKey:'grehlr'}];
const deps={hostileObjects:{*[Symbol.iterator](){scans++;yield* actors;}},getCurrentArea:()=> 'forest',TILE:1,player:{}};
const runtime={HarlyaoNightMarch:{suppressesExterior:()=>suppressed}};
const cloudTick=new Function('deps','window','fruit','animal','let behaviorAccumS=0;const BEHAVIOR_STEP_S=.5,CLOUD_FOREST_ZONE_ID="forest",GARWOLF_SPECIES=new Set();const eligibleFruitBranches=()=>[];const ensureZoneFruit=fruit,updateFruitRespawns=fruit,updateDrenkirraSchedule=animal;'+section(cloud,'  function updateCloudForestBehavior(', '  function patchWildlifeSpawn(')+'return updateCloudForestBehavior;')(deps,runtime,()=>fruitRuns++,()=>animalRuns++);
const grehlrTick=new Function('deps','window','animal','let behaviorAccumS=0;const BEHAVIOR_STEP_S=.5,GREHLR_SPECIES="grehlr",updateGrehlrForage=animal;'+section(grehlr,'  function updateGrehlrForaging(', '  // ── Per-frame pose')+'return updateGrehlrForaging;')(deps,runtime,()=>animalRuns++);
const territorialTick=new Function('deps','window','animal','debug','let behaviorAccumS=0,debugAccumS=0,rosterAccumS=0,rosterArea=null;const territorialRoster=[];const BEHAVIOR_STEP_S=.5,DEBUG_STEP_S=.5,ROSTER_STEP_S=.5;const isTerritorial=()=>true,updateCreature=animal,updateDebug=debug;'+section(territorial,'  function refreshTerritorialRoster(', '  function applyConfig(')+'return updateTerritorial;')(deps,runtime,()=>animalRuns++,()=>debugRuns++);
for(const tick of [cloudTick,grehlrTick,territorialTick])tick(.6);
assert.equal(fruitRuns,2,'fruit maintenance remains live during the march');
assert.equal(animalRuns,0);
assert.equal(scans,0,'all three wildlife-only loops skip the actor census');
suppressed=false;
for(const tick of [cloudTick,grehlrTick,territorialTick])tick(.6);
assert.equal(animalRuns,3,'all wildlife owners resume normally after the march');
assert.equal(scans,3);
suppressed=true;
territorialTick(.6);territorialTick(.6);
assert.equal(scans,3);
assert.equal(debugRuns,2,'clear prior roster diagnostics once, not on every suppressed tick');
const traverse=new Function(section(fog,'  function glyphAttachedAndVisible(', '  function scanRuinGlowMeshes(')+section(fog,'  function traverseMarchVisible(', '  function prepareMarchPiercing(')+'return traverseMarchVisible;')();
function node(name,visible=true,children=[]){
  const n={name,visible,children, traverse(visit){visit(this);for(const c of this.children)c.traverse(visit);},traverseVisible(visit){if(!this.visible)return;visit(this);for(const c of this.children)c.traverseVisible(visit);}};
  for(const child of children)child.parent=n;
  return n;
}
const root=node('root',true,[node('hidden',false,[node('hidden-child')]),node('visible',true,[node('visible-child')])]);
const scene=node('scene',true,[root]);
const visited=[];
traverse(root,scene,n=>visited.push(n.name));
assert.deepEqual(visited,['root','visible','visible-child']);
root.traverseVisible=null;
const fallback=[];
traverse(root,scene,n=>fallback.push(n.name));
assert.deepEqual(fallback,visited,'compatibility traversal preserves visibility semantics');
root.parent=null;
traverse(root,scene,()=>assert.fail('detached root must never replay'));
console.log('PASS march ecology suppression, fruit selection/streaming parity, 500-to-3 height checks, and ghost visible traversal');
