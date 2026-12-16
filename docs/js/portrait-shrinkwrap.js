// Portrait shrinkwrap spheres (window.HobunjiPortraitShrinkwrap).
//
// Each side of a portrait can carry an invisible sphere, authored per view angle in
// the same 12-key blendspace as the shoulder view offsets (js/shoulder-view-offsets.js).
// Portrait vertices inside the sphere's footprint are shrinkwrapped onto its
// camera-facing cap; vertices just outside are pulled toward the sphere's depth with
// an influence that falls to zero over `falloff`. Typical use: a ball at each shoulder
// so the 3D arm comes out of a rounded joint, moved per view so it sits right from
// every side.
//
// DEPTH ONLY, like the torso curve it stacks on: a vertex only moves along the
// portrait normal, so straight on the art never shifts (visual-authoring.md, "Portrait
// torso wrap"). The deformation itself is applied by js/portrait-torso-wrap.js, which
// owns the one surface formula shared by the portrait shader, the CPU landmark samplers
// and the overwear wing mask; this module only supplies the blended spheres.
//
// Keys (fractions of portrait height, character space, same axes as the shoulder offsets):
//   c: [out, up, forward]  out from the portrait's centre line (each side its own way),
//                          up from the shoulder line, forward along the facing direction
//   r: radius              w: strength 0..1 (0 switches the sphere off at that view)
// A profile: {mirror, falloff, base?, left:{key:sphere}, right?:{...}}. Views without a
// key use `base`; with no base they fade the sphere out without moving it.
//
// Data: config/portrait-shrinkwrap.json, or the LocalDBOverrides copy 'portraitShrinkwrap'
// saved by tools/camera-geometry-lab. Profiles are keyed "species::gender", "species", "*".
//
// Presentation only, from the local camera: in co-op each client wraps for its own view.
(function(global){
  'use strict';
  if(global.HobunjiPortraitShrinkwrap)return;
  const CONFIG_ID='portraitShrinkwrap';
  const CONFIG_PATH='config/portrait-shrinkwrap.json';
  const SCHEMA='hobunji_portrait_shrinkwrap.v1';
  const KEY_COUNT=12;
  const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));
  const wrap=n=>((n%360)+360)%360;
  const smooth=t=>t*t*(3-2*t);
  function interval(t,d){d=clamp(d,0,.49);return smooth(clamp((t-d)/(1-2*d),0,1));}
  // Same view blend as HobunjiShoulderViewOffsets.weights (a test keeps them identical).
  function weights(yaw,pitch,yawDead,pitchDead,out=[]){
    const y=wrap(yaw)/90,a=Math.floor(y)%4,b=(a+1)%4;
    const p=(clamp(pitch,-60,60)+60)/60,c=Math.min(1,Math.floor(p)),d=c+1;
    const u=interval(y-Math.floor(y),yawDead/90),v=interval(p-c,pitchDead/60);
    out.length=4;
    out[0]=[c*4+a,(1-u)*(1-v)];out[1]=[c*4+b,u*(1-v)];out[2]=[d*4+a,(1-u)*v];out[3]=[d*4+b,u*v];
    return out;
  }
  const MIRROR_COLUMN=[0,3,2,1];
  function mirrorKey(k){return Math.floor(k/4)*4+MIRROR_COLUMN[k%4];}

  const emptyConfig=()=>({schema:SCHEMA,yawDeadzoneDeg:8,pitchDeadzoneDeg:5,profiles:{}});
  const round=n=>Math.round(n*10000)/10000;
  function cleanSphere(raw){
    if(!raw||typeof raw!=='object'||!Array.isArray(raw.c)||raw.c.length!==3)return null;
    const r=Number(raw.r);
    if(!(r>0))return null;
    const w=raw.w==null?1:Number(raw.w);
    return {c:raw.c.map(n=>round(clamp(Number(n)||0,-1,1))),r:round(clamp(r,.005,.6)),w:round(clamp(Number.isFinite(w)?w:1,0,1))};
  }
  function cleanSide(raw){
    const out={};
    if(raw&&typeof raw==='object')for(let k=0;k<KEY_COUNT;k++){const s=cleanSphere(raw[k]);if(s)out[k]=s;}
    return out;
  }
  function normalizeConfig(raw){
    const next=emptyConfig();
    if(!raw||typeof raw!=='object')return next;
    if(Number.isFinite(Number(raw.yawDeadzoneDeg)))next.yawDeadzoneDeg=clamp(Number(raw.yawDeadzoneDeg),0,40);
    if(Number.isFinite(Number(raw.pitchDeadzoneDeg)))next.pitchDeadzoneDeg=clamp(Number(raw.pitchDeadzoneDeg),0,26);
    for(const [id,profile] of Object.entries(raw.profiles||{})){
      if(!profile||typeof profile!=='object')continue;
      const mirror=profile.mirror!==false,base=cleanSphere(profile.base),left=cleanSide(profile.left),right=cleanSide(profile.right);
      if(!base&&!Object.keys(left).length&&(mirror||!Object.keys(right).length))continue; // Nothing authored.
      const falloff=Number(profile.falloff);
      const out={mirror,falloff:round(clamp(Number.isFinite(falloff)?falloff:.06,.002,.4)),left};
      if(base)out.base=base;
      if(!mirror)out.right=right;
      next.profiles[String(id).toLowerCase()]=out;
    }
    return next;
  }

  let config=emptyConfig(),draft=null,enabled=true,version=1;
  const listeners=new Set();
  const active=()=>draft||config;
  function notify(){version++;for(const fn of listeners)try{fn(active());}catch(_){}}
  function profileKey(speciesId,gender){
    const s=String(speciesId||'').trim().toLowerCase().replace(/_/g,'-'),g=String(gender||'male').trim().toLowerCase();
    return {exact:s+'::'+g,species:s};
  }
  function profileFor(speciesId,gender,data=active()){
    const k=profileKey(speciesId,gender);
    return data.profiles[k.exact]||data.profiles[k.species]||data.profiles['*']||null;
  }
  // The sphere authored at one key of one side (mirror-aware), else the profile base, else null.
  function keySphere(profile,side,key,useBase=true){
    if(!profile)return null;
    const own=side==='right'&&profile.mirror?profile.left[mirrorKey(key)]:profile[side==='right'?'right':'left']?.[key];
    return own||(useBase?profile.base||null:null);
  }
  // Blended sphere for one side at a view: {c:[3], r, w}. Keys without a sphere lower the
  // strength but do not pull the centre. Null when nothing applies.
  const wscratch=[];
  function blendedSphere(profile,side,yaw,pitch,data=active(),out={c:[0,0,0],r:0,w:0}){
    if(!profile)return null;
    let total=0;out.c[0]=out.c[1]=out.c[2]=0;out.r=0;out.w=0;
    for(const [key,weight] of weights(yaw,pitch,data.yawDeadzoneDeg,data.pitchDeadzoneDeg,wscratch)){
      if(!(weight>0))continue;
      const s=keySphere(profile,side,key);
      if(!s)continue;
      total+=weight;out.w+=weight*s.w;out.r+=weight*s.r;
      out.c[0]+=weight*s.c[0];out.c[1]+=weight*s.c[1];out.c[2]+=weight*s.c[2];
    }
    if(!(total>0)||!(out.w>0))return null;
    out.c[0]/=total;out.c[1]/=total;out.c[2]/=total;out.r/=total;
    return out;
  }
  function cameraPosition(){
    return global.SharedAttackPose?.getCameraPosition?.()||global.PerpRotation?.liveCameraPosition?.()||null;
  }
  // View of a portrait mesh from the camera (yaw/pitch degrees), like HobunjiShoulderViewOffsets.viewOf.
  function viewOfMesh(mesh,cam,out={}){
    const e=mesh?.matrixWorld?.elements;
    if(!e||!cam)return null;
    const dx=cam.x-e[12],dy=cam.y-e[13],dz=cam.z-e[14];
    const lx=(dx*e[0]+dy*e[1]+dz*e[2])/((e[0]*e[0]+e[1]*e[1]+e[2]*e[2])||1);
    const ly=(dx*e[4]+dy*e[5]+dz*e[6])/((e[4]*e[4]+e[5]*e[5]+e[6]*e[6])||1);
    const lz=(dx*e[8]+dy*e[9]+dz*e[10])/((e[8]*e[8]+e[9]*e[9]+e[10]*e[10])||1);
    const len=Math.hypot(lx,ly,lz);
    if(!(len>1e-9))return null;
    out.yaw=wrap(Math.atan2(lx,lz)*180/Math.PI);out.pitch=Math.asin(clamp(ly/len,-1,1))*180/Math.PI;
    return out;
  }
  // The character root above a portrait mesh (the object carrying speciesId).
  function rootOf(mesh){
    for(let o=mesh;o;o=o.parent)if(o.userData&&o.userData.speciesId!=null)return o;
    return null;
  }
  // Both spheres of one portrait in its bind-space units, for js/portrait-torso-wrap.js:
  // {s:[[x,y,z,r,w],[x,y,z,r,w]], falloff} (w 0 = off), or null. `shape` is the wrap's
  // per-portrait state {mesh,height,shoulderY,centerX}. Cached per camera/pose/config.
  const blendScratch={c:[0,0,0],r:0,w:0},viewScratch={};
  function spheresFor(shape){
    if(!enabled||!shape?.mesh)return null;
    const mesh=shape.mesh,cam=cameraPosition(),e=mesh.matrixWorld?.elements;
    if(!cam||!e)return null;
    const cache=shape.shrinkwrap||(shape.shrinkwrap={key:new Float64Array(11),value:{s:[[0,0,0,0,0],[0,0,0,0,0]],falloff:0},hit:false});
    const k=cache.key;
    if(k[0]===version&&k[1]===cam.x&&k[2]===cam.y&&k[3]===cam.z&&k[4]===e[8]&&k[5]===e[9]&&k[6]===e[10]&&k[7]===e[12]&&k[8]===e[13]&&k[9]===e[14]&&k[10]===e[0])
      return cache.hit?cache.value:null;
    k[0]=version;k[1]=cam.x;k[2]=cam.y;k[3]=cam.z;k[4]=e[8];k[5]=e[9];k[6]=e[10];k[7]=e[12];k[8]=e[13];k[9]=e[14];k[10]=e[0];
    cache.hit=false;
    const root=rootOf(mesh); // Re-read on a cache miss: a portrait can be re-parented (wardrobe rebuilds).
    const profile=root&&profileFor(root.userData.speciesId,root.userData.gender);
    if(!profile)return null;
    const view=viewOfMesh(mesh,cam,viewScratch);
    if(!view)return null;
    const H=shape.height,out=cache.value;
    ['left','right'].forEach((side,i)=>{
      const b=blendedSphere(profile,side,view.yaw,view.pitch,active(),blendScratch),t=out.s[i];
      if(!b){t[3]=t[4]=0;return;}
      t[0]=shape.centerX+(side==='left'?1:-1)*b.c[0]*H;t[1]=shape.shoulderY+b.c[1]*H;t[2]=b.c[2]*H;t[3]=b.r*H;t[4]=b.w;
      cache.hit=true;
    });
    out.falloff=Math.max(1e-4,profile.falloff*H);
    return cache.hit?out:null;
  }

  // ---- Loading (repo JSON, or the LocalDBOverrides copy) ----
  function repoConfigUrl(){
    if(typeof document==='undefined'||typeof URL==='undefined')return CONFIG_PATH;
    const scriptUrl=document.currentScript?.src||'';
    try{return new URL('../'+CONFIG_PATH,scriptUrl).href;}catch{return CONFIG_PATH;}
  }
  const configUrl=repoConfigUrl();
  let generation=0;
  async function load(){
    const id=++generation;
    try{
      const raw=global.LocalDBOverrides?.loadDatabase?await global.LocalDBOverrides.loadDatabase(CONFIG_ID)
        :typeof global.fetch==='function'?await global.fetch(configUrl).then(r=>{if(!r.ok)throw Error('HTTP '+r.status);return r.json();}):null;
      if(raw&&id===generation){config=normalizeConfig(raw);notify();}
    }catch(error){if(id===generation)console.warn?.('[portrait-shrinkwrap] Could not load authored spheres; none applied.',error);}
    return config;
  }
  const parsed=typeof document!=='undefined'&&document.readyState==='loading'
    ?new Promise(resolve=>document.addEventListener('DOMContentLoaded',resolve,{once:true})):Promise.resolve();
  let ready=parsed.then(load);
  global.addEventListener?.('storage',event=>{
    if(event.key&&event.key.endsWith('_'+CONFIG_ID)&&global.LocalDBOverrides?.getSourceMode?.()==='local')ready=load();
  });

  global.HobunjiPortraitShrinkwrap=Object.freeze({
    CONFIG_ID,CONFIG_PATH,SCHEMA,KEY_COUNT,
    get ready(){return ready;},
    get version(){return version;},
    reload(){ready=load();return ready;},
    weights,mirrorKey,normalizeConfig,profileKey,profileFor,keySphere,blendedSphere,viewOfMesh,spheresFor,
    getConfig:()=>JSON.parse(JSON.stringify(config)),
    // Live, unsaved authoring copy (camera geometry lab); null returns to the loaded config.
    setDraft(next){draft=next?normalizeConfig(next):null;notify();},
    getDraft:()=>draft&&JSON.parse(JSON.stringify(draft)),
    setEnabled(value){const next=value!==false;if(next!==enabled){enabled=next;notify();}},isEnabled:()=>enabled,
    onChange(fn){listeners.add(fn);return()=>listeners.delete(fn);},
    debug:()=>({enabled,version,profiles:Object.keys(active().profiles),draft:!!draft}),
  });
})(typeof window==='undefined'?globalThis:window);
