'use strict';
// Portrait shrinkwrap spheres (docs/js/portrait-shrinkwrap.js) applied through the
// torso wrap's one surface formula (docs/js/portrait-torso-wrap.js): view-keyed
// blending, mirroring, the CPU depth the landmark samplers use, the shader uniforms,
// config hygiene, page wiring and the lab's pauldron-only stencil presets.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const ctx={console,performance:{now:()=>0}};ctx.window=ctx;vm.createContext(ctx);
vm.runInContext(fs.readFileSync('docs/vendor/three/three.global.min.js','utf8'),ctx);
const THREE=ctx.THREE;
let cameraPos=null;
ctx.SharedAttackPose={getCameraPosition:()=>cameraPos};
for(const f of ['portrait-torso-wrap','portrait-shrinkwrap','shoulder-view-offsets'])vm.runInContext(fs.readFileSync(`docs/js/${f}.js`,'utf8'),ctx);
const W=ctx.HobunjiPortraitTorsoWrap,S=ctx.HobunjiPortraitShrinkwrap,O=ctx.HobunjiShoulderViewOffsets;
const near=(a,b,eps,msg)=>assert.ok(Math.abs(a-b)<=eps,`${msg||''} ${a} vs ${b}`);
const plain=v=>JSON.parse(JSON.stringify(v));

// --- the view blend is the shoulder offsets' blend ---
for(const [y,p] of [[0,0],[37,12],[95,-40],[181,59],[300,-7],[359,33]])
  assert.deepEqual(plain(S.weights(y,p,8,5)),plain(O.weights(y,p,8,5)),`weights at ${y}/${p}`);
for(let k=0;k<12;k++)assert.equal(S.mirrorKey(k),O.mirrorKey(k));

// --- config hygiene ---
const cfg=S.normalizeConfig({profiles:{'Kenkari::male':{falloff:9,base:{c:[.2,0,-.1],r:.1},left:{4:{c:[.3,0,0],r:.12,w:.5},5:{c:[0,0],r:1},99:{c:[1,1,1],r:.1}}},'empty':{left:{}}}});
assert.deepEqual(Object.keys(cfg.profiles),['kenkari::male'],'profiles are lowercased, empty ones dropped');
const prof=cfg.profiles['kenkari::male'];
assert.equal(prof.falloff,.4,'falloff clamped');assert.deepEqual(Object.keys(prof.left),['4'],'bad keys dropped');
assert.equal(prof.base.w,1,'strength defaults to 1');
assert.equal(S.keySphere(prof,'left',7),prof.base,'unkeyed views use the base');
assert.equal(S.keySphere(prof,'right',4),prof.left[4],'mirrored right reads the left key with side columns swapped (front stays front)');
assert.equal(S.keySphere({mirror:true,left:{5:{c:[0,0,0],r:.1,w:1}}},'right',7).r,.1,'right +90 reads left -90');

// --- blending: missing keys fade strength, never pull the centre ---
const lone={mirror:true,falloff:.05,left:{4:{c:[.3,.1,-.2],r:.12,w:1}}};
const half=S.blendedSphere(lone,'left',45,0,{...S.normalizeConfig(null),yawDeadzoneDeg:0,pitchDeadzoneDeg:0});
near(half.w,.5,1e-9,'half way to an unkeyed view: half strength');near(half.c[0],.3,1e-12,'centre unchanged');near(half.r,.12,1e-12);
assert.equal(S.blendedSphere(lone,'left',180,0),null,'no key near the back view: off');

