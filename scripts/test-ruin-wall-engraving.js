'use strict';
// Walls are engraved only for the room the player is in, and released when they leave.
const assert=require('node:assert/strict');
const Engraving=require('../docs/js/ruin-wall-engraving.js');
const plan={floors:[{y:0,wings:[{id:'N',rooms:[{id:'a',x:0,z:0,w:5,d:5},{id:'b',x:20,z:0,w:5,d:5}],corridors:[]}]}]};
const node=(box)=>({isMesh:true,box,userData:{},children:[],remove(c){this.children=this.children.filter(o=>o!==c);}});
const wall=x=>node({min:{x,y:0,z:0},max:{x,y:3.6,z:5}});
const meshes=[wall(0),wall(20),wall(60)];
const group={traverse(fn){meshes.forEach(fn);},userData:{}};
const THREE={Box3:class{setFromObject(m){return m.box;}}};
let at={x:2,y:0,z:2},disposed=0;
const engraving=Engraving.create({THREE,plan,groups:[group],getPosition:()=>at,decorate(){
  for(const m of meshes)if(!m.userData.ruinEngraveDeferred)m.children=[{userData:{furniturePattern:{}},geometry:{dispose(){}},material:{dispose(){disposed++;}}}];
}});
const engraved=()=>meshes.map(m=>m.children.length);
engraving.tick();assert.deepEqual(engraved(),[1,0,0]);
at={x:22,y:0,z:2};engraving.tick();assert.deepEqual(engraved(),[0,1,0]);assert.equal(disposed,1);
at={x:45,y:0,z:2};engraving.tick();assert.deepEqual(engraved(),[0,0,1],'outside every room is the shaft');
console.log('ok test-ruin-wall-engraving');
