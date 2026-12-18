'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const {distanceField, sampleDistance, inflationWeight, labelRegions, regionAt} = require('../docs/tools/camera-geometry-lab/overwear-inflation.js');
const width = 20, height = 20; // Small synthetic garment with a hole and an asymmetric border.
function rgba(fill) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4, on = fill(x, y);
    pixels[i] = pixels[i + 1] = pixels[i + 2] = on ? 255 : 0; pixels[i + 3] = on ? 255 : 0; // White fill; opaque RGB matters for seams.
  }
  return pixels;
}
const shape = rgba((x,y) => x >= 2 && x < 17 && y >= 2 && y < 18 && !(x === 9 && y === 9));
const field = distanceField(shape,width,height);
const at = (x,y) => sampleDistance(field,(x+.5)/width,1-(y+.5)/height);
assert.equal(field.count,239);
assert.equal(at(2,5),0,'inked outer pixel remains flat');
assert.equal(at(9,9),0,'transparent hole does not bulge');
assert.equal(at(9,8),0,'hole edge stays flat');
assert.ok(at(5,5)>0,'interior inflates');
assert.equal(at(0,0),0,'transparent background does not bulge');
assert.equal(inflationWeight(0,8),0);
assert.equal(inflationWeight(4,8),.5);
assert.equal(inflationWeight(8,8),1);
assert.equal(inflationWeight(100,8),1);
assert.throws(()=>distanceField(new Uint8ClampedArray(4),2,2));
const full = distanceField(rgba(()=>true),width,height);
assert.equal(sampleDistance(full,.5/width,1-.5/height),0,'canvas edge is an alpha boundary too');
assert.ok(sampleDistance(full,.5,.5)>8,'fully opaque canvas has a finite interior');
assert.equal(distanceField(rgba(()=>false),width,height).count,0);

// Quilt: the INK field measures distance from black seams only. Transparent
// pixels are not seams, and a garment without ink has unbounded distance.
{
  const px = rgba((x,y) => x >= 2 && x < 18 && y >= 2 && y < 18);
  for (let y = 2; y < 18; y++) { const i = (y * width + 9) * 4; px[i] = px[i + 1] = px[i + 2] = 0; }
  const ink = distanceField(px,width,height,.35,56), plain = distanceField(px,width,height);
  const p = (f,x,y) => sampleDistance(f,(x+.5)/width,1-(y+.5)/height);
  assert.equal(ink.seams,16); assert.equal(plain.seams,0); assert.equal(ink.count,plain.count);
  assert.equal(p(ink,9,10),0,'ink pixel is distance 0 (the seam)');
  assert.ok(p(ink,6,10) > 1 && p(ink,6,10) > p(ink,8,10), 'distance grows away from the seam');
  assert.ok(p(ink,3,10) > 0 && p(ink,3,3) > 0, 'transparent border is not a seam');
  const none = distanceField(rgba((x,y) => x >= 2 && x < 18 && y >= 2 && y < 18),width,height,.35,56);
  assert.equal(none.seams,0); assert.ok(p(none,9,10) > width, 'no ink: unbounded');
}

// Cells: a black column splits the garment in two; a speck folds into id 0 and ink adopts a neighbour.
{
  const px = rgba((x,y) => x >= 2 && x < 18 && y >= 2 && y < 18);
  for (let y = 2; y < 18; y++) { const i = (y * width + 9) * 4; px[i] = px[i + 1] = px[i + 2] = 0; }
  const speck = (4 * width + 4) * 4; px[speck] = px[speck + 1] = px[speck + 2] = 0; // One isolated ink pixel.
  const r = labelRegions(px,width,height), at = (x,y) => regionAt(r,(x+.5)/width,1-(y+.5)/height);
  assert.equal(r.count,2); assert.deepEqual(r.areas.slice(1),[7*16-1,8*16]);
  assert.notEqual(at(5,10),at(13,10)); assert.ok(at(5,10)>0 && at(13,10)>0);
  assert.equal(at(0,0),0,'transparent is the default id');
  assert.ok(at(9,10)>0,'ink pixel adopts a neighbouring cell id');
  assert.equal(labelRegions(rgba(()=>false),width,height).count,0);
  // A shared owner map splits cells at a sprite boundary even without ink between them.
  const open2 = rgba((x,y) => x >= 2 && x < 18 && y >= 2 && y < 18);
  const owners = new Int32Array(width*height).map((_,i) => (i % width) < 10 ? 1 : 2);
  const split2 = labelRegions(open2,width,height,.35,56,owners);
  assert.equal(split2.count,2,'sprite boundary splits a cell'); assert.deepEqual(split2.owner.slice(1),[1,2]);
  assert.equal(labelRegions(open2,width,height).count,1,'without owners it is one cell');
  const tiny = rgba((x,y) => x >= 2 && x < 5 && y >= 2 && y < 4); // 6 px < MIN_REGION_PIXELS.
  assert.equal(labelRegions(tiny,width,height).count,0,'specks fold into default');
}

