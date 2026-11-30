'use strict';
// Tzatzul nests must use ordinary authored locale-cave map IDs and documented cavern features.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const index=require('../docs/config/locales/index.json');
const areaNames=['map_northern_cliffs','map_western_slope']; // Exactly the two eligible tall cliff areas.
const indexIds=new Set(index.locales.filter(r=>r.category==='cave_interior').map(r=>r.mapId));
for(const area of areaNames)for(let slot=0;slot<2;slot++){
 const mapId='map_i_den_tzatzul_'+area+'_'+slot;
 const locale=require('../docs/config/locales/locale_tzatzul_nest_'+area+'_'+slot+'.json');
 assert(indexIds.has(mapId),'discoverable through the existing locale cavern index');
 assert.equal(locale.cavern.mapId,mapId);
 assert.equal(locale.category,'cave_interior');
 assert.equal(locale.schema,'hobunji_locale.v1','matches the actual locale editor/runtime schema');
 assert(Object.values(locale.tiles).every(t=>t.type==='grass'),'canonical source tiles keep the cave floor material override in control');
 assert.equal(locale.cavern.surfaceMaterial,'farm-cliff');
 assert(locale.cavern.generation.sizeY>=6,'boss requires a tall roof, not the default low cave');
 assert(locale.cavern.generation.vaultCeiling,'proper enclosed cavern');
 const center=locale.cavern.features.tzatzulNest.arenaCenter;
 assert(locale.tiles[center.col+','+center.row],'walkable arena center');
 assert.equal(locale.connectors[0].targetMap,'','normal locale-cavern return exit');
 assert(locale.tiles[locale.connectors[0].col+','+locale.connectors[0].row],'exit must be on carved floor');
 assert(locale.cavern.features.tzatzulNest.wallPerches.length>=6,'mother must have far wall perches');
 assert(locale.cavern.features.tzatzulNest.stoneSpikeClusters.length>=3,'player must have multiple risk/reward spike targets');
 for(const spike of locale.cavern.features.tzatzulNest.stoneSpikeClusters) {
   const cx=center.col, cy=center.row;
   const rad=Math.hypot(spike.col-cx,spike.row-cy);
   assert(rad>=6.5&&rad<=8.5,'stone hazard clusters must occupy optional high-risk side lanes, not the central boss path');
   assert(locale.tiles[spike.col+','+spike.row],'stone spike clusters must sit on genuine playable cavern floor');
 }

 assert(locale.cavern.features.tzatzulNest.hatchlings.length>=2,'mother has real hatchling adds specification');
}

