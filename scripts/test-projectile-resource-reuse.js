'use strict';
const fs=require('node:fs');
const assert=require('node:assert/strict');
const ranged=fs.readFileSync('docs/js/combat/ranged-weapons.js','utf8');
const flask=fs.readFileSync('docs/js/alchemy-flasks.js','utf8');
const counts={};const options={flaskTrailPool:true};
const window={ProjectilePerformance:{enabled:k=>options[k]===true,count:(k,n=1)=>{counts[k]=(counts[k]||0)+n;}}};
class Resource { dispose(){this.disposals=(this.disposals||0)+1;} }
class Material extends Resource {
  constructor(opts){super();this.opacity=1;Object.assign(this,opts);this.color={value:opts.color,set(v){this.value=v;}};}
}
class Mesh {
  constructor(geometry,material){Object.assign(this,{geometry,material,position:{copy(){}}});}
}
let loads=0;const failures=[];
class TextureLoader {
  load(path,_ok,_progress,error){loads++;const tex=new Resource();tex.path=path;failures.push(error);return tex;}
}
const THREE={TextureLoader,MeshBasicMaterial:Material,SphereGeometry:Resource,Mesh,DoubleSide:2,AdditiveBlending:3};
const start=ranged.indexOf('  const projectileMaterialPool =');
const end=ranged.indexOf('  function createProjectileMesh(',start);
assert(start>=0&&end>start);
const api=new Function('THREE','window',ranged.slice(start,end)+'\nreturn {acquireGenericProjectileTexture,releaseGenericProjectileTexture,clearGenericProjectileTextures,genericProjectileTextures,acquireProjectileMaterial,releaseProjectileMaterial};')(THREE,window);
const a=api.acquireGenericProjectileTexture('arrow'),b=api.acquireGenericProjectileTexture('arrow');
assert.equal(a,b);assert.equal(loads,1);
const m1=api.acquireProjectileMaterial(a),m2=api.acquireProjectileMaterial(b);
assert.notEqual(m1,m2);
m1.opacity=.2;assert.equal(m2.opacity,1);
api.releaseProjectileMaterial(m1);assert.equal(a.disposals,undefined);
api.clearGenericProjectileTextures();assert.equal(a.disposals,undefined,'disabling must not release a live texture');
const c=api.acquireGenericProjectileTexture('arrow');assert.notEqual(a,c);
api.releaseProjectileMaterial(m2);assert.equal(a.disposals,1);
api.releaseGenericProjectileTexture(c);assert.equal(c.disposals,undefined,'retain idle cache entry');
assert.equal(api.acquireGenericProjectileTexture('arrow'),c);api.releaseGenericProjectileTexture(c);
api.clearGenericProjectileTextures();assert.equal(c.disposals,1);
const failed=api.acquireGenericProjectileTexture('bad');failures[failures.length-1]();assert.equal(failed.disposals,undefined);
api.releaseGenericProjectileTexture(failed);assert.equal(failed.disposals,1);
const retry=api.acquireGenericProjectileTexture('bad');assert.notEqual(retry,failed);api.releaseGenericProjectileTexture(retry);
for(let i=0;i<40;i++){const tex=api.acquireGenericProjectileTexture('url'+i);api.releaseGenericProjectileTexture(tex);}
assert(api.genericProjectileTextures.size<=16);
const scene={add(mesh){mesh.parent=this;},remove(mesh){mesh.parent=null;}};
const deps={THREE,getActiveScene:()=>scene};
const fs0=flask.indexOf('  function clearTrailPool('),fs1=flask.indexOf('  function update(dt)',fs0);
assert(fs0>=0&&fs1>fs0);
const fapi=new Function('window','deps','projectileTrails','flaskTrailResourcePool','FLASK_TRAIL_POOL_LIMIT',flask.slice(fs0,fs1)+'\nreturn {spawnProjectileTrail,disposeProjectileTrail,clearTrailPool,projectileTrails,flaskTrailResourcePool};')(window,deps,[],[],16);
function spawn(color){fapi.spawnProjectileTrail({definition:{particleColors:[color]},mesh:{position:{}},area:'arena'});return fapi.projectileTrails.pop();}
const red=spawn('red'),green=spawn('green');
assert.notEqual(red.geometry,green.geometry);assert.notEqual(red.material,green.material);
red.material.opacity=.2;fapi.disposeProjectileTrail(red);assert.equal(red.mesh.parent,null);assert.equal(red.geometry.disposals,undefined);
const blue=spawn('blue');assert.equal(blue.geometry,red.geometry);assert.equal(blue.material,red.material);assert.notEqual(blue.mesh,red.mesh);
assert.equal(blue.material.opacity,.7);assert.equal(blue.material.color.value,'blue');
fapi.disposeProjectileTrail(red);assert.equal(fapi.flaskTrailResourcePool.length,0,'duplicate retirement must not recycle a live resource');
fapi.disposeProjectileTrail(blue);fapi.disposeProjectileTrail(green);
fapi.clearTrailPool();assert.equal(blue.geometry.disposals,1);assert.equal(green.material.disposals,1);
options.flaskTrailPool=false;const plain=spawn('gold');fapi.disposeProjectileTrail(plain);assert.equal(plain.material.disposals,1);
console.log('Projectile resource reuse: shared generic texture leases, errors, eviction, independent opacity, and flask mote retirement/reset passed.');