// Exercise production attach/update/dispose using the real vendored Three.js
// and an alpha-only Canvas fixture. Every face has distinct asymmetric art.
function canvas(data = rgba(()=>false)) {
  const item = {width,height,pixels:new Uint8ClampedArray(data)};
  const ctx = {
    globalCompositeOperation:'source-over',
    drawImage(source) {
      for(let i=3;i<item.pixels.length;i+=4) {
        const a=source.pixels[i]/255,b=item.pixels[i]/255;
        item.pixels[i]=Math.round(255*(this.globalCompositeOperation==='destination-out'?b*(1-a):a+b*(1-a)));
      }
    },
    getImageData(){return {data:item.pixels,width,height};},
  };
  item.getContext=()=>ctx;
  return item;
}
const context={console,performance:{now:()=>0}};
context.window=context;
vm.createContext(context);
const run = file => vm.runInContext(fs.readFileSync(file,'utf8'),context);
run('docs/vendor/three/three.global.min.js');
run('docs/js/portrait-torso-wrap.js');
run('docs/tools/camera-geometry-lab/overwear-inflation.js');
const T=context.THREE, inflation=context.HobunjiOverwearInflation;
let releases=0;
context.PNGPlaneAvatar={
  makeVariantCanvas(source,{flipX=false}={}) {
    const result=canvas(source.pixels);
    if(flipX) for(let y=0;y<height;y++)for(let x=0;x<width;x++) {
      const src=(y*width+width-1-x)*4,dst=(y*width+x)*4;
      result.pixels.set(source.pixels.subarray(src,src+4),dst);
    }
    return result;
  },
  makePortraitTexture(_T,art,name){
    const tex=new T.Texture(art);
    tex.name=name;tex.repeat.x=-1;tex.offset.x=1; // Game's default horizontal flip.
    tex.addEventListener('dispose',()=>releases++);
    return tex;
  },
};
const originalMaps=[new T.Texture(),new T.Texture()];
const mats=originalMaps.map(map=>new T.MeshBasicMaterial({map,alphaTest:.35,depthWrite:true}));
const geometry=new T.BufferGeometry();
// One isolated test vertex for each side at each U position, matching the game's
// duplicated front/rear grid. Skin indices/weights are real buffer attributes.
const uv=[.2,.5,.8,.2,.5,.8];
geometry.setAttribute('position',new T.Float32BufferAttribute(uv.flatMap(u=>[u-.5,0,0]),3));
geometry.setAttribute('uv',new T.Float32BufferAttribute(uv.flatMap(u=>[u,.5]),2));
geometry.setAttribute('normal',new T.Float32BufferAttribute([0,0,1,0,0,1,0,0,1,0,0,-1,0,0,-1,0,0,-1],3));
geometry.setAttribute('skinIndex',new T.Uint16BufferAttribute(new Array(24).fill(0),4));
geometry.setAttribute('skinWeight',new T.Float32BufferAttribute(uv.flatMap(()=>[1,0,0,0]),4));
geometry.addGroup(0,3,0);geometry.addGroup(3,3,1);
const source=new T.SkinnedMesh(geometry,mats),bone=new T.Bone(),root=new T.Group();
root.add(source);source.add(bone);source.bind(new T.Skeleton([bone]));
root.userData={neckRig:{skinnedPlane:source},portraitModelHeight:1};
context.HobunjiPortraitTorsoWrap.attach(T,source,{width:1,height:1});
const KEYS=['./assets/a/Left_Panel.png?v=1','./assets/b/Right_Panel.png'];
const slice = (art,cover,trace) => ({ready:true,below:canvas(rgba(()=>true)),garment:canvas(art),above:canvas(cover),trace});
// Front sprites: columns <15 belong to the first sprite, the rest to the second.
const frontTrace={width,height,ready:true,keys:KEYS,kinds:['flat','inflate'],owner:new Int32Array(width*height).map((_,i)=>(i%width)<15?1:2)};
const front=rgba((x,y)=>x>=11&&x<19&&y>=2&&y<18),rear=rgba((x,y)=>x>=11&&x<19&&y>=3&&y<17);
const split=[slice(front,rgba((x,y)=>x===18&&y===8),frontTrace),slice(rear,rgba(()=>false))];
const effect=inflation.attach(T,root,split),mesh=source.children.find(o=>o.name==='LabInflatedOverwear');
assert.ok(mesh.isSkinnedMesh);
assert.equal(mesh.skeleton,source.skeleton);
assert.ok(mesh.bindMatrix.equals(source.bindMatrix));
assert.equal(mesh.userData.noOutline,true);
assert.equal(mesh.visible,false);
assert.equal(mats[0].map,originalMaps[0]);
assert.equal(mats[1].map,originalMaps[1]);
const params={enabled:true,front:.2,rear:.1,falloff:5};
effect.update(params);
assert.ok(mesh.visible);
assert.notEqual(mats[0].map,originalMaps[0]);
assert.notEqual(mats[1].map,originalMaps[1]);
assert.deepEqual(Array.from(effect.snapshot().opaquePixels),[127,112],'higher layers carve out only the covered garment pixel');
const z=()=>Array.from({length:6},(_,i)=>mesh.geometry.getAttribute('position').getZ(i));
let depths=z();
assert.ok(Math.abs(effect.depthAt(0,.2,.5)-z()[0])<1e-6,'surface query equals the mesh vertex depth (front)');
assert.ok(Math.abs(effect.depthAt(1,.8,.5)-(-z()[5]))<1e-6||Math.abs(effect.depthAt(1,.8,.5)-Math.abs(z()[5]))<1e-6,'surface query equals the mesh vertex depth (rear)');
{const n=16,grid=effect.surfaceGrid(0,n);assert.equal(grid.length,n*n);assert.ok(Math.max(...grid)>0&&Math.max(...grid)<=.2+.01,'coarse grid holds real depth');
 assert.ok(Math.abs(effect.gridDepth(grid,n,.5,.5)-effect.depthAt(0,.5,.5))<.05,'bilinear read approximates the exact query');}