// Exercise the real SDF and dual-contour pipeline, not just the authored footprint.
// The renderer uses FrontSide, so projected hits must face the incoming ray.
// Bin projected triangles once per mesh; dense coverage checks remain cheap.
function makeFacingSurfaceQuery(mesh) {
 const p=mesh.positions, indices=mesh.indices; // Native carved vertices and triangle indices.
 const bins=[new Map(),new Map(),new Map()]; // Per-axis projected unit cells, shared by the test rays.
 for(let k=0;k<indices.length;k+=3){
  const a=indices[k]*3,b=indices[k+1]*3,c=indices[k+2]*3; // Triangle vertex offsets.
  for(let axis=0;axis<3;axis++){
   const u=(axis+1)%3,v=(axis+2)%3;
   const bu=p[b+u]-p[a+u],bv=p[b+v]-p[a+v],cu=p[c+u]-p[a+u],cv=p[c+v]-p[a+v],det=bu*cv-bv*cu;
   if(Math.abs(det)<1e-8)continue;
   const triangle={a,b,c,bu,bv,cu,cv,det}; // Reused barycentric coefficients.
   for(let x=Math.floor(Math.min(p[a+u],p[b+u],p[c+u]));x<=Math.floor(Math.max(p[a+u],p[b+u],p[c+u]));x++){
    for(let y=Math.floor(Math.min(p[a+v],p[b+v],p[c+v]));y<=Math.floor(Math.max(p[a+v],p[b+v],p[c+v]));y++){
     const key=x+','+y;
     if(!bins[axis].has(key))bins[axis].set(key,[]);
     bins[axis].get(key).push(triangle);
    }
   }
  }
 }
 return function hasFacingSurface(axis,origin,direction,minDistance,maxDistance){
  const u=(axis+1)%3,v=(axis+2)%3; // Cyclic projection preserves normal orientation.
  const key=Math.floor(origin[u])+','+Math.floor(origin[v]);
  for(const {a,b,c,bu,bv,cu,cv,det} of bins[axis].get(key)||[]){
   if(det*direction>=-1e-8)continue; // The real renderer culls back faces.
   const ou=origin[u]-p[a+u],ov=origin[v]-p[a+v],wb=(ou*cv-ov*cu)/det,wc=(bu*ov-bv*ou)/det;
   if(wb< -1e-6||wc< -1e-6||wb+wc>1+1e-6)continue;
   const distance=(p[a+axis]+wb*(p[b+axis]-p[a+axis])+wc*(p[c+axis]-p[a+axis])-origin[axis])*direction;
   if(distance>=minDistance&&distance<=maxDistance)return true;
  }
  return false;
 };
}
function verifyCavernShell(map,locale) {
 const mesh=map.mesh, floor=new Set(map.floor.map(t=>t.join(','))); // Actual runtime floor and mesh.
 assert(mesh.positions.length>0&&mesh.indices.length>0,map.id+' must have a carved shell');
 assert(mesh.positions.every(Number.isFinite),map.id+' finite vertices');
 assert(mesh.indices.every(i=>Number.isInteger(i)&&i>=0&&i*3+2<mesh.positions.length),map.id+' valid triangle indices');
 const exit=locale.connectors[0], center=locale.cavern.features.tzatzulNest.arenaCenter;
 const hasFacingSurface=makeFacingSurfaceQuery(mesh); // Build the index once, not per probe.
 const plan=locale.cavern.features.tzatzulNest; // Every authored obstacle must sit on the actual walkable footprint.
 for(const obstacle of [...plan.wallPerches,...plan.stoneSpikeClusters])assert(floor.has(obstacle.col+','+obstacle.row),map.id+' off-floor obstacle '+obstacle.id);
 for(const [col,row] of map.floor){
  for(const x of [.2,.5,.8])for(const z of [.2,.5,.8]){
   assert(hasFacingSurface(1,[col+x,1,row+z],-1,.5,1.5),map.id+' missing inward-facing floor at '+(col+x)+','+(row+z));
   assert(hasFacingSurface(1,[col+x,.5,row+z],1,1.2,6.2),map.id+' missing inward-facing roof at '+(col+x)+','+(row+z));
  }
  for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]){
   if(floor.has((col+dx)+','+(row+dz))||(col===exit.col&&row===exit.row&&dz===1))continue;
   assert(hasFacingSurface(dx?0:2,[col+.5,1.4,row+.5],dx||dz,0,1.6),map.id+' missing inward-facing perimeter wall at '+col+','+row+' direction '+dx+','+dz);
   // Off-center rays can graze a stepped corner and hit a farther wall.
   for(const height of [.35,1.4,2.3])for(const offset of [.2,.5,.8]){
    assert(hasFacingSurface(dx?0:2,[col+(dx?.5:offset),height,row+(dz?.5:offset)],dx||dz,0,5),map.id+' open perimeter ray at '+col+','+row);
   }
  }
 }
 assert(hasFacingSurface(1,[center.col+.5,0,center.row+.5],1,3,6.2),map.id+' must retain an inward-facing tall vault');
}
const carveWindow={}; // Isolated actual runtime generator, shared by all four nest definitions.
for(const file of ['cavern-sculptor.js','cavern-generator.js']){
 vm.runInNewContext(fs.readFileSync('docs/js/'+file,'utf8'),{window:carveWindow,console});
}
for(const area of areaNames)for(let slot=0;slot<2;slot++){
 const locale=require('../docs/config/locales/locale_tzatzul_nest_'+area+'_'+slot+'.json');
 const grid=locale.cavern.generation.gridN; // Octree must recursively split into integer lattice coordinates.
 assert(grid>=16&&(grid&(grid-1))===0,'nest grid must be a power of two');
 verifyCavernShell(carveWindow.CavernGenerator.synthesizeLocaleCavernMapData(locale),locale);
}

const supports={point:(id,x,y,worldY)=>({id,dimension:0,x,y,worldY}),register:()=>true};
const w={PerchSupport:supports};
const source=fs.readFileSync('docs/js/tzatzul-cliff-sites.js','utf8');
vm.runInNewContext(source,{window:w,Math,Map,Set,console});
for(const area of areaNames){
 const network={cols:128,rows:128,routes:[],balconies:[
  {id:'a',x:25,z:35,y:12,depth:1,normal:{x:1,z:0},base:{y:7,footprint:[[25,35]]}},
  {id:'b',x:55,z:65,y:17,depth:1,normal:{x:1,z:0},base:{y:8,footprint:[[55,65]]}}
 ]};
 const plan=w.TzatzulCliffSites.plan(area,network);
 assert.equal(plan.length,2);
 for(let slot=0;slot<2;slot++){
   assert.equal(plan[slot].caveMapId,'map_i_den_tzatzul_'+area+'_'+slot,
      'spire and authored cavern must have identical stable entry target IDs');
   assert(indexIds.has(plan[slot].caveMapId));
   assert.equal(plan[slot].climbable,false,'no climb path to guarded nest');
 }
}
console.log('Tzatzul four authored high-vault cave arenas, exact spire identities and locale loader integration PASS.');
