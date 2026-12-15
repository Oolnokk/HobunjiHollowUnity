// Executable unit tests for the independent LiveRootGrowth controller.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

class Vector3 {
  constructor(x=0,y=0,z=0){this.x=x;this.y=y;this.z=z;}
  clone(){return new Vector3(this.x,this.y,this.z);}
  copy(v){this.x=v.x;this.y=v.y;this.z=v.z;return this;}
  add(v){this.x+=v.x;this.y+=v.y;this.z+=v.z;return this;}
  sub(v){this.x-=v.x;this.y-=v.y;this.z-=v.z;return this;}
  multiplyScalar(k){this.x*=k;this.y*=k;this.z*=k;return this;}
  lerp(v,t){this.x+=(v.x-this.x)*t;this.y+=(v.y-this.y)*t;this.z+=(v.z-this.z)*t;return this;}
  distanceToSquared(v){return (v.x-this.x)**2+(v.y-this.y)**2+(v.z-this.z)**2;}
  distanceTo(v){return Math.sqrt(this.distanceToSquared(v));}
  toArray(){return [this.x,this.y,this.z];}
  fromBufferAttribute(attr,i){this.x=attr.getX(i);this.y=attr.getY(i);this.z=attr.getZ(i);return this;}
}
let nextMockUuid=1;
class Box3 {
  constructor(){this.min=new Vector3(Infinity,Infinity,Infinity);this.max=new Vector3(-Infinity,-Infinity,-Infinity);}
  setFromObject(object){
    const attr=object.geometry?.getAttribute?.('position');
    if(attr)for(let i=0;i<attr.count;i++){
      const v=object.localToWorld(new Vector3().fromBufferAttribute(attr,i));
      this.min.x=Math.min(this.min.x,v.x);this.min.y=Math.min(this.min.y,v.y);this.min.z=Math.min(this.min.z,v.z);
      this.max.x=Math.max(this.max.x,v.x);this.max.y=Math.max(this.max.y,v.y);this.max.z=Math.max(this.max.z,v.z);
    }
    for(const child of object.children||[]){
      const box=new Box3().setFromObject(child);
      if(!box.isEmpty()){
        this.min.x=Math.min(this.min.x,box.min.x);this.min.y=Math.min(this.min.y,box.min.y);this.min.z=Math.min(this.min.z,box.min.z);
        this.max.x=Math.max(this.max.x,box.max.x);this.max.y=Math.max(this.max.y,box.max.y);this.max.z=Math.max(this.max.z,box.max.z);
      }
    }
    return this;
  }
  isEmpty(){return this.min.x>this.max.x;}
  getCenter(result){return result.copy(this.min).add(this.max).multiplyScalar(.5);}
}
class Group {
  constructor(){this.uuid='mock-mesh-'+(nextMockUuid++);this.isObject3D=true;this.children=[];this.userData={};this.position=new Vector3();this.scale=new Vector3(1,1,1);this.quaternion={copy() {return this;}};this.rotation={x:0,y:0,z:0};this.visible=true;this.layers={mask:1,enable(n){this.mask|=(1<<n);},disable(n){this.mask&=~(1<<n);}};}
  add(...children){children.forEach(child=>{child.parent=this;this.children.push(child);});}
  remove(child){this.children=this.children.filter(item=>item!==child);child.parent=null;}
  traverse(fn){fn(this);this.children.forEach(child=>child.traverse(fn));}
  updateWorldMatrix(){}
  localToWorld(v){let node=this;while(node){v.add(node.position);node=node.parent;}return v;}
  worldToLocal(v){let node=this;while(node){v.sub(node.position);node=node.parent;}return v;}
  clone(recursive){
    const result=new this.constructor();
    result.position.copy(this.position);result.scale.copy(this.scale);result.rotation={...this.rotation};result.visible=this.visible;
    result.userData={...this.userData};
    if(recursive)this.children.forEach(child=>result.add(child.clone(true)));
    return result;
  }
}
class Attribute {
  constructor(points){this.points=points;this.count=points.length;}
  getX(i){return this.points[i].x;}getY(i){return this.points[i].y;}getZ(i){return this.points[i].z;}
  setXYZ(i,x,y,z){this.points[i].x=x;this.points[i].y=y;this.points[i].z=z;}
}
class Geometry {
  constructor(points){this.attribute=new Attribute(points||[new Vector3(),new Vector3(1,0,0),new Vector3(0,0,1)]);this.index={count:Math.max(3,this.attribute.count*3)};this.drawRange={start:0,count:Infinity};}
  getAttribute(name){return name==='position'?this.attribute:null;}
  setDrawRange(start,count){this.drawRange={start,count};}
  computeVertexNormals(){}
  dispose(){this.disposed=true;}
}
class PlaneGeometry extends Geometry {}
class TubeGeometry extends Geometry {
  constructor(curve,segments,radius,radial){
    const points=[];
    for(let ring=0;ring<=segments;ring++){
      const p=curve.getPointAt(ring/segments);
      for(let spoke=0;spoke<=radial;spoke++)points.push(p.clone().add(new Vector3(Math.cos(spoke)*radius,0,Math.sin(spoke)*radius)));
    }
    super(points);this.parameters={path:curve};this.index={count:segments*radial*6};
  }
}
class Material {
  constructor(){this.visible=true;}
  clone(){return new Material();}
  dispose(){this.disposed=true;}
}
class Mesh extends Group {
  constructor(geometry=new Geometry(),material=new Material()){
    super();this.isMesh=true;this.geometry=geometry;this.material=material;
  }
  clone(recursive){const c=new Mesh(this.geometry,this.material);c.name=this.name;c.position.copy(this.position);c.scale.copy(this.scale);c.visible=this.visible;c.userData={...this.userData};if(recursive)this.children.forEach(child=>c.add(child.clone(true)));return c;}
}
class Curve {
  constructor(points){this.points=points;}
  getPointAt(t){
    const x=t*(this.points.length-1),i=Math.min(this.points.length-2,Math.floor(x));
    return this.points[i].clone().lerp(this.points[i+1],x-i);
  }
}
const three={Group,Mesh,Vector3,Box3,PlaneGeometry,TubeGeometry,MeshBasicMaterial:Material,CatmullRomCurve3:Curve};
function fakeGrowth(parent,recipe){
  const output=new Group();
  const points=recipe.target==='floors'
    ? Array.from({length:40},(_,i)=>new Vector3((i%10-5)*.2,(parent.children.find(child=>child.userData.surfaceFoliageRole==='floors')?.position.y||0)+.045,Math.floor(i/10)*.3))
    : Array.from({length:12},(_,i)=>new Vector3(i%3-.8,.6+Math.floor(i/3)*.2,Math.floor(i/3)-1));
  output.add(new Mesh(new Geometry(points),new Material()));
  output.userData.generatedStrands=13;
  output.userData.surfaceGrowthEndpoints=recipe.target==='floors'?[]:[{start:[-.8,.5,-.8],end:[.8,.8,.8]}];
  output.userData.diagnostics='13 wrap strands';
  return output;
}
const calls=[];
const foliage={
  buildSurfaceGrowth(parent,recipe){calls.push({parent,recipe});return fakeGrowth(parent,recipe);},
  normalizeSurfaceGrowth(v){return v;},
  surfaceGrowthDefaults(){return {color:'#424242',texture:'assets/textures/wibbly_surface.png'};}
};
const windowMock={THREE:three,FoliageGenerator:foliage};
vm.runInNewContext(fs.readFileSync('docs/js/live-root-growth.js','utf8'),{window:windowMock,console});
const feature=windowMock.LiveRootGrowth;
assert.equal(feature.version,2);
const normalized=feature.normalizeRecipe({branchCount:Infinity,floorWidth:-2,targetDensity:5,duration:'NaN'});
assert.equal(normalized.branchCount,9);assert.equal(normalized.floorWidth,1);
assert.equal(normalized.targetDensity,5);assert.equal(normalized.duration,0.5);
assert.equal(feature.DEFAULTS.floorDensity,6);
assert.equal(feature.DEFAULTS.shapeInset,.035);
assert.equal(feature.DEFAULTS.volumeFillDepth,.24);
assert.equal(feature.normalizeRecipe({shapeInset:50,volumeFillDepth:50}).shapeInset,.5);
assert.equal(feature.normalizeRecipe({shapeInset:-3,volumeFillDepth:-4}).volumeFillDepth,0);
assert.equal(feature.DEFAULTS.targetDensity,6);
assert.equal(feature.normalizeRecipe({targetDensity:100,floorDensity:100}).targetDensity,6);
assert.equal(feature.normalizeRecipe({targetDensity:100,floorDensity:100}).floorDensity,6);
assert.equal(feature.normalizeRecipe({targetDensity:0.1}).targetDensity,0.1);
assert.equal(normalized.arcConcavity,.72,'old recipes inherit the concave default');
assert.equal(feature.normalizeRecipe({arcConcavity:10}).arcConcavity,1);
assert.equal(feature.normalizeRecipe({arcConcavity:-10}).arcConcavity,0);
const input=new Group();input.add(new Mesh(new Geometry(),new Material())); // Caller must retain its original visible source.
const options={target:input,recipe:{seed:'fixed',branchCount:4,floorY:-.4},THREE:three,foliage}; // Floor node below the target exercises a genuine rising concave arc.
const first=feature.create(options);
assert.equal(first.branches.length,4);
assert.equal(first.group.children.length,3);
assert.equal(input.children[0].visible,true,'hidden geometry must be cloned');
assert.equal(first.target.children[0].visible,false,'the imported furniture must be hidden');
assert.equal(first.getProgress(),0);
assert.equal(first.getDiagnostics().floorNodesFromWrap,true);
assert.equal(first.getDiagnostics().shapeWrapEndpointPairs,6);
assert.equal(first.getDiagnostics().floorDensityPasses,6);
assert.equal(first.getDiagnostics().shapeDensityPasses,6);
assert.equal(first.getDiagnostics().floorStrands,78);
assert.equal(first.getDiagnostics().shapeStrands,78);
assert.equal(calls.length,12,'six seeded floor Wraps and six seeded furniture Wraps must actually be generated');
const shapeRecipes=calls.slice(6,12).map(call=>call.recipe);
assert(shapeRecipes.every(recipe=>recipe.shrinkwrapFinal && recipe.shrinkwrapHidden && recipe.shrinkwrapInside),
  'every shape Wrap must shrinkwrap inward against actual invisible furniture');
