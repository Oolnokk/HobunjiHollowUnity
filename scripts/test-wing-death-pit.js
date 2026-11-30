// Regression: one physical death-pit registry for rectangular, story-scoped wing basins.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const sandbox={window:{},console};
vm.runInNewContext(fs.readFileSync('docs/js/dynamic-surfaces.js','utf8'),sandbox);
const ds=sandbox.window.DynamicSurfaces;
const bounds={minX:2,maxX:8,minZ:4,maxZ:7};
ds.registerPit({id:'wing',scope:'test',bounds,storyY:12,bottomY:9});
assert.equal(ds.pointInPit(5,5,0,12).id,'wing');
assert.equal(ds.pointInPit(5,5,0,0),null);
assert.equal(ds.pointInPit(5,5,0,24),null);
assert.equal(ds.pointInPit(1,5,0,12),null);
ds.remove('wing');
assert.equal(ds.pointInPit(5,5,0,12),null);
ds.registerPit({id:'shaft',scope:'test',bounds});
assert.equal(ds.pointInPit(5,5,0,12).id,'shaft');
ds.clearScope('test');
const shaft=require('../docs/js/ruin-jump-shaft.js');
assert.equal(shaft.WING_DEATH_DEPTH,3);
assert.ok(shaft.WING_DEATH_DEPTH<shaft.DEATH_DEPTH);
assert.equal(typeof shaft.buildDeathPit,'function');
// Exercise the real shared basin for each tradition without a WebGL context.
class Group {
  constructor(){this.children=[];this.position={set:(x,y,z)=>Object.assign(this.position,{x,y,z})};}
  add(node){this.children.push(node);}
  traverse(fn){fn(this);for(const node of this.children)node.traverse?node.traverse(fn):fn(node);}
}
class Geometry {constructor(...args){this.args=args;}dispose(){}}
class Mesh extends Group {constructor(geometry,material){super();this.geometry=geometry;this.material=material;this.rotation={};this.userData={};this.isMesh=true;}}
class Material {constructor(options){Object.assign(this,options);}dispose(){}}
const THREE={Group,Mesh,BoxGeometry:Geometry,PlaneGeometry:Geometry,MeshBasicMaterial:Material};
let iceCount=0,plasmCount=0,disposed=0,tiles=[];
global.IceStalagmiteCoverage={build(){iceCount++;return new Group();}};
global.DevRandomRuinLichThemes={activeTheme:()=> 'kanthic',createPlasmPatch(t){plasmCount++;tiles=t;return {dispose(){disposed++;}};}};
for(const tradition of ['hronal','tothal','kanthic']){
  const group=new Group(),owned=[],materials=[];
  const pit=shaft.buildDeathPit({THREE,group,owned,materials,DS:ds,id:tradition,scope:'test',bounds,topY:12,bottomY:9,storyY:12,tradition,name:'wing'});
  assert.deepEqual(group.children[0].geometry.args,[6,.4,3]);
  assert.equal(group.children[0].position.y,8.78);
  assert.equal(ds.pointInPit(5,5,0,12).id,tradition);
  assert.equal(pit.attachPlasm(),true);assert.equal(pit.attachPlasm(),true);
  if(tradition!=='kanthic')assert.equal(group.children[1].position.y,9.03);
  pit.dispose();assert.equal(ds.pointInPit(5,5,0,12),null);
}
assert.equal(iceCount,1);assert.equal(plasmCount,1);assert.equal(disposed,1);
assert.equal(tiles.length,18);assert.ok(tiles.every(t=>t.y===9));
console.log('Wing death-pit story isolation and shared basin API passed');