// --- a portrait: root with species, skinned-like plane ---
const height=.8,width=.6,neckY=.1,shoulderY=.05;
const root=new THREE.Group();root.userData={speciesId:'kenkari',gender:'male'};
const mat=new THREE.MeshBasicMaterial();const mesh=new THREE.Mesh(new THREE.PlaneGeometry(width,height),mat);
root.add(mesh);root.position.set(1,0,2);root.rotation.y=.4;root.updateMatrixWorld(true);
W.attach(THREE,mesh,{width,height,neckY,shoulderY});
W.setParams({enabled:false}); // Isolate the spheres from the curve.
const look=deg=>{const a=deg*Math.PI/180;cameraPos=mesh.localToWorld(new THREE.Vector3(Math.sin(a)*5,0,Math.cos(a)*5));};
look(0);
near(W.offsetZ(mesh,.2,0),0,0,'nothing authored: flat');
assert.equal(W.stateKey(mesh),0,'flat surface key');
const sphere={c:[.25,-.05,-.1],r:.15,w:1};
S.setDraft({profiles:{'kenkari::male':{mirror:true,falloff:.05,left:{4:sphere}}}});
const cx=sphere.c[0]*height,cy=shoulderY+sphere.c[1]*height,cz=sphere.c[2]*height,r=sphere.r*height,fall=.05*height;
near(W.offsetZ(mesh,cx,cy),cz+r,1e-9,'left sphere (+X): the centre sits on the camera-facing cap');
near(W.offsetZ(mesh,-cx,cy),cz+r,1e-9,'mirrored right sphere (-X)');
const d=r*.6;near(W.offsetZ(mesh,cx+d,cy),cz+Math.sqrt(r*r-d*d),1e-9,'inside the footprint: on the sphere');
const t=.5,smooth=t*t*(3-2*t);near(W.offsetZ(mesh,cx,cy+r+fall*t),cz*(1-smooth),1e-9,'falloff: partway to the sphere depth');
near(W.offsetZ(mesh,cx,cy+r+fall*1.01),0,1e-12,'beyond the falloff: untouched');
assert.notEqual(W.stateKey(mesh),0,'spheres make the surface key non-zero (anchor trackers recompute)');
look(180);near(W.offsetZ(mesh,cx,cy),0,1e-12,'back view has no key: no sphere');
S.setDraft({profiles:{'kenkari::male':{mirror:true,falloff:.05,base:sphere,left:{}}}});
near(W.offsetZ(mesh,-cx,cy),cz-r,1e-9,'seen from behind, the back cap faces the camera');
S.setEnabled(false);near(W.offsetZ(mesh,-cx,cy),0,0,'bypass');S.setEnabled(true);

// --- spheres stack on the curve ---
W.setParams({enabled:true});look(0);
const curveOnly=(()=>{S.setEnabled(false);const z=W.offsetZ(mesh,width*.45,-.3);S.setEnabled(true);return z;})();
near(W.offsetZ(mesh,width*.45,-.3),curveOnly,1e-12,'far from the spheres the curve is unchanged');

// --- shader: sphere uniforms on the portrait material and through shaderValues ---
const shader={uniforms:{},vertexShader:'#include <common>\nvoid main(){\n#include <begin_vertex>\n#include <skinning_vertex>\n#include <project_vertex>\n}',fragmentShader:''};
mat.onBeforeCompile(shader);
assert.match(shader.vertexShader,/float hobunjiShrinkwrap\( float z, vec2 p, vec4 s, float w \)/);
assert.match(W.GLSL,/z = hobunjiShrinkwrap\( z, p, hobunjiTorsoWrapS0, hobunjiTorsoWrapSW\.x \)/);
const S0=shader.uniforms.hobunjiTorsoWrapS0.value,S1=shader.uniforms.hobunjiTorsoWrapS1.value,SW=shader.uniforms.hobunjiTorsoWrapSW.value;
near(S0.x,cx,1e-9);near(S0.y,cy,1e-9);near(S0.z,cz,1e-9);near(S0.w,r,1e-9);near(S1.x,-cx,1e-9,'right sphere mirrored');
near(SW.x,1,1e-9);near(SW.y,1,1e-9);near(SW.z,fall,1e-9);near(SW.w,1,1e-9,'camera side');
const v=[0,1,2,3,4].map(()=>new THREE.Vector4());
W.setParams({enabled:false});
assert.equal(W.shaderValues(mesh,...v),true,'spheres alone count as a wrapped surface (overwear mask)');
near(v[2].x,cx,1e-9);
assert.equal(W.shaderValues(mesh,v[0],v[1]),false,'callers without sphere uniforms only see the curve');
W.setParams({enabled:true});S.setDraft(null);