assert.equal(shapeRecipes[0].inset,.035);
assert(Math.abs(shapeRecipes[5].inset-.275)<1e-10);
assert(shapeRecipes.every((recipe,i)=>i===0 || recipe.inset>shapeRecipes[i-1].inset),
  'volume-filling layers must move progressively deeper inside the target');
assert(calls.slice(0,6).every(call=>!call.recipe.shrinkwrapInside),
  'floor roots must remain ordinary exterior floor-wraps');
assert.equal(first.getDiagnostics().insideShrinkwrap,true);
assert(calls.every(call=>call.recipe.density===1),'each Wrap pass respects the shared generator density cap');
assert.equal(first.partGrowths.length,1,'one geometry part has one staged root target');
assert.equal(first.partGrowths[0].children.length,6,'each furniture part retains all six density layers');
assert.equal(first.getDiagnostics().partCount,1);
assert.equal(first.getDiagnostics().groundedParts.length,1);
const glbInput=new Group(), glbDriver=new Mesh(new Geometry(),new Material()); // Async GLB owner keeps a non-renderable placeholder geometry.
glbDriver.userData.furnitureGlbPart=true;glbDriver.userData.glbReady=true;glbDriver.userData.authoredPartId='glb-attachment';
glbDriver.position=new Vector3(0,1,0);glbDriver.add(new Mesh(new Geometry(),new Material()));
glbInput.add(glbDriver);
const glbCase=feature.create({...options,target:glbInput});
assert.equal(glbInput.children[0].isMesh,true,'the caller retains its original GLB driver');
assert.equal(glbCase.target.children[0].isMesh,undefined,'the growth clone replaces the placeholder with a group');
assert.equal(glbCase.target.children[0].children[0].isMesh,true,'real GLB child geometry is retained');
assert.equal(glbCase.target.children[0].position.y,1,'the wrapper retains original furniture transforms');
assert.equal(glbCase.target.children[0].userData.authoredPartId,'glb-attachment',
  'GLB-backed furniture keeps its authored particle attachment ID after placeholder removal');
