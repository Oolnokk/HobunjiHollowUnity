// Pure collision math plus integration contracts; browser parity needs an actual avatar.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const windowStub={};
new Function('window',fs.readFileSync('docs/js/shoulder-pet-rotation-limits.js','utf8'))(windowStub);
const overlap=windowStub.ShoulderPetRotationLimits.trianglesOverlap;
const t=[0,0,0, 1,0,0, 0,1,0], ix=[0,3,6];
assert.equal(overlap(t,ix,[.2,.2,-1,.2,.2,1,.8,.2,0],ix,0),true,'intersecting cards');
assert.equal(overlap(t,ix,[2,0,0,3,0,0,2,1,0],ix,0),false,'coplanar separated cards');
assert.equal(overlap(t,ix,[.2,.2,1,.8,.2,1,.2,.8,1],ix,0),false,'parallel separated cards');
assert.equal(overlap(t,ix,[.2,.2,0,.8,.2,0,.2,.8,0],ix,0),true,'coplanar overlap');
assert.equal(overlap(t,ix,[.2,.2,.001,.8,.2,.001,.2,.8,.001],ix,.002),true,'clearance');
const runtime=fs.readFileSync('docs/js/shoulder-pet-attachment-runtime.js','utf8');
assert.match(runtime,/rotationLimits\?\.constrain/);
assert.match(runtime,/geometryConstraint/);
const game=fs.readFileSync('docs/game.js','utf8');
assert.match(game,/getOwnerPortraitMeshes: \(\) => \[_playerAvatarFrontMesh, _playerAvatarBackMesh\]/);
assert.match(game,/geometricDepth: true/);
console.log('shoulder pet geometry collision math and wiring passed');

const doc={createElement(){return {getContext(){return {drawImage(){},getImageData(x,y,w,h){return {data:new Uint8Array(w*h*4).fill(255)};}};}};}};
class V2 {set(x,y){this.x=x;this.y=y;return this;}}
class V3 {constructor(x=0,y=0,z=0){this.set(x,y,z);}set(x,y,z){this.x=x;this.y=y;this.z=z;return this;}applyMatrix4(){return this;}}
class Q {constructor(yaw){this.setFromAxisAngle(null,yaw);}setFromAxisAngle(axis,yaw){this.x=0;this.y=Math.sin(yaw/2);this.z=0;this.w=Math.cos(yaw/2);return this;}}
const uv={getX:i=>[0,1,0,1][i],getY:i=>[0,0,1,1][i]};
const index={count:6,getX:i=>[0,1,2,1,3,2][i]};
const map={image:{width:16,height:16},version:1,transformUv(v){return v;}};
let vertexReads=0; // The cache must not touch live mesh vertices during animation.
function mesh(points, deform) {
  return {geometry:{index,getAttribute(k){return k==='uv'?uv:{count:4};}},material:{map},matrix:{},matrixWorld:{},
    updateWorldMatrix(){},updateMatrixWorld(){},getVertexPosition(i,out){vertexReads++;return out.set(...(deform?deform(points[i],i):points[i]));}};
}
const owner=mesh([[-.6,.2,0],[.4,.2,0],[-.6,.8,0],[.4,.8,0]]);
const petPoints=[[0,0,-.25],[0,0,.25],[0,.4,-.25],[0,.4,.25]];
const g={isObject3D:true,children:[],updateWorldMatrix(){},updateMatrixWorld(){}};
const pet={avatarRef:{group:g,frontPlane:mesh(petPoints)}};
const args={ownerMeshes:[owner],pet,perch:{x:.45,y:.3,z:0},grip:{x:0,y:0,z:0},scale:{x:1,y:1,z:1},quaternion:new Q(Math.PI/2)};
const actual={};
new Function('window','document',fs.readFileSync('docs/js/shoulder-pet-rotation-limits.js','utf8'))(actual,doc);
const solver=actual.ShoulderPetRotationLimits.create({Vector2:V2,Vector3:V3});
let result=solver.constrain(args);
assert.equal(result.mode,'geometric-depth','rotate off a colliding body heading');
assert.ok(Math.abs(result.bodyOffsetDeg)>1);
assert.ok(result.checks>1,'first attachment prepares the angular table');
assert.equal(result.cacheHit,false);
const initialReads=vertexReads;
args.quaternion=new Q(0);
result=solver.constrain(args);
assert.ok(Math.abs(result.bodyOffsetDeg)<1e-5,'already separated body heading is preserved');
assert.equal(result.checks,0,'cached animation performs no collision checks');
assert.equal(result.cacheHit,true);
assert.equal(vertexReads,initialReads,'cached animation never samples vertices');
args.ownerFrameYaw=Math.PI/3;args.quaternion=new Q(Math.PI/3);
result=solver.constrain(args);
assert.equal(result.checks,0,'world heading does not invalidate owner-relative bounds');
assert.ok(Math.abs(result.bodyOffsetDeg)<1e-5);
assert.equal(vertexReads,initialReads);
args.ownerFrameYaw=0;
args.scale.y=1.02;args.quaternion=new Q(0);
result=solver.constrain(args);
assert.equal(result.checks,0,'ordinary breathing within the prepared envelope is cached');
assert.equal(vertexReads,initialReads);
args.scale.y=1;
pet.avatarRef.headRig={currentYawDeg:24,rig:{minDeg:-24,maxDeg:24}};
pet.avatarRef.updateHeadYaw=deg=>{pet.avatarRef.headRig.currentYawDeg=deg;};
pet.avatarRef.frontPlane=mesh(petPoints,(point,i)=>[point[0]-(i>=2?.25*pet.avatarRef.headRig.currentYawDeg/24:0),point[1],point[2]]);
args.quaternion=new Q(0);
result=solver.constrain(args);
assert.equal(result.mode,'geometric-depth','head can be clamped independently');
assert.ok(Math.abs(result.bodyOffsetDeg)<1e-5,'head limits preserve safe body heading');
assert.ok(result.headYawDeg<24 && result.headYawDeg>=0);
assert.equal(pet.avatarRef.headRig.currentYawDeg,result.headYawDeg);

