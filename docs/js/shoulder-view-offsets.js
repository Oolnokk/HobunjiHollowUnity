// Shoulder view offsets (window.HobunjiShoulderViewOffsets).
//
// An authored blendspace that moves each hand's SHOULDER TARGET depending on the
// angle the camera sees the character's portrait from. Every character with
// procedural hands (player, NPCs, enemies, companions) gets it through the one
// shoulder solve in js/procedural-hand-shoulder-aim.js (aimSide), so the elbow,
// the parrot wing aim, the paper arm guide and the camera-relative free-hand tilt
// (js/camera-relative-hand-geometry.js, which reads the solved shoulder) all
// follow the offset target.
//
// View grid: 12 keys, the same as the camera geometry lab's keyframes.
//   columns: yaw 0 (front), +90 (camera on the portrait's +X side), 180 (back), 270 (-X side)
//   rows:    elevation -60 (below), 0 (level), +60 (above)
//   key index = row * 4 + column. Between keys the offset blends smoothly, holding
//   each key for a small deadzone (yawDeadzoneDeg / pitchDeadzoneDeg).
//
// Offset axes are CHARACTER space (the portrait's own frame), so a key moves the
// shoulder the same way whichever side of the card you look from; the view only
// decides how much each key counts:
//   out:     along the portrait, away from the body's centre (each shoulder its own way)
//   up:      along the portrait, up
//   forward: along the portrait normal, the way the character faces (negative = toward its back)
//   All in fractions of the character's portrait height.
//
// Data: config/shoulder-view-offsets.json, or the browser-local copy saved by the
// camera geometry lab (LocalDBOverrides 'shoulderViewOffsets', used when the
// save-select screen's Database Source is Local). Profiles are keyed
// "species::gender", then "species", then "*". With "mirror": true the right hand
// reuses the left hand's keys with the side columns swapped.
//
// Presentation only: it reads the local camera, never gameplay state, so in co-op
// each client poses the shoulders for its own view.
(function(global){
  'use strict';
  if(global.HobunjiShoulderViewOffsets)return;
  const CONFIG_ID='shoulderViewOffsets';
  const CONFIG_PATH='config/shoulder-view-offsets.json';
  const SCHEMA='hobunji_shoulder_view_offsets.v2'; // v1 stored a camera-relative third axis; its profiles are dropped.
  const KEY_COUNT=12;
  const YAWS=[0,90,180,270],PITCHES=[-60,0,60];
  const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));
  const wrap=n=>((n%360)+360)%360;
  const smooth=t=>t*t*(3-2*t);
  function interval(t,d){d=clamp(d,0,.49);return smooth(clamp((t-d)/(1-2*d),0,1));}
  // The four keys around (yaw, pitch) and their weights; identical to the lab's keyframe blend.
  function weights(yaw,pitch,yawDead,pitchDead,out=[]){
    const y=wrap(yaw)/90,a=Math.floor(y)%4,b=(a+1)%4;
    const p=(clamp(pitch,-60,60)+60)/60,c=Math.min(1,Math.floor(p)),d=c+1;
    const u=interval(y-Math.floor(y),yawDead/90),v=interval(p-c,pitchDead/60);
    out.length=4;
    out[0]=[c*4+a,(1-u)*(1-v)];out[1]=[c*4+b,u*(1-v)];out[2]=[d*4+a,(1-u)*v];out[3]=[d*4+b,u*v];
    return out;
  }
  const MIRROR_COLUMN=[0,3,2,1]; // Right hand reads the left hand's key with the two side views swapped.
  function mirrorKey(k){return Math.floor(k/4)*4+MIRROR_COLUMN[k%4];}

  const emptyConfig=()=>({schema:SCHEMA,yawDeadzoneDeg:8,pitchDeadzoneDeg:5,profiles:{}});
  function cleanVector(v){
    if(!Array.isArray(v)||v.length!==3)return null;
    const out=v.map(n=>clamp(Number(n)||0,-.5,.5));
    return out.some(n=>n!==0)?out:null;
  }
  function cleanSide(raw){
    const out={};
    if(raw&&typeof raw==='object')for(let k=0;k<KEY_COUNT;k++){const v=cleanVector(raw[k]);if(v)out[k]=v;}
    return out;
  }
  // Accepts any parsed JSON; keeps only valid keys and vectors (what is stored and exported).
  function normalizeConfig(raw){
    const next=emptyConfig();
    if(!raw||typeof raw!=='object')return next;
    if(raw.schema==='hobunji_shoulder_view_offsets.v1'){console.warn?.('[shoulder-view-offsets] Dropping v1 profiles: their third axis was camera-relative; re-author them as forward.');raw={...raw,profiles:{}};}
    if(Number.isFinite(Number(raw.yawDeadzoneDeg)))next.yawDeadzoneDeg=clamp(Number(raw.yawDeadzoneDeg),0,40);
    if(Number.isFinite(Number(raw.pitchDeadzoneDeg)))next.pitchDeadzoneDeg=clamp(Number(raw.pitchDeadzoneDeg),0,26);
    for(const [id,profile] of Object.entries(raw.profiles||{})){
      if(!profile||typeof profile!=='object')continue;
      const left=cleanSide(profile.left),right=cleanSide(profile.right),mirror=profile.mirror!==false;
      if(!Object.keys(left).length&&(mirror||!Object.keys(right).length))continue; // Nothing authored.
      next.profiles[String(id).toLowerCase()]=mirror?{mirror:true,left}:{mirror:false,left,right};
    }
    return next;
  }

  let config=emptyConfig(),draft=null,enabled=true;
  const listeners=new Set();
  const active=()=>draft||config;
  function notify(){for(const fn of listeners)try{fn(active());}catch(_){}}
  function profileKey(speciesId,gender){
    const s=String(speciesId||'').trim().toLowerCase().replace(/_/g,'-'),g=String(gender||'male').trim().toLowerCase();
    return {exact:s+'::'+g,species:s};
  }
  function profileFor(speciesId,gender,data=active()){
    const k=profileKey(speciesId,gender);
    return data.profiles[k.exact]||data.profiles[k.species]||data.profiles['*']||null;
  }
  // The offset vector authored for one key of one side (mirror-aware), or null.
  function keyVector(profile,side,key){
    if(!profile)return null;
    if(side==='right'&&profile.mirror)return profile.left[mirrorKey(key)]||null;
    return profile[side==='right'?'right':'left']?.[key]||null;
  }

  // ---- Runtime: offset one solved shoulder target ----
  let S=null; // Scratch, created with the first THREE seen.
  const wscratch=[];
  const stats={applied:0,lastBySide:{left:null,right:null}};
  function scratch(THREE){
    if(S)return S;
    S={world:new THREE.Vector3(),local:new THREE.Vector3(),cam:new THREE.Vector3(),camLocal:new THREE.Vector3(),
      inv:new THREE.Matrix4(),ax:new THREE.Vector3(),ay:new THREE.Vector3(),az:new THREE.Vector3(),scale:new THREE.Vector3(),pos:new THREE.Vector3(),quat:new THREE.Quaternion()};
    return S;
  }
  function cameraPosition(){
    return global.SharedAttackPose?.getCameraPosition?.()||global.PerpRotation?.liveCameraPosition?.()||null;
  }
  function portraitPlane(avatarRoot){
    return avatarRoot?.userData?.neckRig?.skinnedPlane||global.PNGPlaneAvatar?.portraitFaceMeshes?.(avatarRoot)?.[0]||null;
  }
  // View of a portrait from a world camera point: yaw/pitch in degrees, and the
  // camera's side of the card (+1 front, -1 back, 0 edge-on).
  function viewOf(THREE,avatarRoot,camera,out={}){
    const plane=portraitPlane(avatarRoot);
    if(!plane?.matrixWorld||!camera)return null;
    const s=scratch(THREE);
    plane.updateWorldMatrix?.(true,false);
    s.inv.copy(plane.matrixWorld).invert();
    s.camLocal.copy(camera).applyMatrix4(s.inv);
    const len=s.camLocal.length();if(!(len>1e-9))return null;
    out.yaw=wrap(Math.atan2(s.camLocal.x,s.camLocal.z)*180/Math.PI);
    out.pitch=Math.asin(clamp(s.camLocal.y/len,-1,1))*180/Math.PI;
    out.facing=s.camLocal.z/len; // cos of the angle to the portrait normal.
    out.plane=plane;
    return out;
  }
  // Blended offset (out, up, forward) for one side at a view; fills `out` and returns it, or null when zero.
  function blendedOffset(profile,side,yaw,pitch,data=active(),out=[0,0,0]){
    out[0]=out[1]=out[2]=0;
    if(!profile)return null;
    let any=false;
    for(const [key,w] of weights(yaw,pitch,data.yawDeadzoneDeg,data.pitchDeadzoneDeg,wscratch)){
      if(!(w>0))continue;
      const v=keyVector(profile,side,key);
      if(!v)continue;
      out[0]+=v[0]*w;out[1]+=v[1]*w;out[2]+=v[2]*w;any=true;
    }
    return any?out:null;
  }
  const viewScratch={},offsetScratch=[0,0,0];
  // World-space displacement the authored offsets give a shoulder target at `shoulderWorld`
  // for the current camera; written to `out` (a Vector3). Null when nothing applies.
  // Also used by the camera geometry lab to draw the un-offset target and to drag-edit.
  function offsetWorld(THREE,avatarRoot,side,shoulderWorld,out,data=active()){
    if(!enabled||!avatarRoot||!shoulderWorld)return null;
    const profile=profileFor(avatarRoot.userData?.speciesId,avatarRoot.userData?.gender,data);
    if(!profile)return null;
    const camera=cameraPosition();
    const view=camera&&viewOf(THREE,avatarRoot,camera,viewScratch);
    if(!view)return null;
    const offset=blendedOffset(profile,side,view.yaw,view.pitch,data,offsetScratch);
    if(!offset)return null;
    const s=scratch(THREE),f=frameAt(THREE,avatarRoot,side,shoulderWorld,view);
    out.set(0,0,0).addScaledVector(s.ax,offset[0]*f.out).addScaledVector(s.ay,offset[1]*f.up).addScaledVector(s.az,offset[2]*f.forward);
    const last=stats.lastBySide[side]||(stats.lastBySide[side]={});
    last.yaw=+view.yaw.toFixed(1);last.pitch=+view.pitch.toFixed(1);last.offset=offset.map(n=>+n.toFixed(4));
    return out;
  }
  // The world axes (scratch ax/ay/az) and per-axis world lengths of one offset unit for a shoulder:
  // portrait height, with the outward sign on "out". The portrait's local +Z is its front.
  const frameScratch={out:0,up:0,forward:0};
  function frameAt(THREE,avatarRoot,side,shoulderWorld,view){
    const s=scratch(THREE),m=view.plane.matrixWorld.elements; // s.inv is the plane inverse from viewOf.
    s.ax.set(m[0],m[1],m[2]).normalize();s.ay.set(m[4],m[5],m[6]).normalize();s.az.set(m[8],m[9],m[10]).normalize();
    s.local.copy(shoulderWorld).applyMatrix4(s.inv); // Shoulder in portrait-plane space: its x sign says which way is "out".
    const outSign=Math.sign(s.local.x)||(side==='left'?1:-1);
    avatarRoot.updateWorldMatrix?.(true,false);
    avatarRoot.matrixWorld.decompose(s.pos,s.quat,s.scale); // World scale of the portrait root.
    const height=(Number(avatarRoot.userData?.portraitModelHeight)||.9)*Math.abs(s.scale.y||1);
    frameScratch.out=outSign*height;frameScratch.up=height;frameScratch.forward=height;
    return frameScratch;
  }
  // Called by procedural-hand-shoulder-aim.js for every solve. `shoulder` is in `parent`
  // space and is moved in place. Returns true when an offset was applied.
  function applyToShoulder(THREE,avatarRoot,parent,side,shoulder){
    if(!enabled||!shoulder||!parent||!avatarRoot)return false;
    const s=scratch(THREE);
    parent.updateWorldMatrix?.(true,false);
    s.world.copy(shoulder);parent.localToWorld(s.world);
    if(!offsetWorld(THREE,avatarRoot,side,s.world,s.cam))return false;
    parent.worldToLocal(shoulder.copy(s.world.add(s.cam)));
    stats.applied++;
    return true;
  }
  // Lab drag: the (out, up, forward) key delta that moves a target by `worldDelta` at the current view.
  function worldDeltaToOffset(THREE,avatarRoot,side,shoulderWorld,worldDelta){
    const camera=cameraPosition();
    const view=camera&&viewOf(THREE,avatarRoot,camera,viewScratch);
    if(!view)return null;
    const s=scratch(THREE),f=frameAt(THREE,avatarRoot,side,shoulderWorld,view);
    return [worldDelta.dot(s.ax)/f.out,worldDelta.dot(s.ay)/f.up,worldDelta.dot(s.az)/f.forward];
  }

  // ---- Loading (repo JSON, or the LocalDBOverrides copy) ----
  function repoConfigUrl(){
    if(typeof document==='undefined'||typeof URL==='undefined')return CONFIG_PATH;
    const scriptUrl=document.currentScript?.src||'';
    try{return new URL('../'+CONFIG_PATH,scriptUrl).href;}catch{return CONFIG_PATH;}
  }
  const configUrl=repoConfigUrl(); // Resolved while this script is the current script.
  let generation=0;
  async function load(){
    const id=++generation;
    try{
      const raw=global.LocalDBOverrides?.loadDatabase?await global.LocalDBOverrides.loadDatabase(CONFIG_ID)
        :typeof global.fetch==='function'?await global.fetch(configUrl).then(r=>{if(!r.ok)throw Error('HTTP '+r.status);return r.json();}):null;
      if(raw&&id===generation){config=normalizeConfig(raw);notify();}
    }catch(error){if(id===generation)console.warn?.('[shoulder-view-offsets] Could not load authored offsets; none applied.',error);}
    return config;
  }
  // docs/index.html loads local-db-overrides.js after the hand scripts: pick the source once the page is parsed.
  const parsed=typeof document!=='undefined'&&document.readyState==='loading'
    ?new Promise(resolve=>document.addEventListener('DOMContentLoaded',resolve,{once:true})):Promise.resolve();
  let ready=parsed.then(load);
  // Saving from the lab in another tab updates a running game that uses the local database.
  global.addEventListener?.('storage',event=>{
    if(event.key&&event.key.endsWith('_'+CONFIG_ID)&&global.LocalDBOverrides?.getSourceMode?.()==='local')ready=load();
  });

  global.HobunjiShoulderViewOffsets=Object.freeze({
    CONFIG_ID,CONFIG_PATH,SCHEMA,YAWS,PITCHES,KEY_COUNT,
    get ready(){return ready;},
    reload(){ready=load();return ready;},
    weights,mirrorKey,normalizeConfig,profileKey,profileFor,keyVector,blendedOffset,viewOf,applyToShoulder,offsetWorld,worldDeltaToOffset,cameraPosition,
    getConfig:()=>JSON.parse(JSON.stringify(config)),
    // Live, unsaved authoring copy (camera geometry lab); null returns to the loaded config.
    setDraft(next){draft=next?normalizeConfig(next):null;notify();},
    getDraft:()=>draft&&JSON.parse(JSON.stringify(draft)),
    setEnabled(value){enabled=value!==false;},isEnabled:()=>enabled,
    onChange(fn){listeners.add(fn);return()=>listeners.delete(fn);},
    debug:()=>({enabled,applied:stats.applied,profiles:Object.keys(active().profiles),last:JSON.parse(JSON.stringify(stats.lastBySide)),draft:!!draft}),
  });
})(typeof window==='undefined'?globalThis:window);