glbCase.dispose();
const glbPending=new Group(),notLoaded=new Mesh(new Geometry(),new Material());
notLoaded.userData.furnitureGlbPart=true;glbPending.add(notLoaded);
assert.throws(()=>feature.create({...options,target:glbPending}),/not finished loading/);
const temple=JSON.parse(fs.readFileSync('docs/config/pieces/temple.json','utf8'));
assert(temple.surfaceGrowth.filter(layer=>layer.kind==='roots').every(layer=>layer.color===feature.TEMPLE_ROOT_FINISH.color && layer.texture===feature.TEMPLE_ROOT_FINISH.texture));
assert.deepEqual(first.rootFinish,feature.TEMPLE_ROOT_FINISH);
assert(calls.every(call=>call.recipe.color===feature.TEMPLE_ROOT_FINISH.color && call.recipe.texture===feature.TEMPLE_ROOT_FINISH.texture));
assert(first.branches.every(branch=>!!(branch.layers.mask&2) && branch.userData.noOutline===false));
assert.deepEqual(calls.slice(0,2).map(x=>x.recipe.style),['wrap','wrap']);
assert.deepEqual(calls.slice(0,2).map(x=>x.recipe.kind),['roots','roots']);
assert.equal(first.branches[0].geometry.drawRange.count,0);
assert(first.partGrowths[0].children.every(layer=>layer.children[0].geometry.drawRange.count===0),
  'all target Wrap layers must be hidden at growth start');
const compatibility=feature.create({...options,recipe:{...options.recipe,floorDensity:1,targetDensity:.4}});
assert.equal(compatibility.getDiagnostics().floorDensityPasses,1);
assert.equal(compatibility.getDiagnostics().shapeDensityPasses,1);
compatibility.dispose();
const second=feature.create(options);
const spine = branch => branch.geometry.parameters.path.points; // Authored control points, before the animation draw-range is applied.
assert.deepEqual(first.branches.map(branch=>spine(branch).map(point=>point.toArray())),
  second.branches.map(branch=>spine(branch).map(point=>point.toArray())),
  'identical seeds must reproduce every part of the new concave arc');
let checkedRising = 0; // Verifies that rising branches do not bow above their direct source-to-target chord.
for (const branch of first.branches) {
  const [start,p1,p2,end] = spine(branch);
  const rise = end.y - start.y;
  if (rise <= .01) continue; // Non-rising targets intentionally retain straight-height interpolation.
  checkedRising++;
  assert(p1.y < start.y + rise * .28, 'first control point must stay below its straight-line height');
  assert(p2.y < start.y + rise * .7, 'second control point must stay below its straight-line height');
  assert(p1.y >= start.y && p2.y >= p1.y && p2.y <= end.y,
    'concave path must rise monotonically and not plunge through the floor');
}
assert(checkedRising>0, 'the fixture must exercise branches rising toward furniture');
const finalTargets=first.branches.map(branch=>spine(branch).at(-1).toArray());
assert(finalTargets.some(pt=>pt[1]!==.5&&pt[1]!==.8),
  'new branches should aim at the inward-wrapped root centerlines, not exterior guide endpoints');
const straight = feature.create({...options,recipe:{...options.recipe,arcConcavity:0}}); // Zero concavity is the original chord-height control.
for (const branch of straight.branches) {
  const [start,p1,p2,end] = spine(branch),rise=end.y-start.y;
  assert(Math.abs(p1.y - (start.y + rise * .28)) < 1e-8, 'zero concavity restores linear early height');
  assert(Math.abs(p2.y - (start.y + rise * .7)) < 1e-8, 'zero concavity restores linear late height');
}
straight.dispose();
first.extend();
first.update(.25);assert.equal(first.getProgress(),.5,'default growth duration is half a second');
first.setProgress(1);
assert.equal(first.getProgress(),1);
assert(first.branches.every(x=>x.geometry.drawRange.count===x.userData.fullDrawCount));
assert(first.partGrowths[0].children.every(layer=>layer.children[0].geometry.drawRange.count===
  layer.children[0].geometry.index.count),'all shape Wrap layers must be revealed on completion');