// --- wiring ---
const pages=['docs/index.html',...fs.readdirSync('docs/tools').map(f=>`docs/tools/${f}/index.html`)].filter(f=>fs.existsSync(f));
let n=0;
for(const file of pages){
  const text=fs.readFileSync(file,'utf8'),wrap=text.search(/<script[^>]*portrait-torso-wrap\.js/);
  if(wrap<0)continue;
  assert.ok(text.search(/<script[^>]*portrait-shrinkwrap\.js/)>wrap,`${file} loads portrait-shrinkwrap.js with the torso wrap`);n++;
}
assert.ok(n>=10);
assert.equal(JSON.parse(fs.readFileSync('docs/config/portrait-shrinkwrap.json','utf8')).schema,S.SCHEMA);
assert.match(fs.readFileSync('docs/js/local-db-overrides.js','utf8'),/id: 'portraitShrinkwrap'.*repoPath: 'config\/portrait-shrinkwrap\.json'/);
assert.match(fs.readFileSync('docs/js/overwear-hand-occlusion.js','utf8'),/shaderValues\?\.\(plane,curve\.A\.value,curve\.B\.value,curve\.S0\.value,curve\.S1\.value,curve\.SW\.value\)/,'the wing mask tests against the spheres too');
assert.match(fs.readFileSync('docs/js/png-plane-avatar.js','utf8'),/torsoWrap\.stateKey\(mesh\)/,'the anchor tracker recomputes when spheres move');

