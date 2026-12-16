'use strict';
// Shoulder view offsets (docs/js/shoulder-view-offsets.js): the 12-key view blend,
// right-hand mirroring, config cleaning, and the world-space move of a solved
// shoulder target for a camera, on the real bundled three.js.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const ctx={console,performance:{now:()=>0}};ctx.window=ctx;vm.createContext(ctx);
vm.runInContext(fs.readFileSync('docs/vendor/three/three.global.min.js','utf8'),ctx);
const THREE=ctx.THREE;
let cameraPos=null;
ctx.SharedAttackPose={getCameraPosition:()=>cameraPos};
vm.runInContext(fs.readFileSync('docs/js/shoulder-view-offsets.js','utf8'),ctx);
const M=ctx.HobunjiShoulderViewOffsets;
const plain=v=>JSON.parse(JSON.stringify(v)); // Values built in the vm realm have that realm's prototypes.
const near=(a,b,eps=1e-6,msg)=>assert.ok(Math.abs(a-b)<=eps,`${msg||''} ${a} vs ${b}`);
const sumW=w=>w.reduce((s,[,x])=>s+x,0);
const weightOf=(w,k)=>w.filter(([key])=>key===k).reduce((s,[,x])=>s+x,0);

// --- weights: exact keys, deadzones, midpoints, wrap ---
for(let yaw=-400;yaw<=400;yaw+=7)for(let pitch=-80;pitch<=80;pitch+=9)near(sumW(M.weights(yaw,pitch,8,5)),1,1e-9,'weights sum');
near(weightOf(M.weights(0,0,8,5),4),1,1e-9,'front level is key 4');
near(weightOf(M.weights(90,60,8,5),9),1,1e-9,'+90 above is key 9');
near(weightOf(M.weights(270,-60,8,5),3),1,1e-9,'-90 below is key 3');
near(weightOf(M.weights(6,3,8,5),4),1,1e-9,'inside both deadzones holds the key');
near(weightOf(M.weights(45,0,8,5),4),.5,1e-9,'yaw midpoint');
near(weightOf(M.weights(-45,0,8,5),7),.5,1e-9,'negative yaw wraps to -90 column');
near(weightOf(M.weights(0,30,8,5),8),.5,1e-9,'pitch midpoint');
near(weightOf(M.weights(0,90,8,5),8),1,1e-9,'pitch clamps at +60');

// --- mirror: right reads the left key with the side columns swapped ---
assert.deepEqual(plain([...Array(12).keys()].map(M.mirrorKey)),[0,3,2,1,4,7,6,5,8,11,10,9]);
const mirrored={mirror:true,left:{5:[.1,.2,.3],4:[.4,0,0]}};
assert.deepEqual(plain(M.keyVector(mirrored,'right',7)),[.1,.2,.3]);
assert.deepEqual(plain(M.keyVector(mirrored,'right',4)),[.4,0,0]);
assert.equal(M.keyVector(mirrored,'right',5),null);
const split={mirror:false,left:{5:[.1,0,0]},right:{5:[0,.2,0]}};
assert.deepEqual(plain(M.keyVector(split,'right',5)),[0,.2,0]);

// --- normalizeConfig: clamps, drops junk, lower-cases ids ---
const cfg=M.normalizeConfig({yawDeadzoneDeg:99,pitchDeadzoneDeg:-3,profiles:{
  'Kenkari::Male':{left:{0:[1,-1,'x'],3:[0,0,0],12:[.1,.1,.1],bad:[.1]}},
  empty:{left:{}},
  split:{mirror:false,left:{},right:{2:[.1,.2,.3]}},
  junk:7}});
assert.equal(cfg.schema,'hobunji_shoulder_view_offsets.v2');
assert.deepEqual(plain(M.normalizeConfig({schema:'hobunji_shoulder_view_offsets.v1',profiles:{a:{left:{0:[.1,0,0]}}}}).profiles),{},'v1 profiles (camera-relative third axis) are dropped');
assert.equal(cfg.yawDeadzoneDeg,40);assert.equal(cfg.pitchDeadzoneDeg,0);
assert.deepEqual(plain(Object.keys(cfg.profiles).sort()),['kenkari::male','split']);
assert.deepEqual(plain(cfg.profiles['kenkari::male']),{mirror:true,left:{0:[.5,-.5,0]}});
assert.deepEqual(plain(cfg.profiles.split),{mirror:false,left:{},right:{2:[.1,.2,.3]}});
assert.deepEqual(plain(M.normalizeConfig(null).profiles),{});

// --- profile lookup order: species::gender, species, '*' ---
const lookup=M.normalizeConfig({profiles:{'rakakoan::female':{left:{4:[.1,0,0]}},rakakoan:{left:{4:[.2,0,0]}},'*':{left:{4:[.3,0,0]}}}});
assert.equal(M.profileFor('rakakoan','female',lookup).left[4][0],.1);
assert.equal(M.profileFor('rakakoan','male',lookup).left[4][0],.2);
assert.equal(M.profileFor('kenkari','male',lookup).left[4][0],.3);

