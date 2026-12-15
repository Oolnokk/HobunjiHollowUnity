'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const TILE=64,ruin='map_i_dev_random_ruin',grid=Array.from({length:4},()=>Array(4).fill({type:'floor'}));
let area=ruin,lowerSupport=false,disposals=0;
const corpses=new Set(),scene={add(g){g.parent=this;},remove(g){g.parent=null;}};
function vector(){return {set(x,y,z){Object.assign(this,{x,y,z});}};}
class Group {constructor(){this.position=vector();this.rotation=vector();this.userData={};this.children=[];}add(g){this.children.push(g);g.parent=this;}}
class Sprite {constructor(material){this.material=material;this.userData={};this.center=vector();this.scale=vector();}}
class SpriteMaterial {constructor(options){Object.assign(this,options);}dispose(){}}
class TextureLoader {load(){return {dispose(){}};}}
const win={THREE:{Group,Sprite,SpriteMaterial,TextureLoader},DynamicSurfaces:{
  pointInPit(x){return x>=2?{record:{bottomY:-8}}:null;},
  sampleSupport(x,z,{minY=-Infinity,maxY=Infinity}={}){
    const y=x<2?8:lowerSupport?0:NaN;
    return Number.isFinite(y)&&y>=minY&&y<=maxY?{y}:null;
  }
},DevRandomRuin:{getPlayerGroundSupportY:()=>8}};
vm.runInNewContext(fs.readFileSync('docs/js/creature-death.js','utf8'),{window:win,console,Math,Date});
const D=win.CreatureDeath;
D.init({TILE,COLS:4,ROWS:4,clamp:(v,a,b)=>Math.max(a,Math.min(b,v)),getGrid:()=>grid,getCurrentArea:()=>area,
  getPlayer:()=>({x:1.5*TILE,y:1.5*TILE}),corpseObjects:corpses,tileSurfaceYInArea:()=>0,canOccupyAt:()=>true,
  disposeCreaturePresentation(c){disposals++;c.avatarRef.group.parent?.remove(c.avatarRef.group);c.avatarRef=null;}});
function actor(id){
  const group=new Group();group.position.set(1.9,8.5,1.5);group.rotation.set(0,0,0);scene.add(group);
  return {id,areaId:ruin,x:2.1*TILE,y:1.5*TILE,shaftSupportY:8,halfHeight:.5,avatarRef:{group},groundShadow:{visible:true}};
}
const c=actor('fall'),body=c.avatarRef.group;
assert.equal(D.preparePitLoot(c,1.9*TILE,c.y),true);
D.begin(c,c.x,c.y);
assert.equal(c.state,'dying');assert.equal(c.avatarRef.group,body);assert.equal(disposals,0);
assert.equal(D.canInteractWithLootBag(c),false);assert.equal(c.groundShadow.visible,false);
D.updateCorpses(.3);const first=body.position.y;D.updateCorpses(.3);
assert.ok(first<8.5&&body.position.y<first);assert.ok(8.5-first<first-body.position.y,'fall accelerates');
assert.equal(c.state,'dying');assert.equal(disposals,0);
D.updateCorpses(c.deathDurationS);
assert.equal(c.state,'corpse');assert.equal(disposals,1);assert.equal(c.avatarRef.isPitLootBag,true);
assert.equal(c.x,1.5*TILE);assert.equal(c.deathSurfaceY,8);assert.equal(c.physicalFeetY,8);
assert.ok(Math.abs(c.avatarRef.group.children[0].scale.x-.52)<1e-8);
assert.equal(c.avatarRef.group.children[0].scale.y,c.avatarRef.group.children[0].scale.x);
assert.equal(c.avatarRef.group.children[0].material.color,0xe6a368);
assert.equal(D.canInteractWithLootBag(c),true);assert.equal(D.getDebug().activeDying,0);
D.updateCorpses(5);assert.equal(disposals,1,'no duplicate bag');
const leave=actor('leave');D.begin(leave);area='farm';D.updateCorpses(.01);
assert.equal(leave.state,'corpse');assert.equal(leave.avatarRef.isPitLootBag,true);assert.equal(disposals,2);
area=ruin;const broken=actor('broken');D.begin(broken);D.recover(broken,0,0,new Error('visual failure'));
assert.equal(broken.state,'corpse');assert.equal(broken.x,1.5*TILE);assert.equal(disposals,3);
lowerSupport=true;const supported=actor('lower');assert.equal(D.preparePitLoot(supported),false,'lower platform is not a death pit');
console.log('Ruin pit fall and brown loot bag regression passed');