first.retract();
for(let i=0;i<16;i++)first.update(.25);
assert.equal(first.getProgress(),0);
assert(first.branches.every(x=>x.geometry.drawRange.count===0));
// The authored runtime owns particle simulation; the root controller only gates it
// and duplicates attachment transforms without making the source mesh visible.
const emitterInput=new Group(), emitterPart=new Mesh(new Geometry(),new Material());
emitterPart.position=new Vector3(1,2,3);
emitterPart.userData.authoredPartId='glowing-top';
emitterInput.add(emitterPart);
emitterInput.userData.authoredParticleEmitters=[{id:'sparks',name:'Sparks',attachedPartId:'glowing-top',rate:24,enabled:false}]; // Growth must override an initially disabled authored emitter.
const emitted=[],disposables=[];
const emitterRuntime={createEmitterVisual(host,record){
  const anchor=host.userData.meshById.get(record.attachedPartId);
  assert(anchor,'particle attachment must resolve against the cloned furniture');
  assert(!anchor.isMesh && anchor.visible!==false,'particle anchors cannot be hidden furniture meshes');
  assert.equal(anchor.position.y,2,'authored part offset is retained');
  assert.equal(host.parent?.name,'Live root growth','particle host is not inside the hidden furniture');
  const visual={record,update(delta,active,override){emitted.push({delta,active,enabled:override?.enabled});},dispose(){disposables.push(record.id);}};
  return visual;
}};
const emission=feature.create({...options,target:emitterInput,emitterRuntime});
assert.equal(emission.getDiagnostics().furnitureEmitterCount,1);
assert.equal(emission.getDiagnostics().furnitureEmittersActive,false);
assert.equal(emitterInput.children[0].visible,true,'source furniture remains untouched');
assert.equal(emission.target.children[0].visible,false,'the cloned furniture remains hidden');
emission.extend();
emission.update(.25);
assert.equal(emitted.at(-1).active,false,'particles cannot emit during incomplete growth');
emission.update(.25);
assert.equal(emission.getProgress(),1);
assert.equal(emitted.at(-1).active,true,'emitters must activate precisely when the growth finishes');
assert.equal(emitted.at(-1).enabled,true,'growth completion must override originally disabled emitter flags');
const before=emitted.length;
emission.update(.1);
assert.equal(emitted.length,before+1,'completed emitters must continue updating with animation paused');
assert.equal(emitted.at(-1).active,true);
emission.retract();emission.update(.1);
assert.equal(emitted.at(-1).active,false,'retracting immediately disables new emission');
emission.pause();emission.setProgress(1);emission.update(.1); // Matches the editor scrub behavior: pause animation before seeking.
assert.equal(emitted.at(-1).active,true,'scrubbing to completion also starts effects');
emission.setProgress(0);emission.update(.1);
assert.equal(emitted.at(-1).active,false,'scrubbing below completion stops effects');
emission.dispose();emission.dispose();
assert.deepEqual(disposables,['sparks'],'particle resources are disposed only once');
// Only floor-adjacent posts/legs may receive floor branches. The upper
// tabletop and festival arch beam are reached through connected lower parts.
const makePart=(name,min,max)=>{
  const mesh=new Mesh(new Geometry([new Vector3(...min),new Vector3(...max),
    new Vector3(max[0],min[1],max[2])]),new Material());
  mesh.name=name;mesh.userData.authoredPartId=name;return mesh;
};
function verifyGroundFirst(label,parts,lowNames,highNames){
  const furniture=new Group();parts.forEach(p=>furniture.add(p));
  const beforeCalls=calls.length;
  const grown=feature.create({...options,target:furniture,recipe:{...options.recipe,branchCount:4}});
  const plan=grown.partPlan;
  assert.equal(plan.length,parts.length,label+': must plan each authored part separately');
  const grounded=plan.filter(p=>p.grounded);
  assert.deepEqual(Array.from(grounded,p=>p.label).sort(),lowNames.slice().sort(),
    label+': only floor-adjacent parts may be initial targets');
  for(const p of plan.filter(p=>highNames.includes(p.label))){
    assert(!p.grounded && p.parent!==null && p.depth>0,
      label+': each raised piece must have a grounded ancestor');
    let cursor=p;
    while(cursor.parent!==null)cursor=plan[cursor.parent];
    assert(cursor.grounded,label+': every raised part must lead back to a floor-connected part');
  }
  assert.equal(grown.connectors.length,parts.length-grounded.length,
    label+': each raised part must have an animated transfer shoot');
  const allowedEntryY=Math.max(...grounded.map(part=>
    part.bounds.min.y+Math.max(.12,(part.bounds.max.y-part.bounds.min.y)*.25)));
  assert(grown.branches.every(branch=>branch.geometry.parameters.path.points.at(-1).y<=allowedEntryY+.0001),
    label+': floor shoots must make first contact near the feet of each post/leg');
  const shapeCalls=calls.slice(beforeCalls+6);
  assert.equal(shapeCalls.length,parts.length*6,label+': six scoped wraps per piece');
  const budget=Math.max(4,Math.ceil(80/parts.length));
  assert.equal(grown.getDiagnostics().perPartStrandLimit,budget,label+': shared strand budget');
  assert(shapeCalls.every(call=>call.recipe.strandLimit===budget),
    label+': shape wraps must distribute density over parts rather than multiply the global 80-strand cap');
  for(const part of plan){
    assert(shapeCalls.slice(part.index*6,(part.index+1)*6)
      .every(call=>call.recipe.targetMeshId===part.mesh.uuid),
      label+': each wrap only scans one actual source mesh');
  }
  grown.setProgress(.40);
  assert(grown.partGrowths.some((part,i)=>plan[i].grounded &&
    part.children[0].children[0].geometry.drawRange.count>0),
    label+': grounded posts/legs must start filling first');
  assert(plan.every((part,i)=>part.grounded ||
    grown.partGrowths[i].children[0].children[0].geometry.drawRange.count===0),
    label+': raised tabletop/overhang cannot appear while the posts are still growing');
  grown.setProgress(1);
  assert(grown.partGrowths.every(part=>part.children.every(layer=>
    layer.children[0].geometry.drawRange.count===layer.children[0].geometry.index.count)),
    label+': growth completion fills every piece');
  assert(grown.connectors.every(conn=>conn.geometry.drawRange.count===conn.userData.fullDrawCount),
    label+': transfer shoots must fully extend');
  grown.retract();grown.update(.2);
  assert(plan.some((p,i)=>!p.grounded &&
    grown.partGrowths[i].children[0].children[0].geometry.drawRange.count===0),
    label+': upper structures retract before their supporting posts');
  assert(plan.some((p,i)=>p.grounded &&
    grown.partGrowths[i].children[0].children[0].geometry.drawRange.count>0),
    label+': supporting posts remain until the end of retraction');
  grown.dispose();return plan;
}
verifyGroundFirst('table',[
  makePart('left leg',[-.85,0,-.7],[-.65,1,-.5]),
  makePart('right leg',[.65,0,-.7],[.85,1,-.5]),
  makePart('tabletop',[-1,1,-.9],[1,1.2,.9])
],['left leg','right leg'],['tabletop']);
verifyGroundFirst('festival arch',[
  makePart('west post',[-2,0,-.2],[-1.7,3,.2]),
  makePart('east post',[1.7,0,-.2],[2,3,.2]),
  makePart('arch overhang',[-2.1,3,-.35],[2.1,3.4,.35])
],['west post','east post'],['arch overhang']);
// A pennant is thinner than the normal .045 root radius. Its generated
// strands need to be narrowed to live inside the fabric volume.
const narrow=new Group();
narrow.add(makePart('ground post',[0,0,0],[.2,2,.2]));
narrow.add(makePart('thin hanging pennant',[0,2,0],[.3,2.45,.015]));
const priorCalls=calls.length;
const narrowGrowth=feature.create({...options,target:narrow});
const narrowRecipes=calls.slice(priorCalls+6).filter(call=>
  call.recipe.targetMeshId===narrowGrowth.partPlan[1].mesh.uuid);
assert(narrowRecipes.length===6 && narrowRecipes.every(call=>call.recipe.radius<.01),
  'slender fabric/beam geometry needs appropriately thin interior roots');