// --- applyToShoulder on a real scene graph ---
const scene=new THREE.Scene(),avatar=new THREE.Group();scene.add(avatar);
avatar.position.set(3,0,-2);avatar.rotation.y=.7;avatar.scale.setScalar(2);
avatar.userData={speciesId:'kenkari',gender:'male',portraitModelHeight:.8,neckRig:{}};
const plane=new THREE.Mesh(new THREE.PlaneGeometry(.8,.8));plane.position.y=.4;avatar.add(plane);
avatar.userData.neckRig.skinnedPlane=plane;
const parent=new THREE.Group();parent.position.set(0,.1,.02);avatar.add(parent);
scene.updateMatrixWorld(true);
const height=.8*2; // portraitModelHeight x world scale.
const planeAxis=i=>new THREE.Vector3().setFromMatrixColumn(plane.matrixWorld,i).normalize();
const viewFrom=(yawDeg,pitchDeg,dist=5)=>{ // Camera at a view of the portrait (plane local yaw/pitch).
  const y=yawDeg*Math.PI/180,p=pitchDeg*Math.PI/180;
  cameraPos=plane.localToWorld(new THREE.Vector3(Math.sin(y)*Math.cos(p),Math.sin(p),Math.cos(y)*Math.cos(p)).multiplyScalar(dist/2));
};
const leftLocal=new THREE.Vector3(.12,.3,0),rightLocal=new THREE.Vector3(-.12,.3,0); // Parent space; +X is the left shoulder side.
const moved=(side,start)=>{
  const s=start.clone();const before=parent.localToWorld(start.clone());
  const applied=M.applyToShoulder(THREE,avatar,parent,side,s);
  return {applied,delta:parent.localToWorld(s.clone()).sub(before)};
};
M.setDraft({profiles:{'kenkari::male':{left:{4:[.1,.05,.02],6:[0,0,.1],5:[.2,0,0]}}}});

viewFrom(0,0);
const view=M.viewOf(THREE,avatar,cameraPos,{});
near(view.yaw,0,1e-6,'front yaw');near(view.pitch,0,1e-6,'front pitch');near(view.facing,1,1e-9,'facing');
let r=moved('left',leftLocal);
assert.equal(r.applied,true);
near(r.delta.dot(planeAxis(0)),.1*height,1e-6,'left out goes +X');
near(r.delta.dot(planeAxis(1)),.05*height,1e-6,'up');
near(r.delta.dot(planeAxis(2)),.02*height,1e-6,'forward is the portrait front');
r=moved('right',rightLocal); // Mirrored front key: same numbers, out goes the other way.
near(r.delta.dot(planeAxis(0)),-.1*height,1e-6,'right out goes -X');
near(r.delta.dot(planeAxis(1)),.05*height,1e-6,'right up');

viewFrom(180,0); // Back view: forward is still the portrait's +Z (character space, not the camera's).
r=moved('left',leftLocal);
near(r.delta.dot(planeAxis(2)),.1*height,1e-6,'forward from behind');
near(r.delta.dot(planeAxis(0)),0,1e-6,'back key has no out');

viewFrom(90,0); // Edge-on: the +90 key applies whole.
r=moved('left',leftLocal);
near(r.delta.dot(planeAxis(0)),.2*height,1e-6,'+90 key out');
near(r.delta.dot(planeAxis(2)),0,1e-6,'+90 key has no forward');
r=moved('right',rightLocal); // Right mirrors the -90 key, which is empty.
assert.equal(r.applied,false);
viewFrom(270,0);
r=moved('right',rightLocal); // ...and reads the left +90 key from the -90 side.
near(r.delta.dot(planeAxis(0)),-.2*height,1e-6,'mirrored side key');

viewFrom(45,0); // Halfway between front and +90.
r=moved('left',leftLocal);
near(r.delta.dot(planeAxis(0)),(.1*.5+.2*.5)*height,1e-6,'blended out');

// --- worldDeltaToOffset inverts the frame ---
viewFrom(20,10);
const world=parent.localToWorld(leftLocal.clone());
const d=M.worldDeltaToOffset(THREE,avatar,'left',world,planeAxis(0).multiplyScalar(.05*height).add(planeAxis(1).multiplyScalar(-.03*height)));
near(d[0],.05,1e-6,'drag out');near(d[1],-.03,1e-6,'drag up');near(d[2],0,1e-6,'drag forward');
const back=M.worldDeltaToOffset(THREE,avatar,'left',world,planeAxis(2).multiplyScalar(.04*height));
near(back[2],.04,1e-6,'drag forward along the portrait normal');

// --- switches ---
M.setEnabled(false);assert.equal(moved('left',leftLocal).applied,false);M.setEnabled(true);
cameraPos=null;assert.equal(moved('left',leftLocal).applied,false,'no camera, no offset');
viewFrom(0,0);
avatar.userData.speciesId='rakakoan';assert.equal(moved('left',leftLocal).applied,false,'no profile, no offset');
M.setDraft(null);assert.deepEqual(plain(M.getConfig().profiles),{});

// --- the shipped config is valid and loads unchanged ---
const shipped=JSON.parse(fs.readFileSync('docs/config/shoulder-view-offsets.json','utf8'));
assert.equal(shipped.schema,M.SCHEMA);
assert.deepEqual(plain(M.normalizeConfig(shipped).profiles),plain(M.normalizeConfig(M.normalizeConfig(shipped)).profiles));
// Every page that loads the shoulder aim loads the offsets module first.
for(const file of ['docs/js/held-action-animations.js','docs/tools/camera-geometry-lab/index.html','docs/tools/furniture-avatar-author/index.html']){
  const text=fs.readFileSync(file,'utf8'),a=text.indexOf('shoulder-view-offsets.js'),b=text.indexOf('procedural-hand-shoulder-aim.js');
  assert.ok(a>=0&&b>a,`${file} loads shoulder-view-offsets.js before the shoulder aim`);
}
assert.match(fs.readFileSync('docs/js/local-db-overrides.js','utf8'),/id: 'shoulderViewOffsets'.*config\/shoulder-view-offsets\.json/);
console.log('shoulder view offsets ok');