assert.ok(depths[0]>depths[2]+.05,'front mirrors the source texture exactly');
assert.ok(depths[5]<depths[3]-.04,'rear canvas and global flip cancel');
assert.ok(depths[0]>0&&depths[5]<0,'opposing outward surfaces');
assert.deepEqual(Array.from(source.geometry.getAttribute('position').array).filter((_,i)=>i%3===2),Array(6).fill(0),'source plane is unmoved');
assert.deepEqual(Array.from(mesh.geometry.getAttribute('uv').array),Array.from(geometry.getAttribute('uv').array),'authored UVs unchanged');
assert.deepEqual(Array.from(mesh.geometry.getAttribute('skinWeight').array),Array.from(geometry.getAttribute('skinWeight').array));
effect.update(params);assert.deepEqual(z(),depths,'repeated frame never accumulates depth');
const firstGeometry=mesh.geometry;
effect.update({...params,front:.05,rear:.1});assert.equal(mesh.geometry,firstGeometry,'slider reuses the geometry');
assert.ok(z()[0]<depths[0]);assert.equal(z()[5],depths[5],'front slider does not change rear');
effect.update({...params,portraitVisible:false});assert.equal(mesh.visible,false);
effect.update({...params,enabled:false});assert.equal(mesh.visible,false);
assert.equal(mats[0].map,originalMaps[0]);assert.equal(mats[1].map,originalMaps[1]);
effect.update(params);assert.deepEqual(z(),depths);
const oldGarmentGeometry=mesh.geometry,oldBodyGeometry=source.geometry;
source.geometry=oldBodyGeometry.clone(); // The shared portrait density slider replaces its mesh buffer.
effect.update(params);
assert.notEqual(mesh.geometry,oldGarmentGeometry,'retessellation rebuilds the separate garment grid');
assert.notEqual(mesh.geometry,source.geometry,'the garment owns the derived buffer');
assert.deepEqual(z(),depths,'rebuild preserves the current depth settings');
oldBodyGeometry.dispose();
effect.update({...params,quilt:true,seam:0});assert.ok(effect.snapshot().seamPixels.every(n=>n===0),'no ink in the fixture');
assert.equal(effect.snapshot().bridgedEdges,0,'fixture mesh has no seam to bridge');
assert.deepEqual(z(),depths,'quilt with no seams matches the plain silhouette field');
effect.update({...params,quilt:true,seam:1});assert.deepEqual(z(),depths,'seam level never changes a seamless garment');
effect.update(params);
// Per-sprite overrides (quilt mode only): they reach every cell that originates from the sprite.
assert.equal(JSON.stringify(effect.sprites().map(x=>[x.key,x.name,x.cells])),JSON.stringify([['(untraced)','(untraced)',1],[KEYS[0],'Left_Panel',1],[KEYS[1],'Right_Panel',1]]),'every cell belongs to one listed sprite');
assert.equal(effect.spriteName(KEYS[0]),'Left_Panel','URL and query reduce to the sprite file name');
assert.equal(effect.spriteIdAt(0,16,10),KEYS[1],'a map pixel resolves to its sprite');
assert.equal(effect.spriteIdAt(0,12,10),KEYS[0]);
const gap=.002,qparams={...params,quilt:true,seam:.25};
effect.update(qparams);const fullZ=z()[0];
assert.ok(effect.setSprite(KEYS[0],{scale:0}));effect.update(qparams);assert.equal(z()[0],fullZ,'the vertex lives on the other sprite');
assert.ok(effect.setSprite(KEYS[1],{scale:.5}));effect.update(qparams);
assert.ok(Math.abs((z()[0]-gap)/(fullZ-gap)-.5)<1e-6,'sprite height halves its cells');
assert.equal(z()[5],depths[5],'untraced rear sprite is a separate bucket');
assert.equal(effect.getSprite(KEYS[1]).scale,.5);assert.equal(effect.getSprite(KEYS[1]).cells,1);
effect.update(params);assert.ok(Math.abs((z()[0]-gap)/(depths[0]-gap)-.5)<1e-6,'sprite settings apply without quilt mode too');
assert.ok(effect.setSprite(KEYS[1],{scale:0}));effect.update(qparams);assert.ok(Math.abs(z()[0]-gap)<1e-6,'zero height flattens the sprite');
assert.ok(effect.setSprite('(untraced)',{scale:0}));effect.update(qparams);assert.ok(Math.abs(z()[5]+gap)<1e-6,'untraced sprite is settable too');
assert.equal(effect.setSprite('nope',{scale:2}),false,'unknown sprite');
assert.equal(effect.getSprite(KEYS[0]).mode,'flat','the compositor kind sets the default mode');
assert.equal(effect.getSprite(KEYS[1]).mode,'inflate');assert.equal(effect.getSprite('(untraced)').mode,'inflate');
effect.resetSprites();effect.update(qparams);
assert.ok(effect.setSprite(KEYS[1],{mode:'flat'}));effect.update(qparams);assert.ok(Math.abs(z()[0]-gap)<1e-6,'flat mode keeps only the base gap');
assert.equal(effect.getSprite(KEYS[1]).mode,'flat');
assert.ok(effect.setSprite(KEYS[1],{mode:'inflate'}));assert.equal(effect.getSprite(KEYS[1]).overrides,undefined);effect.update(qparams);assert.equal(z()[0],fullZ,'inflate is the default again');
assert.ok(effect.setSprite(KEYS[0],{mode:'inflate'}));assert.equal(effect.getSprite(KEYS[0]).mode,'inflate','a flat sprite can be switched on');
assert.ok(effect.setSprite(KEYS[0],{mode:'flat'}));assert.equal(effect.getSprite(KEYS[0]).mode,'flat');
effect.resetSprites();effect.update(qparams);assert.equal(z()[0],fullZ,'reset restores shared settings');
assert.equal(effect.getSprite(KEYS[0]).mode,'flat','reset restores default modes');
// Uniform: every cell gets the same multipliers whatever sprite it came from (flat sprites included); `add` is extra.
{
  const rise = (fullZ - gap) / .2; // The vertex's shape factor at slider 100%.
  const uni = {...qparams, uniform:true, uniformScale:1, uniformSeam:1, uniformFalloff:1};
  effect.update(uni);assert.ok(Math.abs(z()[0] - fullZ) < 1e-9,'neutral uniform multipliers match the default');
  assert.ok(effect.setSprite(KEYS[1],{mode:'flat'}));effect.update(qparams);assert.ok(Math.abs(z()[0]-gap)<1e-6,'per-sprite mode flattens it');
  effect.update(uni);assert.ok(Math.abs(z()[0] - fullZ) < 1e-9,'uniform ignores sprite mode: body sprites inflate too');
  assert.ok(effect.setSprite(KEYS[1],{mode:'flat',scale:0}));effect.update({...uni,uniformScale:2});
  assert.ok(Math.abs((z()[0]-gap)/(fullZ-gap)-2)<1e-6,'uniform height multiplies the shared slider');
  assert.ok(effect.setSprite(KEYS[1],{mode:'flat',add:.1}));effect.update({...uni,uniformScale:0});
  assert.ok(Math.abs(z()[0]-gap-.1*rise)<1e-6,'additive inflation is a fraction of height on top of the uniform amount');
  effect.update({...uni,uniformScale:1});assert.ok(Math.abs(z()[0]-fullZ-.1*rise)<1e-6,'additive stacks on the uniform amount');
  effect.update({...qparams});assert.ok(Math.abs(z()[0]-gap-.1*rise)<1e-6,'additive also applies per sprite (flat + add)');
  assert.equal(effect.getSprite(KEYS[1]).add,.1);
  effect.resetSprites();effect.update(qparams);assert.equal(z()[0],fullZ);assert.equal(effect.getSprite(KEYS[1]).add,0);
}
effect.update(params);assert.deepEqual(z(),depths);
// Pants: a separate skinned garment. Its art becomes the sprite 'pants'; per-vertex depth goes to the garment.
{
  const art = rgba((x,y)=>x>=4&&x<16&&y>=4&&y<16), puv = [.5,.5,.05,.95, .3,.7, .95,.05];
  const pgeo = new T.BufferGeometry();pgeo.setAttribute('uv',new T.Float32BufferAttribute(puv,2));
  const calls = [];
  const handle = {disposed:false,geometry:pgeo,texture:{image:canvas(art),id:7},material:{alphaTest:.01},setDepthOffsets:v=>{calls.push(v&&Array.from(v));return true;}};
  effect.attachPants(handle);
  const pp = {...params,front:.2,quilt:false};
  effect.update(pp);
  const first = calls.at(-1);
  assert.equal(first.length,4);assert.ok(first[0]>0&&first[0]<=.2+1e-6,'opaque pants centre rises');assert.equal(first[1],0,'transparent corner stays flat');
  assert.ok(effect.sprites().some(x=>x.key==='pants'&&x.cells===1),'pants join the sprite list');assert.equal(effect.getSprite('pants').mode,'inflate');
  const n = calls.length;effect.update(pp);assert.equal(calls.length,n,'unchanged settings do not re-upload');
  effect.update({...pp,front:.1});assert.ok(calls.at(-1)[0]<first[0],'front slider drives pants');
  assert.ok(effect.setSprite('pants',{mode:'flat'}));effect.update(pp);assert.ok(calls.at(-1).every(v=>v===0),'flat pants');
  assert.ok(effect.setSprite('pants',{mode:'inflate',scale:.5}));effect.update(pp);assert.ok(Math.abs(calls.at(-1)[0]-first[0]/2)<1e-6,'per-sprite height applies to pants');
  handle.texture={image:canvas(art),id:8};effect.update(pp);assert.ok(calls.at(-1)[0]>0,'new appearance texture re-bakes');
  effect.update({...pp,enabled:false});assert.equal(calls.at(-1),null,'disabling restores the authored pants');
  assert.ok(effect.setSprite('pants',{add:.1}));effect.update({...pp,front:0});assert.ok(calls.at(-1)[0]>0.05&&calls.at(-1)[0]<=.1+1e-6,'pants take additive inflation too');
  effect.update({...pp,uniform:true,uniformScale:3,uniformSeam:1,uniformFalloff:3});assert.ok(calls.at(-1)[0]>first[0],'uniform mode drives pants');
  effect.resetSprites();effect.update(pp);
}
const shader={uniforms:{},vertexShader:'#include <skinning_vertex>'};
mesh.material[0].onBeforeCompile(shader);
assert.match(shader.vertexShader,/hobunjiTorsoWrapZ/,'garment retains the existing torso wrap shader');
effect.dispose();effect.dispose();
assert.equal(releases,4,'owns and releases exactly four textures');
assert.equal(mesh.parent,null);assert.equal(mats[0].map,originalMaps[0]);assert.equal(source.skeleton.bones[0],bone);
console.log('overwear inflation: distance, quilt seams, holes, UV mirror, independent depth, shared skin/wrap, A/B and disposal passed');