narrowGrowth.dispose();
// A sparse/invalid grounded Wrap may have no actual root strands.
// Falling back to a floating tabletop would violate the floor-only rule.
const fallbackInput=new Group();
fallbackInput.add(makePart('support',[-.8,0,0],[-.6,1,.2]));
fallbackInput.add(makePart('raised surface',[-1,1,0],[1,1.2,1]));
const emptyGroundId=fallbackInput.children[0].uuid;
const fallbackFoliage={
  ...foliage,
  buildSurfaceGrowth(parent,recipe){
    const output=fakeGrowth(parent,recipe);
    // The clone gets a new UUID, so find the selection by the source part label.
    const groundMesh=parent.children.find(child=>child.isMesh&&child.name==='support');
    if(recipe.targetMeshId===groundMesh?.uuid) {
      output.children=[];output.userData.surfaceGrowthEndpoints=[];output.userData.generatedStrands=0;
    }
    return output;
  }
};
const fallback=feature.create({...options,target:fallbackInput,foliage:fallbackFoliage});
assert(fallback.getDiagnostics().shapeEndpointFallback,
  'the no-wrap grounded fixture must actually exercise the geometric fallback');
assert(fallback.branches.every(branch=>branch.geometry.parameters.path.points.at(-1).y<=1),
  'when grounded wraps are empty, floor roots still must not target the raised tabletop');
fallback.dispose();
const scene=new Group();scene.add(first.group); // Disposal must detach from a real scene parent.
const ruinSubstrate=new Group(); // Generated architecture enters the same hidden target graph as furniture.
const roomFloor=new Mesh(new Geometry([new Vector3(-3,0,-3),new Vector3(3,0,-3),new Vector3(3,0,3)]),new Material());
roomFloor.name='Generated brick floor';roomFloor.userData.liveRootFloor=true;roomFloor.userData.surfaceFoliageRole='floors';
const roomWall=new Mesh(new Geometry([new Vector3(-3,0,-3),new Vector3(3,0,-3),new Vector3(3,3,-3)]),new Material());
roomWall.name='Generated wall';roomWall.userData.ruinInteriorWall=true;
ruinSubstrate.add(roomFloor,roomWall);
const roomCase=feature.create({...options,substrate:ruinSubstrate,recipe:{seed:'single-room',floorDensity:2,targetDensity:3}});
assert.equal(roomCase.getDiagnostics().substrate,'ruin');
assert.equal(roomCase.group.children[0].children.length,0,'a ruin must not contain a synthetic plane or permanent flat floor growth');
assert.equal(roomCase.partPlan.length,3,'the generated floor, wall and selected furniture all receive staged roots');
assert.deepEqual(Array.from(roomCase.getDiagnostics().groundedParts),['Generated brick floor'],
  'the actual room floor must grow before the walls, even though walls also touch floor height');
const wallPlan=roomCase.partPlan.find(part=>part.label==='Generated wall');
assert(wallPlan.depth>0);
assert.equal(roomCase.floorGrowth.children.length,2,'room floor density uses the existing floor setting');
assert.equal(roomCase.partGrowths[wallPlan.index].children.length,3,'wall density uses the existing shape setting');
assert(roomCase.partPlan.every(part=>part.mesh.visible===false),'all original stone and furniture geometry stays hidden');
roomCase.setProgress(0);
assert(roomCase.floorGrowth.children.every(layer=>layer.children[0].geometry.drawRange.count===0),
  'unlike the old substrate, generated floor roots retract completely');
roomCase.setProgress(.4);
assert(roomCase.floorGrowth.children.every(layer=>layer.children[0].geometry.drawRange.count>0));
assert(roomCase.partGrowths[wallPlan.index].children.every(layer=>layer.children[0].geometry.drawRange.count===0),
  'walls must wait until their rooted floor stage completes');