// --- lab: pauldron-only stencil presets ---
const lab=fs.readFileSync('docs/tools/camera-geometry-lab/camera-geometry-lab.js','utf8');
for(const key of ['pauldron','pauldronraw'])assert.match(lab,new RegExp(key+":\\{label:'[^']*',[^}]*layers:'pauldron'[,}]"),key+' preset');
assert.match(lab,/both:\{label:'[^']*',[^}]*layers:'both'[,}]/);
assert.match(lab,/setMaskLayers\?\.\(\{overwear:layers!=='pauldron',pauldron:layers!=='overwear'\}\)/);
assert.match(fs.readFileSync('docs/js/portrait-utils.js','utf8'),/if \(renderOptions\?\.overwearSkipBase !== true\) drawBreathingLayers\(overwearLayers\)/);
// --- shoulder-wrap wing mask: rugged wrap on both wings, overwear only, per-overwear fit + portrait-space grip gate ---
const occ=fs.readFileSync('docs/js/overwear-hand-occlusion.js','utf8');
const octx={console};octx.window=octx;vm.createContext(octx);vm.runInContext(occ,octx);
const G=octx.HobunjiOverwearHandOcclusion;
assert.deepEqual(plain(G.getGripGate()),{enabled:true},'the grip-direction gate is on (it only acts where sectors are authored)');
assert.deepEqual(plain(G.getMaskLayers()),{overwear:false,pauldron:true},'the game masks with the pauldron-slot mask only');
assert.equal(G.isDepthAware(),false,'screen-space cut, no depth test');
assert.deepEqual(plain(G.getPauldronMask()),{mode:'wrap',fallback:'rounded_pauldron'},'the rugged shoulder wrap is the universal mask');
assert.equal(G.setPauldronMask({mode:'bogus'}).mode,'wrap');assert.equal(G.setPauldronMask({mode:'mirror'}).mode,'mirror');G.setPauldronMask({mode:'wrap'});
assert.match(occ,/if\(pauldronMask\.mode==='wrap'\)return hasOverwear\(profile\)\?wrapGroup\(\):null/,'the wrap mask only applies under overwear');
assert.match(occ,/ruggedshoulders/i,'the wrap mask is the rugged poncho shoulder sprite');
// Sectors: degrees in the portrait side view, 0 down, 90 forward, 180 up, 270 back.
assert.deepEqual(plain(G.cleanSectors([[60,120],[350,20],[5,5],['x',1]])),[[60,120],[350,380]],'zero spans dropped, wrapped spans kept');
assert.equal(G.cleanSectors(null),null);assert.deepEqual(plain(G.cleanSectors([])),[],'empty = gated everywhere (never masked)');
assert.ok(G.angleInSectors(90,[[60,120]])&&!G.angleInSectors(10,[[60,120]]));
assert.ok(G.angleInSectors(5,[[350,380]])&&G.angleInSectors(355,[[350,380]])&&!G.angleInSectors(340,[[350,380]]),'wrap through 0');
assert.equal(G.cleanFit({}),null,'identity fit is not stored');
assert.deepEqual(plain(G.cleanFit({skewX:200,scaleX:0,sectors:[]})),{x:0,y:0,scaleX:.1,scaleY:1,skewX:70,skewY:0,rot:0,sectors:[]},'clamped; empty sectors kept');
assert.deepEqual(plain(G.normalizeFitConfig({fits:{Rugged_Poncho:{rot:5},bad:{}}}).fits),{rugged_poncho:{x:0,y:0,scaleX:1,scaleY:1,skewX:0,skewY:0,rot:5}});
assert.equal(G.FIT_PATH,'config/overwear-shoulder-wrap-fit.json');
assert.equal(JSON.parse(fs.readFileSync('docs/config/overwear-shoulder-wrap-fit.json','utf8')).schema,G.normalizeFitConfig(null).schema);
assert.match(fs.readFileSync('docs/js/local-db-overrides.js','utf8'),/id: 'overwearShoulderWrapFit'.*repoPath: 'config\/overwear-shoulder-wrap-fit\.json'/);
assert.equal(typeof G.previewShoulderWrapMask,'function','the fitter previews the exact game mask');
assert.match(occ,/Object\.keys\(faces\)\.filter\(layer=>gateOpen\(layer,mesh\)\)/,'legacy stencil layers retain their independent gate');
assert.match(occ,/return angle==null\|\|angleInSectors\(angle,sectors\)/,'unknown grip keeps the mask');
assert.match(occ,/portraitGripAngle\(grip\.x-shoulder\.x,grip\.y-shoulder\.y/,'grip direction in front-artwork space');
assert.match(fs.readFileSync('docs/js/procedural-hand-attachments.js','utf8'),/overwearOcclusion\?\.attach\(mesh, overwearGateHand\(side\)\)/,'hands tell the mask their side, grip and shoulder');
assert.match(lab,/game:\{label:'[^']*',[^}]*layers:'pauldron',pauldronMode:'wrap'\}/);
assert.match(lab,/nogate:\{label:'[^']*',[^}]*pauldronMode:'wrap',gate:false\}/);
assert.match(lab,/persist:\{label:'[^']*',[^}]*pauldronMode:'persist'\}/);assert.match(lab,/mirror:\{label:'[^']*',[^}]*pauldronMode:'mirror'\}/);
assert.match(occ,/t\.repeat\.set\(-source\.repeat\.x,source\.repeat\.y\);t\.offset\.set\(2\*axis\*source\.repeat\.x\+source\.offset\.x/,'mirror flips about the shoulder midpoint');
// --- clothing fitter: the wrap-mask panel ---
const fitDir='docs/tools/clothing-species-fit/';
assert.match(fs.readFileSync(fitDir+'loader.js','utf8'),/shoulder-wrap-mask-fit\.js/,'the fitter loads the wrap-mask panel');
assert.match(fs.readFileSync(fitDir+'app.part5.txt','utf8'),/'js\/overwear-hand-occlusion\.js'/,'the fitter runtime loads the mask module');
assert.match(fs.readFileSync(fitDir+'app.part12.txt','utf8'),/wrapMaskContext/);
const panel=fs.readFileSync(fitDir+'shoulder-wrap-mask-fit.js','utf8');
assert.match(panel,/setWrapFitConfig/);assert.match(panel,/hobunji_local_db_override_v1_/);assert.match(panel,/outlineCanvas\.id='swmOutline'/);
assert.match(occ,/if\(!sectors\.length\)return false;/,'all-off overrides even an unresolved grip direction');
assert.ok(panel.indexOf('config=normalize(draft||await loadRepo()||null)')>panel.indexOf('let overlay=null'),'saved drafts initialize after the preview state');
assert.match(panel,/initialized=true;push\(\);refresh\(\);schedulePreview\(\);/,'initial load publishes the authored gate immediately');
assert.match(panel,/touch-action:none/,'touch drags erase the outline without scrolling the page');

// Reproduce the fitter's formerly missing authored anatomy stage in an isolated browser-like context.
const fitterRuntime=fs.readFileSync(fitDir+'app.part5.txt','utf8')+fs.readFileSync(fitDir+'app.part6.txt','utf8');
const rigFiles=[...fitterRuntime.matchAll(/'((?:config|js)\/[^']+\.js)'/g)].map(m=>m[1]);
const rigOrder=['config/attachment-rig-profiles.js','config/character-rig-scale-defaults.js','js/attachment-rig-latest-authored-snapshot-core.js','js/character-spine.js','js/png-plane-avatar.js','js/procedural-hand-attachments.js','js/procedural-hand-scale-free-world.js','js/procedural-hand-shoulder-aim.js','js/procedural-hand-frame-driver.js'];
for(let i=1;i<rigOrder.length;i++)assert.ok(rigFiles.indexOf(rigOrder[i-1])>=0&&rigFiles.indexOf(rigOrder[i])>rigFiles.indexOf(rigOrder[i]),'fitter runtime order: '+rigOrder[i]);
const anatomyCtx={console,document:{readyState:'complete',getElementById:()=>null,addEventListener(){}},location:{pathname:'/tools/clothing-species-fit/index.html'},localStorage:{getItem:()=>null,setItem(){}},setInterval:()=>1,clearInterval(){},setTimeout:()=>1};
anatomyCtx.window=anatomyCtx;vm.createContext(anatomyCtx);
for(const path of rigOrder.slice(0,3))vm.runInContext(fs.readFileSync('docs/'+path,'utf8'),anatomyCtx);
for(const species of ['kenkari','rakakoan'])for(const gender of ['male','female']){
  const profile=anatomyCtx.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters[species+'::'+gender];
  const posterior=anatomyCtx.HOBUNJI_ATTACHMENT_RIG_MATH.characterPosteriorY(profile.posteriorRule,.675,.2);
  assert.ok(posterior>0&&posterior<profile.anchors.leftHandShoulder.position.y,species+'/'+gender+' uses the authored above-floor posterior below the shoulder');
}

// Legacy angular data still parses, but edited outlines use the full artwork for both hands.
for(const [dx,dy,side,flip,want] of [[0,-1,'right',true,0],[-1,0,'right',true,90],[0,1,'right',true,180],[1,0,'right',true,270],[1,0,'left',true,90],[1,0,'right',false,90],[0,0,'right',true,null]])assert.equal(G.portraitGripAngle(dx,dy,side,flip),want);
assert.match(panel,/shell\.appendChild\(outlineCanvas\)/,'outline is over the workspace');
assert.match(panel,/T\.wrapGateProjection/,'gate uses projected shoulder');
assert.match(panel,/setPoseProvider\(motionOwner,driveDance\)/,'preview motion owns the real hand rig');
assert.match(fs.readFileSync(fitDir+'app.part8.txt','utf8'),/stencil:true/,'preview supports wing stencil');
// Generated perimeter, lossless storage, independently tested arm segments and erased gaps.
{
const n=G.OUTLINE_SIZE,alpha=new Uint8Array(n*n);
for(let y=60;y<140;y++)for(let x=60;x<140;x++)alpha[y*n+x]=255;
const contour=G.outlineFromAlpha(alpha),runs=G.encodeOutline(contour);
assert.deepEqual(plain(G.encodeOutline(G.decodeOutline(runs))),plain(runs));
assert.equal(contour[100*n+100],0,'interior is not an occlusion boundary');
assert.equal(contour[100*n+139],1,'outer edge is retained');
for(const [x,y,u,v,want] of [[.5,.5,.9,.5,true],[.5,.5,.55,.5,false],[.1,.1,.2,.2,false],[-1,.5,2,.5,true],[.5,.5,.5,.5,false],[.1,.1,.9,.9,true],[.1,.5,.2,.5,false],[.5,.5,.1,.5,true]])
  assert.equal(G.outlineIntersects(contour,x,y,u,v),want);
const edited=contour.slice();
for(let y=95;y<=105;y++)edited[y*n+139]=0;
assert.equal(G.outlineIntersects(edited,.5,.5,.9,.5),false,'erased right boundary lets right arm through');
assert.equal(G.outlineIntersects(edited,.5,.5,.1,.5),true,'left boundary is independent');
assert.equal(G.outlineIntersects(G.decodeOutline([]),.5,.5,.9,.5),false,'erase all remains explicitly disabled');
assert.deepEqual(plain(G.cleanFit({outline:[]})).outline,[]);
assert.deepEqual(plain(G.cleanFit({outline:[0,1],outlineOpening:[2,3]})).outlineOpening,[2,3],'erased edge survives save/load');
assert.equal(G.cleanOutline([20,3,21,4]),null,'reject overlapping runs');
assert.equal(G.cleanOutline([n*n,1]),null,'reject out-of-range runs');
}
assert.match(occ,/if\(sample\?\.hit!=null\)return sample\.hit;/,'outline overrides the obsolete angular gate');
assert.match(panel,/delete f\.sectors/,'outline edit replaces legacy angle data');
// An erased opening follows the arm line, with a pinned seam and strictly ordered
// vertical columns. Both halves use the same canonical artwork coordinates.
{
  const original=new Uint8Array(G.OUTLINE_SIZE**2),retained=original.slice();
  for(let x=130;x<=165;x++)original[125*G.OUTLINE_SIZE+x]=1;
  const openings=G.erasedOutlineProfiles(original,retained);
  assert.equal(openings[0],null);
  const gap=openings[1],u=.75,x=u-.5,y=.5-G.openingY(gap,u);
  const move=(x,y,gx,gy,amount,flip=false)=>G.fabricDisplacement(x,y,0,flip?-.2:.2,.15,gx,gy,1,1,amount,{},gap,flip);
  assert.equal(move(0,.15,.4,.15,1).y,0,'center seam pinned');
  assert.equal(move(x,y,.4,.15,0).y,0,'inactive fabric is rest geometry');
  assert(Math.abs(y+move(x,y,.4,.15,1).y-.15)<1e-6,'horizontal arm aligns erased edge with shoulder');
  assert(Math.abs(y+move(-x,y,-.4,.15,1,true).y-.15)<1e-6,'flipped portrait aligns the same opening');
  assert(move(x,y,.4,.4,1).y>move(x,y,.4,.15,1).y,'raised arm lifts the opening');
  assert(move(x,y,.4,-.15,1).y<move(x,y,.4,.15,1).y,'lowered arm lowers the opening');
  for(let a=0;a<360;a+=5){
    const angle=a*Math.PI/180,gx=.2+.35*Math.cos(angle),gy=.15+.35*Math.sin(angle);
    for(let c=0;c<=24;c++){
      const x=c/48;let prev=-Infinity;
      for(let row=0;row<=40;row++){
        const y=-.5+row/40,d=move(x,y,gx,gy,1),mapped=y+d.y;
        assert.equal(d.x,0);assert(Number.isFinite(mapped)&&mapped>prev,'no inverted or collapsed triangles');
        prev=mapped;
      }
    }
  }
}
assert.match(occ,/const draws=splitFabric\?fabric\.stencilDraws/,'stationary actual fabric participates in stencil');
assert.match(occ,/amounts\[rec\.side\]>0/,'moving half never stamps');
assert.match(occ,/makeLayer\('left',0,1\).*makeLayer\('right',1,1\).*makeLayer\('foreground',null,2\)/,'independent garment halves and original foreground depth');
console.log('portrait shrinkwrap ok');