const before=result.headYawDeg, headReads=vertexReads;
for(let i=0;i<20;i++) {
  pet.avatarRef.headRig.currentYawDeg=24;args.quaternion=new Q(0);
  result=solver.constrain(args);
  assert.equal(result.checks,0,'head animation does not rebuild the authored range');
  assert.equal(result.headYawDeg,before);
}
assert.equal(vertexReads,headReads,'head animation performs no geometry sampling');
args.perchSide=-1;args.quaternion=new Q(0);
assert.equal(solver.constrain(args).cacheHit,false,'the other mirrored side prepares its own envelope');
const mirroredReads=vertexReads;
args.perchSide=1;args.quaternion=new Q(0);
assert.equal(solver.constrain(args).cacheHit,true,'returning to a previously prepared side reuses its envelope');
assert.equal(vertexReads,mirroredReads);
console.log('cached shoulder angular envelope and runtime lookup passed');


// Fine proxies retain identity on RGB/texture-version refreshes and preserve
// the native triangle ownership across duplicated UV seams. A change in
// occupied alpha, visibility, or UV topology still invalidates the proxy.
{
  let alpha=255,reads=0;
  const fineDoc={createElement(){return {getContext(){return {drawImage(){},getImageData(x,y,w,h){
    reads++;return {data:new Uint8Array(w*h*4).fill(alpha)};
  }}}}}};
  const fakeWindow={ShoulderPetDeformationEnvelope:{create(_three,_coarse,fine){return {clearance:args=>fine(args.mesh)}}}};
  new Function('window','document',fs.readFileSync('docs/js/shoulder-pet-rotation-limits.js','utf8'))(fakeWindow,fineDoc);
  const coords=[[0,0],[1,0],[0,1],[1,0],[1,1],[0,1]];
  let uvReads=0;
  const uv={getX:i=>{uvReads++;return coords[i][0];},getY:i=>{uvReads++;return coords[i][1];},version:0};
  const map={image:{width:16,height:16},version:1,transformUv(v){return v;}};
  const material={map,alphaTest:.35,opacity:1};
  const mesh={material,geometry:{getAttribute:k=>k==='uv'?uv:{count:6}}};
  const solver=fakeWindow.ShoulderPetRotationLimits.create({Vector3:V3,Vector2:V2});
  const a=solver.clearance({mesh}),initialUVReads=uvReads;
  map.version++;assert.equal(solver.clearance({mesh}),a,'same occupied cells retain the identical fine proxy after upload');
  assert.equal(reads,2);
  alpha=60;map.version++;const faint=solver.clearance({mesh});
  assert.equal(faint.tris.length,0,'below alpha-test cutoff contributes no painted triangles');
  assert.equal(faint.samples,a.samples,'different alpha occupancy shares native topology');
  assert.equal(faint.sourceIndices,a.sourceIndices);assert.equal(uvReads,initialUVReads,'changed occupancy never rereads native UV triangles');
  alpha=255;map.version++;assert.equal(solver.clearance({mesh}),a,'returning silhouette reuses prior topology');
  material.visible=false;assert.equal(solver.clearance({mesh}).tris.length,0,'hidden face cannot cause a clearance contact');
  material.visible=true;uv.version++;assert.ok(solver.clearance({mesh})!==a,'UV changes rebuild topology');
  let area=0;
  for(const tri of a.tris){
    const pts=tri.map(id=>{
      const [aa,bb,cc,wa,wb,wc]=a.samples[id/3],ids=[aa,bb,cc].map(i=>a.sourceIndices[i/3]);
      const face=ids[0]<3?0:1;
      assert.ok(ids.every(i=>(i<3?0:1)===face),'each sample is bound to one native skin triangle');
      return {face,x:coords[ids[0]][0]*wa+coords[ids[1]][0]*wb+coords[ids[2]][0]*wc,
        y:coords[ids[0]][1]*wa+coords[ids[1]][1]*wb+coords[ids[2]][1]*wc};
    });
    assert.ok(pts.every(p=>p.face===pts[0].face),'fine triangle must not bridge duplicated UV seam');
    area+=Math.abs((pts[1].x-pts[0].x)*(pts[2].y-pts[0].y)-(pts[1].y-pts[0].y)*(pts[2].x-pts[0].x))/2;
  }
  assert.ok(Math.abs(area-1)<1e-9,'native clipped cells cover the square exactly without gaps or double coverage');
}
console.log('fine visible-alpha proxy identity and native triangle seam tests passed');