roomCase.setProgress(1);
assert(roomCase.partGrowths.every(part=>part.children.every(layer=>layer.children[0].geometry.drawRange.count>0)));
const floorRoots=roomCase.floorGrowth.children[0].children[0].geometry; // Disposal frees staged floor roots exactly as it frees furniture roots.
roomCase.dispose();
assert(floorRoots.disposed);
assert.equal(roomFloor.visible,true,'caller-owned ruin source remains untouched');
assert.equal(roomFloor.geometry.disposed,undefined,'rebuilds must retain reusable generated stone geometry');
const roomEmission=feature.create({...options,target:emitterInput,substrate:ruinSubstrate,emitterRuntime}); // Combining architecture and furniture must preserve authored effects and attachment transforms.
assert.equal(roomEmission.getDiagnostics().furnitureEmitterCount,1);
roomEmission.setProgress(1);roomEmission.update(.01);
assert.equal(emitted.at(-1).active,true);
roomEmission.setProgress(.9);roomEmission.update(.01);
assert.equal(emitted.at(-1).active,false);
roomEmission.dispose();
const preparedSource=fakeGrowth(input,{target:'all'}); // Existing vegetation is borrowed, including growth nodes above floor level.
preparedSource.position.y=3;preparedSource.position.x=2;
const sourceGeometry=preparedSource.children[0].geometry,sourceRange={...sourceGeometry.drawRange};
const fromVegetation=feature.create({...options,growthSource:preparedSource});
assert(fromVegetation.getDiagnostics().preparedVegetation);
assert(fromVegetation.getDiagnostics().floorNodesFromWrap);
assert.equal(fromVegetation.group.children[0].children.length,0,'prepared ruins must not create a synthetic floor');
assert(fromVegetation.branches.every(branch=>branch.geometry.parameters.path.points[0].y>=3),'new shoots must start on the supplied wall vegetation, not at floor height');
fromVegetation.setProgress(1);fromVegetation.setProgress(0);
assert.deepEqual(sourceGeometry.drawRange,sourceRange,'reset must not retract the pre-grown cover');
fromVegetation.dispose();assert.equal(sourceGeometry.disposed,undefined,'the animated instance must never dispose caller-owned vegetation');
assert.throws(()=>feature.create({...options,growthSource:{}}),/prepared vegetation/);
assert.throws(()=>feature.create({...options,growthSource:new Group()}),/no usable growth nodes/);
const priorVines=calls.length;
const preparedVines=feature.create({...options,target:new Group(),substrate:ruinSubstrate,kind:'vines',progress:1});
assert(calls.slice(priorVines).every(call=>call.recipe.kind==='vines'&&call.recipe.shrinkwrapInside),'prepared cover must use the existing vine Wrap and inward shrinkwrap');
assert.equal(preparedVines.getProgress(),1);preparedVines.dispose();
assert.throws(()=>feature.create({...options,substrate:{}}),/Three.js ruin group/);
assert.throws(()=>feature.create({...options,substrate:new Group()}),/liveRootFloor/);
const owned=first.branches[0].geometry;first.dispose();first.dispose();
assert.equal(owned.disposed,true);
assert.equal(first.group.parent,null);
assert.throws(()=>feature.create({target:null,THREE:three,foliage}),/furniture group/);
assert.match(fs.readFileSync('docs/tools/index.html','utf8'),/live-root-growth\/index\.html/);
assert.match(fs.readFileSync('docs/tools/live-root-growth/index.html','utf8'),/js\/live-root-growth\.js\?v=[A-Za-z0-9_-]+/);
assert.match(fs.readFileSync('docs/tools/live-root-growth/index.html','utf8'),/id="arcConcavity"/);
assert(fs.readFileSync('docs/tools/live-root-growth/tool.js','utf8').includes("'arcConcavity'"), 'the UI must save and restore arc concavity');
assert(fs.readFileSync('docs/tools/live-root-growth/tool.js','utf8').includes("'shapeInset'"), 'the editor must preserve inset in exported recipes');
assert(fs.readFileSync('docs/tools/live-root-growth/tool.js','utf8').includes("'volumeFillDepth'"), 'the editor must preserve volumetric fill depth');
const authorHtml=fs.readFileSync('docs/tools/live-root-growth/index.html','utf8');
assert.match(authorHtml,/id="floorDensity"[^>]*value="6"/);
assert.match(authorHtml,/id="targetDensity"[^>]*value="6"/);
assert.match(authorHtml,/id="duration"[^>]*value="\.5"/);
assert.match(authorHtml,/id="shapeInset"[^>]*value="\.035"/);
assert.match(authorHtml,/id="volumeFillDepth"[^>]*value="\.24"/);
const foliageSource=fs.readFileSync('docs/js/foliage-generator.js','utf8');
assert(foliageSource.includes('shrinkwrapHidden: value.shrinkwrapHidden === true'));
assert(foliageSource.includes('shrinkwrapInside: value.shrinkwrapInside === true'));
assert(foliageSource.includes('settings.shrinkwrapInside?-depth:depth'));
const authoredIndex=JSON.parse(fs.readFileSync('docs/config/furniture-authored/index.json','utf8'));
assert(authoredIndex.furniture.some(entry=>entry.key==='woodenDoor'));
const editor=fs.readFileSync('docs/tools/live-root-growth/tool.js','utf8');
assert(editor.includes('config/furniture-authored/index.json'));
assert(editor.includes('git/trees/'));
assert(editor.includes('function importRepoFurniture('));
assert(editor.includes('scene.overrideMaterial = shellOutlineMaterial'));
assert(editor.includes('camera.layers.set(1)'));
const strandHelpers=fs.readFileSync('docs/js/live-root-growth.js','utf8'); // Execute the same whole-ring reveal used by real furniture geometry.
const revealContext={clamp:(v,a,b)=>Math.max(a,Math.min(b,v)),smooth:t=>{const x=Math.max(0,Math.min(1,t));return x*x*(3-2*x);}};vm.createContext(revealContext);
vm.runInContext(strandHelpers.slice(strandHelpers.indexOf('  function prepareStrandReveal('),strandHelpers.indexOf('  // Indexed triangles are grouped')),revealContext);
const revealPositions=[],revealIndices=[],revealStrands=[]; // Different strand lengths must reveal contiguous sections independently.
for(const segments of [4,6]){
  const vertexStart=revealPositions.length/3,indexStart=revealIndices.length;
  for(let ring=0;ring<=segments;ring++)for(let spoke=0;spoke<4;spoke++){const angle=(spoke%3)*Math.PI*2/3;revealPositions.push(Math.cos(angle)*.1,ring*.2,Math.sin(angle)*.1);}
  for(let ring=0;ring<segments;ring++)for(let spoke=0;spoke<3;spoke++){const a=vertexStart+ring*4+spoke,b=a+4;revealIndices.push(a,a+1,b,b,a+1,b+1);}
  revealStrands.push({vertexStart,indexStart,radial:3,ringCount:segments+1});
}
const revealAttribute={array:new Float32Array(revealPositions),count:revealPositions.length/3,getX(i){return this.array[i*3];},getY(i){return this.array[i*3+1];},getZ(i){return this.array[i*3+2];}};
const revealMesh={userData:{},geometry:{index:{array:new Uint16Array(revealIndices)},getAttribute:()=>revealAttribute,setDrawRange(start,count){this.drawRange={start,count};}}};
revealContext.mesh=revealMesh;revealContext.strands=revealStrands;
assert(vm.runInContext('prepareStrandReveal(mesh,strands)',revealContext));
vm.runInContext('revealStrands(mesh,.625)',revealContext);assert.equal(revealMesh.geometry.drawRange.count,5*18,'only complete consecutive ring sections may be visible');
for(const strand of revealStrands){const tip=(strand.vertexStart+strand.front*4)*3;for(let spoke=1;spoke<4;spoke++)for(let axis=0;axis<3;axis++)assert(Math.abs(revealAttribute.array[tip+axis]-revealAttribute.array[tip+spoke*3+axis])<1e-7,'each moving tip must close at one point');}
const partialReveal=revealAttribute.array.slice(); // Returning to a previous scrub position must not accumulate deformations.
vm.runInContext('revealStrands(mesh,.2);revealStrands(mesh,.625)',revealContext);assert.deepEqual(revealAttribute.array,partialReveal);
vm.runInContext('revealStrands(mesh,1)',revealContext);assert.equal(revealMesh.geometry.drawRange.count,revealIndices.length);assert.deepEqual(revealAttribute.array,new Float32Array(revealPositions),'completion must restore the exact finished root geometry');
vm.runInContext('revealStrands(mesh,0)',revealContext);assert.equal(revealMesh.geometry.drawRange.count,0);assert.deepEqual(revealAttribute.array,new Float32Array(revealPositions));
const timedAttribute={...revealAttribute,array:new Float32Array(revealPositions)}; // Delayed detail paths must wait until the entry trunk has grown.
const timedMesh={userData:{},geometry:{index:{array:new Uint16Array(revealIndices)},getAttribute:()=>timedAttribute,setDrawRange(start,count){this.drawRange={start,count};}}};
revealContext.mesh=timedMesh;revealContext.strands=revealStrands.map((strand,i)=>({...strand,startTime:i===0?.4:0,endTime:i===0?1:.3}));
vm.runInContext('prepareStrandReveal(mesh,strands);revealStrands(mesh,.2)',revealContext);assert.equal(timedMesh.geometry.drawRange.count,4*18,'fork/detail strands cannot reveal before their own start time');
assert.equal(feature.normalizeRecipe({detailPreservation:4,knotDensity:-1,minRootRadius:Infinity}).detailPreservation,1);
assert.equal(feature.normalizeRecipe({knotDensity:-1}).knotDensity,0);
assert.equal(feature.normalizeRecipe({minRootRadius:Infinity}).minRootRadius,.008);
assert.equal(feature.normalizeRecipe({minRootRadius:0}).minRootRadius,.002);
const roughnessHelper=editor.slice(editor.indexOf('  function readRuinRoughness('),editor.indexOf('  const {ruinRockGeometry')); // Execute the preview's saved-setting validator without creating WebGL.
const roughnessContext={$:()=>({value:'.3'})};vm.createContext(roughnessContext);vm.runInContext(roughnessHelper,roughnessContext);
for(const [value,expected] of [[0,0],[1,1],[-2,0],[4,1],['.25',.25],[NaN,.3],[undefined,.3],[Infinity,.3]]){
  roughnessContext.value=value;assert.equal(vm.runInContext('readRuinRoughness(value)',roughnessContext),expected);
}
const scenerySource=fs.readFileSync('docs/js/stone-age-ruin-scenery.js','utf8'); // Shared geometry now lives outside the editor, alongside the playable ruin.
const prismHelper=scenerySource.slice(scenerySource.indexOf('  function ruinRockGeometry('),scenerySource.indexOf('  function makeRuinStoneMaterial(')); // Exercise extrusion before roughening, including caller/temporary geometry ownership.
const prismSource={computeBoundingBox(){},boundingBox:{getSize:out=>out.copy(new Vector3(4,3,0)),getCenter:out=>out.copy(new Vector3(1,2,.1))}};
const prismContext={T:{Vector3,BoxGeometry:class{constructor(x,y,z){this.dimensions=[x,y,z];}translate(x,y,z){this.center=[x,y,z];}dispose(){this.disposed=true;}}},mesh:{geometry:prismSource,userData:{ruinInteriorWall:true}},window:{ProceduralFurniture:{createRockGeometry(input,settings){prismContext.input=input;prismContext.settings=settings;return 'rock';}}}};
vm.createContext(prismContext);vm.runInContext(prismHelper,prismContext);
assert.equal(vm.runInContext('ruinRockGeometry(mesh,{roughness:.8})',prismContext),'rock');
assert.deepEqual(prismContext.input.dimensions,[4,3,.45]);assert.deepEqual(prismContext.input.center,[1,2,.1]);assert(prismContext.input.disposed);assert.equal(prismContext.settings.roughness,.8);
prismContext.mesh={geometry:prismSource,userData:{}};vm.runInContext('ruinRockGeometry(mesh,{})',prismContext);assert.equal(prismContext.input,prismSource,'floor and pillar geometry must not be extruded');
const foliageRadiusHelper=foliageSource.slice(foliageSource.indexOf('  function varySurfaceStrandRadii('),foliageSource.indexOf('  function shrinkwrapSurfaceStrands(')); // Execute the same cross-section scaler used by all initial-cover strands.
const radiusContext={lerp:(a,b,t)=>a+(b-a)*t,hash3:()=>.4};vm.createContext(radiusContext);vm.runInContext(foliageRadiusHelper,radiusContext);
const makeRadiusGeometry=()=>{const points=[];for(let ring=0;ring<2;ring++)for(let side=0;side<6;side++){const angle=(side%5)*Math.PI*2/5;points.push(new Vector3(Math.cos(angle),ring,Math.sin(angle)));}const g=new Geometry(points);g.computeBoundingSphere=()=>{};return g;};
radiusContext.geometries=[makeRadiusGeometry(),makeRadiusGeometry(),makeRadiusGeometry()];
const radiusReport=vm.runInContext('varySurfaceStrandRadii(geometries,{radius:.2,radiusScaleMin:.6,radiusScaleMax:1.5},123)',radiusContext);
assert.equal(radiusReport.strandRadiusMin,.12);assert(Math.abs(radiusReport.strandRadiusMax-.3)<1e-10);
for(const [index,expected] of [[0,.6],[1,1.5]]){const p=radiusContext.geometries[index].getAttribute('position');assert(Math.abs(Math.hypot(p.getX(0),p.getZ(0))-expected)<1e-9);assert.equal(p.getY(0),0);assert.equal(p.getY(6),1);}
radiusContext.geometries=[makeRadiusGeometry()];vm.runInContext('varySurfaceStrandRadii(geometries,{radius:.1,radiusScaleMin:1,radiusScaleMax:1.5},123)',radiusContext);assert.equal(radiusContext.geometries[0].getAttribute('position').getX(0),1,'normal vine width must be the minimum');
const colorHelper=editor.slice(editor.indexOf('  function normalizePreviewColor('),editor.indexOf('  function readPreviewColors(')); // Hex validation protects typed/imported HSL picker colours.
const colorContext={};vm.createContext(colorContext);vm.runInContext(colorHelper,colorContext);
for(const [value,expected] of [['#ABC123','#abc123'],[' #123456 ','#123456'],['red','#4f514b'],['#xyz','#4f514b'],[null,'#4f514b']]){colorContext.value=value;assert.equal(vm.runInContext('normalizePreviewColor(value,"#4f514b")',colorContext),expected);}
console.log('Live root growth: wrap reuse, source preservation, deterministic nodes, controls, retraction, disposal and Tools Hub wiring passed.');
(async()=>{
  let turns=0;const progress=[]; // Cooperative creation must pause between layers while preserving the synchronous geometry.
  const asyncCase=await feature.createAsync({...options,schedule:async()=>{turns++;},onProgress:step=>progress.push(step)});
  assert(turns>12&&progress.length===12,'the six floor and six shape layers must give input/progress a chance to run');
  assert.deepEqual(asyncCase.branches.map(branch=>branch.geometry.parameters.path.points.map(point=>point.toArray())),
    first.branches.map(branch=>branch.geometry.parameters.path.points.map(point=>point.toArray())));
  asyncCase.dispose();
  const signal={aborted:false},generated=[];let cancelTurns=0; // Abort during construction, before an instance can be returned.
  await assert.rejects(feature.createAsync({...options,signal,
    foliage:{...foliage,buildSurfaceGrowth(parent,recipe){const group=fakeGrowth(parent,recipe);generated.push(group);return group;}},
    schedule:async()=>{if(++cancelTurns===4)signal.aborted=true;}}),error=>error.name==='AbortError');
  assert(generated.length>0);
  assert(generated.every(group=>group.children.every(mesh=>mesh.geometry.disposed&&mesh.material.disposed)),
    'cancel must free every partially generated layer');
  assert.equal(input.children[0].geometry.disposed,undefined,'cancel must retain the caller-owned source');
  const templeRecipes=JSON.parse(fs.readFileSync('docs/config/pieces/temple.json','utf8')).surfaceGrowth,templeSnapshot=JSON.stringify(templeRecipes),staticCalls=[];
  const templeCover=await feature.createCoverAsync({...options,target:ruinSubstrate,recipes:templeRecipes,seed:'temple-cover-test',schedule:async()=>{},
    foliage:{...foliage,buildSurfaceGrowth(parent,recipe){staticCalls.push(recipe);return fakeGrowth(parent,recipe);}}});
  assert.equal(staticCalls.length,templeRecipes.length,'each authored Temple layer must run exactly once');
  staticCalls.forEach((actual,index)=>{for(const [key,value] of Object.entries(templeRecipes[index]))if(key!=='seed')assert.deepEqual(actual[key],value,'Temple '+key+' must remain independent of structure settings');});
  const coverRecipeHelper=scenerySource.slice(scenerySource.indexOf('  function coverRecipes('),scenerySource.indexOf('  // The playable generator owns collision')),coverRecipeContext={templeCoverRecipes:templeRecipes};
  vm.createContext(coverRecipeContext);vm.runInContext(coverRecipeHelper,coverRecipeContext);const varied=vm.runInContext('coverRecipes(templeCoverRecipes,"#8b7451")',coverRecipeContext);
  assert.equal(varied.length,7,'initial cover must add woven vines plus root and vine floor passes');
  assert(varied.every(r=>r.shrinkwrapFinal===true&&r.strandLimit<=80),'all initial vegetation must shrinkwrap onto final stone with bounded per-layer budgets');
  for(let i=0;i<templeRecipes.length;i++){assert(varied[i].density>=templeRecipes[i].density);assert(varied[i].strandLimit>=templeRecipes[i].strandLimit);}
  for(const kind of ['roots','vines'])assert(varied.some(r=>r.kind===kind&&r.target==='floors'&&r.count===80&&r.density===1),'both kinds must cover the rock floor');
  assert(varied.filter(r=>r.kind==='roots').every(r=>r.radiusScaleMin===.6&&r.radiusScaleMax===1.5));
  assert(varied.filter(r=>r.kind==='vines').every(r=>r.radiusScaleMin===1&&r.radiusScaleMax===1.5));
  assert.equal(JSON.stringify(templeRecipes),templeSnapshot,'preparing cover must not mutate the authored Temple configuration');
  assert.equal(templeCover.getProgress(),1);assert.equal(templeCover.getDiagnostics().recipeCount,4);
  const templeGeometry=templeCover.targetGrowth.children[0].children[0].geometry;let instanceDisposals=0;templeCover.target.isInstancedMesh=true;templeCover.target.dispose=()=>{instanceDisposals++;};templeCover.dispose();assert.equal(instanceDisposals,1,'prepared scenery must release its owned instance buffers without disposing borrowed source geometry');assert(templeGeometry.disposed);assert.equal(roomFloor.geometry.disposed,undefined);
  const cancelCover={aborted:false},coverLayers=[];
  await assert.rejects(feature.createCoverAsync({...options,target:ruinSubstrate,recipes:templeRecipes,signal:cancelCover,schedule:async()=>{},
    foliage:{...foliage,buildSurfaceGrowth(parent,recipe){const layer=fakeGrowth(parent,recipe);coverLayers.push(layer);cancelCover.aborted=true;return layer;}}}),error=>error.name==='AbortError');
  assert(coverLayers.length===1&&coverLayers[0].children[0].geometry.disposed,'cancel must release partially generated static cover');
  console.log('Cooperative root generation: deterministic layers, browser yields and cancellation cleanup passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});


// Use native Three where installed (the other surface-strand integration tests
// use the same dependency). This exercises the real taper, indexed merge,
// bounds and central clutch clearance, without a browser or WebGL context.
{
  let nativeThree;
  try { nativeThree = require('three'); }
  catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
  if (nativeThree) {
    for (const key of ['nest', 'nestBranch']) {
      const data = JSON.parse(fs.readFileSync('docs/config/furniture-authored/' + key + '.json', 'utf8'));
      const part = data.parts.find(item => item.kind === 'cup');
      const snapshot = JSON.stringify(part);
      const a = feature.buildWovenNest(nativeThree, part, key);
      const b = feature.buildWovenNest(nativeThree, part, key);
      assert.equal(a.userData.wovenNestBranchCount, 32);
      assert.equal(a.geometry.index.count / 3, a.userData.wovenNestTriangles);
      assert.ok(a.userData.wovenNestTriangles <= 4000);
      const p = a.geometry.attributes.position;
      assert.ok(p.array.every(Number.isFinite));
      assert.equal(a.geometry.attributes.uv.count, p.count);
      assert.ok(a.geometry.index.array.every(i => i < p.count));
      assert.deepEqual(p.array, b.geometry.attributes.position.array, 'same seed and dimensions yield identical geometry');
      assert.notEqual(a.geometry, b.geometry, 'separate nests must own disposable geometry');
      for (let i = 0; i < p.count; i++) {
        const r = Math.hypot(p.getX(i) / part.transform.sx, p.getZ(i) / part.transform.sz);
        if (r < .23) assert.ok(p.getY(i) < 0, 'central clutch must not be covered by branches');
      }
      assert.ok(a.geometry.boundingBox.max.y <= part.transform.sy * .65);
      assert.ok(a.geometry.boundingBox.max.x <= part.transform.sx * .56);
      assert.ok(a.geometry.boundingBox.max.z <= part.transform.sz * .56);
      assert.equal(JSON.stringify(part), snapshot);
      a.geometry.dispose(); a.material.dispose(); b.geometry.dispose(); b.material.dispose();
    }
    assert.equal(feature.buildWovenNest(nativeThree, {transform:{sx:0,sy:1,sz:1}}), null);
    console.log('Woven root nests: deterministic indexed geometry, bounded triangles, separate ownership and open clutch passed.');
  }
}
