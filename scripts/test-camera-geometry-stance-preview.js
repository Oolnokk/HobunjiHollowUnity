'use strict';
// Real shipped THREE, pose sampler, scale, grips, shoulders and dual-wield
// owners. Only DOM controls, image decoding, and network are test fixtures.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const read=path=>fs.readFileSync(path,'utf8');
const config=JSON.parse(read('docs/config/combat/weapon-idle-stances.json'));
function control(){return {value:'',checked:false,disabled:false,append(){},listeners:{},addEventListener(k,f){this.listeners[k]=f;}};}
const document={createElement:()=>({}),getElementById:()=>null,querySelector:()=>null,addEventListener(){},readyState:'complete',currentScript:null};
const location={href:'https://example.test/docs/tools/camera-geometry-lab/index.html',pathname:'/docs/tools/camera-geometry-lab/index.html'};
let pending=[],deferImages=false,disposedLate=0,failImage=false; // Deterministic asset races, independent of browser/network latency.
const ctx={document,location,URL,console,performance:{now:()=>100},RuntimeFrameScheduler:{register(){}},requestAnimationFrame(){},
  localStorage:{getItem:()=>null,setItem(){}},addEventListener(){},fetch:async()=>({ok:true,json:async()=>config})};
ctx.window=ctx;ctx.self=ctx;vm.createContext(ctx);
for(const path of ['docs/vendor/three/three.global.min.js','docs/js/combat/shared-attack-pose.js','docs/js/hand-tool-grips.js',
  'docs/js/species-pose-scaling.js','docs/js/hand-shoulder-pose-runtime.js','docs/js/tool-world-upright.js',
  'docs/js/dual-wield-weapon-visuals.js','docs/tools/camera-geometry-lab/stance-preview.js'])vm.runInContext(read(path),ctx);
const T=ctx.THREE,{STANCES,TOOLS}=ctx.HobunjiGeometryStancePreview;
for(const [key,stance] of Object.entries(STANCES)){
  if(key==='free'){assert.equal(stance.tool,null);continue;}
  assert(config.stances[key],key+' reads authored stance');
  assert(TOOLS[stance.tool],key+' default tool');
}
for(const [label,sprite] of Object.values(TOOLS))assert(fs.existsSync('docs/assets/toolsprites/'+sprite),label+' sprite exists');
const app=read('docs/tools/camera-geometry-lab/app.js');
assert.match(app,/stancePreview\.update\(\);scheduler\?\.checkpoint/);
assert.match(app,/stanceFrame\.add\(rig\);group\.add\(stanceFrame\)/);
assert.match(app,/stancePreview\.unbind\(\)/);
T.TextureLoader.prototype.loadAsync=async function(){
  if(failImage)throw Error('fixture load failure');
  const t=new T.Texture();t.image={width:32,height:64};
  t.addEventListener('dispose',()=>disposedLate++);
  if(deferImages)return new Promise(resolve=>pending.push(()=>resolve(t)));
  return t;
};
const flush=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
(async()=>{
  const stanceSelect=control(),toolSelect=control(),status={textContent:''},hideWeapon=control();
  const preview=ctx.HobunjiGeometryStancePreview.create({THREE:T,docs:'https://example.test/docs/',stanceSelect,toolSelect,status,hideWeapon});
  assert(stanceSelect.disabled,'no half-loaded stance selection');
  await preview.init();assert(!stanceSelect.disabled);
  const scene=new T.Scene(),view=new T.Group(),frame=new T.Group(),body=new T.Group(),model=new T.Group(),neck=new T.Group();
  scene.add(view);view.add(frame);frame.add(body);body.add(model);model.add(neck);body.scale.set(.8,.9,.8);
  model.userData={handAttachX:-.2,handAttachY:.5,portraitModelHeight:.9,poseCentroidY:.45,armLength:.4,neckRig:{neckJoint:neck}};
  const d=model.userData; // Same owner that the live frame driver and shoulder solver read.
  preview.bind(model,body,frame,'kenkari','male');
  async function select(key){stanceSelect.value=key;stanceSelect.listeners.change();await flush();preview.update();}
  for(const key of Object.keys(STANCES)){
    await select(key);const h=d.proceduralHandToolHolder;
    if(key==='free'){assert(!h,'free hands claim no holder');continue;}
    assert(h?.visible,key+': '+status.textContent);assert(h.position.toArray().every(Number.isFinite));
    assert.equal(d.proceduralHandPreviewStance,config.stances[key]);
    assert.equal(d.proceduralHandToolKey,STANCES[key].tool);
    assert.equal(d.proceduralHandGripContext,'melee');
    // Signed zero represents the same rotation; keep exact checks for nonzero yaw.
    assert.equal(frame.rotation.y+0,config.stances[key].bodyYaw*Math.PI/180+0);
    assert.equal(neck.rotation.y+0,-frame.rotation.y+0);
    const before=h.position.clone(),q=h.quaternion.clone();
    preview.update();
    assert(h.position.distanceToSquared(before)<1e-12,'static stance does not drift');
    assert(Math.abs(h.quaternion.dot(q))>1-1e-9);
    if(!['heavyWeapon','lightWeapon'].includes(key)){
      assert.equal(d.proceduralHandAnimationGrip.offhandIdleBlend,0);
      assert.equal(d.proceduralHandAnimationGrip.dualWieldInfluence,0);
    }
  }
  const elbow=ctx.HobunjiHandShoulderPoseRuntime.currentElbow('right',model);
  assert.equal(elbow.y,config.stances.torchHold.elbows.right.y);
  assert.equal(ctx.HobunjiHandShoulderPoseRuntime.currentElbow('right',new T.Group()),null,'unrelated actor does not inherit torch elbow');
  const torch=d.proceduralHandToolHolder.quaternion.clone();view.rotation.x=.6;view.rotation.y=.4;
  await select('torchHold');
  assert(Math.abs(torch.dot(d.proceduralHandToolHolder.quaternion))>1-1e-9,'torch pose is independent of lab camera');
  hideWeapon.checked=true;hideWeapon.listeners.change();preview.update();
  assert.equal(d.proceduralHandToolHolder.children[0].visible,false);
  assert.equal(d.proceduralHandToolHolder.visible,true,'hidden weapon retains grip');
  await select('free');
  assert(!d.proceduralHandPreviewStance&&!d.proceduralHandToolHolder);assert.equal(frame.rotation.y,0);assert.equal(neck.rotation.y,0);
  assert.equal(ctx.HobunjiHandShoulderPoseRuntime.currentElbow('right',model),null,'no stale elbow after free');
  deferImages=true;const initialDisposed=disposedLate;
  await select('lightWeapon');await select('torchHold');assert.equal(pending.length,2);
  pending.shift()();await flush();assert.equal(disposedLate,initialDisposed+1,'discard late old stance texture');
  pending.shift()();await flush();preview.update();assert.equal(d.proceduralHandToolKey,'torch');
  deferImages=false;failImage=true;await select('lightWeapon');assert(!d.proceduralHandToolHolder);assert.match(status.textContent,/fixture load failure/);
  failImage=false;await select('lightWeapon');assert.equal(d.proceduralHandToolKey,'hatchet','recover after failed texture');
  preview.unbind();assert(!d.proceduralHandToolHolder&&!d.proceduralHandPreviewStance);assert.equal(frame.children.length,1,'no retired holder');
  console.log('Camera Geometry Lab: all authored stances, actual shared modules, nonuniform scaling, isolated elbows, orbit invariance, static stability, hidden grip, failure recovery and stale load disposal PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
