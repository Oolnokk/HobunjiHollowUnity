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
const plan=require('../docs/js/ruin-layer-plan.js');
const rooms=require('../docs/js/ruin-room-system.js');
for(const [tier,expected] of [['cave',1.73],['hole',3],['lich',3]]){
  const spacing=plan.TIERS[tier].floorHeight, roof=rooms.WALL_HEIGHT;
  const depth=shaft.wingPitDepth(spacing,roof);
  assert.ok(Math.abs(depth-expected)<1e-9,tier+' depth '+depth);
  assert.ok(spacing-depth-shaft.PIT_UNDERSIDE-roof>=shaft.WING_PIT_CLEARANCE-1e-9,tier+' roof clearance');
}
assert.throws(()=>shaft.wingPitDepth(5,4),/Insufficient/);
assert.equal(shaft.wingPitDepth(12,9),2.33);
ds.registerPit({id:'wing',scope:'test',bounds,storyY:12,bottomY:9});
assert.equal(ds.crossedStoryPit(5,5,12,11),true);
assert.equal(ds.crossedStoryPit(5,5,6,5),false);
assert.equal(ds.crossedStoryPit(1,5,12,11),false);
assert.equal(ds.crossedStoryPit(9,5,12,11,1,5),true);
ds.clearScope('test');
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
let iceCount=0,plasmCount=0,disposed=0,tiles=[],iceMax=0,plasmParent=null;
global.IceStalagmiteCoverage={build(_T,_source,settings){iceCount++;iceMax=settings.iceHeightMax;return new Group();}};
global.DevRandomRuinLichThemes={activeTheme:()=> 'kanthic',createPlasmPatch(t,opts){plasmCount++;tiles=t;plasmParent=opts.parent;return {dispose(){disposed++;}};}};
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
assert.equal(iceCount,1);assert.ok(plasmParent instanceof Group);assert.equal(plasmCount,1);assert.equal(disposed,1);
assert.equal(tiles.length,18);assert.ok(tiles.every(t=>t.y===9));
const caveDepth=shaft.wingPitDepth(6,rooms.WALL_HEIGHT), caveY=6-caveDepth;
const shallow=shaft.buildDeathPit({THREE,group:new Group(),owned:[],materials:[],DS:ds,id:'shallow',scope:'test',bounds,topY:6,bottomY:caveY,storyY:6,tradition:'tothal'});
assert.ok(caveY+.04+iceMax<=6-.30+1e-9,'ice tips remain below the upper bank');
assert.ok(caveY-shaft.PIT_UNDERSIDE>=rooms.WALL_HEIGHT+.25-1e-9,'basin underside clears lower ceiling');
shallow.dispose();
// Exercise the same preflight the mounted wing network consumes, including actual overlapping corridors.
const playable=require('../docs/js/ruin-layer-playable.js');
const challenges=require('../docs/js/ruin-layer-challenges.js');
let overlapping=0;
for(const tier of ['cave','hole','lich'])for(let seed=0;seed<100;seed++){
  const layout=plan.compose({seed,anchorX:320,anchorZ:320,...plan.tierOptions(tier)});
  assert.ok(layout.ok);
  const clearances=playable.planWingPitClearances(layout);
  const lower=[];
  for(const floor of layout.floors){
    for(const wing of floor.wings)for(const room of wing.rooms){
      if(room.challenge!=='ropeChain')continue;
      const pit=challenges.ropePitForRoom(room,wing.side),info=clearances.get(floor.floor);
      assert.ok(info&&floor.y-info.depth-shaft.PIT_UNDERSIDE>=info.lowerRoof+shaft.WING_PIT_CLEARANCE-1e-9);
      for(const story of lower){
        let intersects=false;
        for(let z=pit.minZ;z<pit.maxZ&&!intersects;z++)for(let x=pit.minX;x<pit.maxX;x++)if(story.tiles.has(x+','+z)){intersects=true;break;}
        if(intersects){
          overlapping++;
          assert.ok(floor.y-info.depth-shaft.PIT_UNDERSIDE>=story.y+rooms.WALL_HEIGHT+shaft.WING_PIT_CLEARANCE-1e-9);
        }
      }
    }
    for(const wing of floor.wings)lower.push({y:floor.y,tiles:playable.collect(wing)});
  }
}
assert.ok(overlapping>0,'test seeds must exercise genuinely overlapping stories');
const fakePlan={options:{floorHeight:12},floors:[
  {floor:0,y:0,wings:[]},{floor:1,y:12,wings:[{rooms:[{challenge:'ropeChain'}]}]}
]};
assert.equal(playable.planWingPitClearances(fakePlan,{groundCeilingY:9}).get(1).depth,2.33);
assert.equal(playable.planWingPitClearances(fakePlan,{nativeFloors:[{floor:0,generated:{locale:{meta:{interiorShell:{floorSurfaceY:2,wallHeight:7}}}}}]}).get(1).depth,2.33);
console.log('Wing death-pit story isolation, all traditions and 300 generated layouts passed');
