/* Hair scale authoring UI. Runtime assets are pre-authored meshes. */
(function editor(){
'use strict';
const $=id=>document.getElementById(id), C=window.HobunjiHairScaleCore, T=window.THREE, Shell=window.HobunjiHairShell;
const status=(s,error=false)=>{$('status').textContent=s;$('status').classList.toggle('error',error);};
window.addEventListener('unhandledrejection',e=>status(String(e.reason?.message||e.reason),true));
if(!C||!T||!Shell){status('Core or bundled Three.js failed to load.',true);return;}
const copy=v=>structuredClone(v), canvas=(w,h)=>Object.assign(document.createElement('canvas'),{width:w,height:h});
const decode=src=>new Promise((resolve,reject)=>{const im=new Image();if(!/^(data:|blob:)/i.test(src))im.crossOrigin='anonymous';im.onload=()=>resolve(im);im.onerror=()=>reject(Error('Could not decode image'));im.src=src;});
// Byte-identical copies of sprites/hair_lock_01.webp through hair_lock_04.webp.
// Embedded source bytes avoid raw.githack redirects/CORS taint during canvas readback.
// When replacing the original assets, regenerate these data URLs from the WebPs.
const defaultLockSources=[
  {
    "id": "hair_lock_01",
    "image": "data:image/webp;base64,UklGRnwDAABXRUJQVlA4WAoAAAAwAAAAFAAAGwAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZBTFBI8QAAAAmAm23bsed+Ytss7aSzMQB3SGV1tjNAStsewXY623yC59eRBSJiAvAvCaQOEPRJFb+UmLDwLA8Vupf7h8cHSysslbFYTCUDY1Mro4RMUqQ9GQjZJC/fVCDo6bLE5F5iLzCMTUlggN5eBMDVGUpe3SnwNBIYBDy8SqQPkQjA3aegB+UvvwQWmFnYZuFDAOjPc7/EuP0EQ95fh8ybtwDoz1fHiwIcn4DADOCykxW9bAL8BQBTJ1DMvQwwAzdVn0pg/hZaWgR0bUPZ8wWACA/tn0px9iMI3LwB5Y8q769vp6u/VEB9eEhoxiNUfVs53LuBhgEAVlA4IJQAAACwBACdASoVABwAPm0qkUYkIiGhMBgMAIANiWcAwNwRB9GDlAVzogS0Q2rUoDAAAP7Y7Pv+h9n//Nl9rfeMvar0ySffDLf9yyN/15e2M68NmP34k1O/0Re9kEh5agQFlYNfT5eX+W2KGZQtO5QKHZkvTvCQN8RXVFTGSOw/3j4rMQfPy1Ma32WrTexxwXQcUUwAAAAA"
  },
  {
    "id": "hair_lock_02",
    "image": "data:image/webp;base64,UklGRqIDAABXRUJQVlA4WAoAAAAwAAAAFAAAGwAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZBTFBI9wAAAA2As23b8VbxHdu2k62cOvbonrF7t/y+WpM323ZjW+/7pImICcBwBWj/g0RcbQ0m0GZaOmWyRpILqj+YjJtvnm8ueDJrKmeNTwJT7vLqfJUlzhe9CSkAKEZnlzdZ5aQiAa57ZLXFaAnm2jyM5h4ZmJkEMSa8ZEinQTXIPxkakEWKAqOZ1wkIaIBZLyklhO8kq10WyQh5MScvVPNqOyZWIyU28i4OwPmqBTmlTTGn/Zd0aVifp+CnP7Qe1nmbUH6GW91X3hIQ8Jm0mEUArr5Azdwr3Rqgsawg5S/TfrcKl58gt7/3s2FD685EA963z9NVp2AQZG6LGDYAVlA4ILQAAAAQBQCdASoVABwAPm0sk0WkIqGUBqhABsSygGP1tQGyQImrwXOQ7QDqd5aYH+rE8ZMAAP70MdBqe9TveGEO/fz/QCCvrFxvhfNHQkYXhUdN2y/lEfUbUbE8gR2XqRNZ8mrR5NFATC9Lc53lWwDdk3dz+vS+ee1umv/0bh9+UiRxB7+Q0KODjeU9rj9DQ/lOVNqGabmSM/QNVtggSW8jnDFEOYiAJV54zssv3PRua0e9H4AAAAA="
  },
  {
    "id": "hair_lock_03",
    "image": "data:image/webp;base64,UklGRlQDAABXRUJQVlA4WAoAAAAwAAAAFAAAGwAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZBTFBI5wAAAA2Am23bsef+bce2zVobpM4ExhqsMoLT2rZtlbaT9w1e/MkEETEB+HsFdUNEvs/IkExgQcYTAmZb70QCyrPfAUTkTG4IeFY9gxma1P/I844A2xb8vsVSgBg42njtDEv9oSQc2FOPjhkEGsrTu87eGVQR8s4jl2ATVQ74F20KFjRRAFX8In16cG1acFcbwQ/dMCgYtA6CO59hesWvi2WRp3ubHr8X1SKvU6m2X58dEJ6yxSgBXMyIXbcX6ikUk2ox9NqyFfStGpJP9UXmp0GVDAYbnPtmSJPBU/xbnefHxYfc67UK7vyAKABWUDggdgAAABAEAJ0BKhUAHAA+bSiRRaQiIZv6rABABsSzgGYOCH5KzMiVJP818f4AAP792wYjuoISxs0Sx1n40/l5aVUlvA/mB2S0gmW7zN7Ozh1jh3F1A1PTV5eLcV9GRmADfgAkYx6v1UWnY34f3+u+BY1BZf/JHS0AAAA="
  },
  {
    "id": "hair_lock_04",
    "image": "data:image/webp;base64,UklGRrwDAABXRUJQVlA4WAoAAAAwAAAAFAAAGwAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZBTFBILwEAAA2QZG3boTn3+1W1bdu2zYyznYyzBA2zgpzMumexbds2S++gvr+iDUTEBPA/Nhbu20rh16s/bW5L8GF3Ox/ZU8jbHUciy/B2KSNeCLXbdl219IauWgC3ruq4xU8XEkrnTY19yyEyqZg79z2Wp/xId1I1/HoZK4HQz7AJvgCIC+k/QyMgBtSJAPXSJT0MVAVE+BECyJdsY5xAQQAeuJbPTjaOKqhAsEnc3HXrERGNBHhwwRK9uj8tggqAHnAtfL3RnwGCKAQnsWp0x7QjKgAPXqTwXp/bkoUA+BvpNrzPh3NXDfGn50j97fXmYpcA3v6aBPz4eHas3KCXnuQmib69/lpfKC83aiRJ+P7l88yuL3tbXBJ/f/T0zo0vRUJSUf3+/MP7NJIb1SjwlN8MDYqSFABWUDgglgAAADAEAJ0BKhUAHAA+bSiRRaQiIZv6rABABsSygF+cBkttN/9cYg2GSJjQgAD++T3wo+JlOTfDxqu9h8Xk7qGjOvhkg2uDcazk7TrbUQIdXq/xPP9WtneuHlvve/gVnUtlG+bXEl17EgnWd6jYPEkysjUaQ5eIr7MXASNeV3jvKVlJSfqzLHUw8P/78Gpk/m27irFlUUAAAA=="
  }
];
async function loadDefaultPalette(){
  const roots=[.24,.25,.16,.16]; // Root anchors in the artist-authored 21×28 sprites.
  return Promise.all(defaultLockSources.map(async({id,image},i)=>{
    const im=await decode(image),c=canvas(im.naturalWidth,im.naturalHeight);
    c.getContext('2d').drawImage(im,0,0);
    return {id,name:'Lock '+(i+1),weight:50,rootU:.5,rootV:roots[i],image:c.toDataURL('image/png')};
  }));
}
let project={kind:'hobunji_hair_scales',version:2,name:'New hairstyle',slot:'hairFront',head:{center:[0,0,0],width:1,height:1.25},palette:[],locks:[],masks:{},groups:[{id:'group-1',name:'Group 1',settings:{inflation:.8}}],activeGroup:'group-1'}; // The complete editable authored asset.
let settings={...C.defaults}, selected=-1, mode='orbit', history=[], future=[], busy=false;
let allGroupsSelected=false; // Explicit Select All includes even empty named groups.
const selection=new Set(); // Selected authored lock indices; group membership is persisted separately. // Editor-only controls and undo state.
let atlas=null, rects=null, hair=null, outline=null, avatar=null, activeProfile=null, npcRecords=[], referenceGeneration=0, stampCounter=0; // GPU resources and placement state.
const scene=new T.Scene(),camera=new T.PerspectiveCamera(38,1,.01,100),root=new T.Group();scene.background=new T.Color('#0b141f');scene.add(root);const mount=new T.Group();root.add(mount); // Head-bounds-centered hair attachment, reparented to the native head scale bone.
let renderer;
try{renderer=new T.WebGLRenderer({antialias:true,alpha:false});renderer.setPixelRatio(Math.min(2,devicePixelRatio||1));$('host').appendChild(renderer.domElement);}catch(e){status('WebGL initialization failed: '+e.message,true);return;}
const surface=new T.Mesh(new T.PlaneGeometry(1,1),new T.MeshBasicMaterial({color:0x806b5d,side:T.DoubleSide}));mount.add(surface);
const wire=new T.Mesh(new T.PlaneGeometry(1,1,8,8),new T.MeshBasicMaterial({color:0x7a9bb5,wireframe:true,side:T.DoubleSide,transparent:true,opacity:.24,depthWrite:false}));mount.add(wire);
const ray=new T.Raycaster(), pointer=new T.Vector2(); // Shared picking objects, not allocated for every pointer event.
let yaw=0,pitch=.12,zoom=3.4,drag=null,scheduled=false;
let headFit=null,opaque={},paintFace=1,stroke=null,patchDirty=true; // Native alpha masks, current face, and one mutable brush stroke. // Orbit and coalesced on-demand drawing.
const patchCanvas=canvas(C.MASK_SIZE,C.MASK_SIZE),patchCtx=patchCanvas.getContext('2d'),patchTexture=new T.CanvasTexture(patchCanvas);
patchTexture.minFilter=T.NearestFilter;patchTexture.magFilter=T.NearestFilter;patchTexture.generateMipmaps=false;
const patchOverlay=new T.Mesh(new T.PlaneGeometry(1,1),new T.MeshBasicMaterial({map:patchTexture,side:T.DoubleSide,transparent:true,depthTest:false,depthWrite:false}));
patchOverlay.renderOrder=20;patchOverlay.visible=false;mount.add(patchOverlay);
function painting(){return mode==='paintPatch'||mode==='erasePatch';}
function facing(face){return Math.cos(yaw)*Math.cos(pitch)*face>.05;}
function syncPaintFace(preferred=paintFace){
  const allowed=C.facesFor(project.slot);paintFace=allowed.includes(preferred)?preferred:C.slots[project.slot];
  const select=$('paintFace');for(const o of select.options)o.disabled=!allowed.includes(Number(o.value));
  select.value=String(paintFace);select.disabled=busy||allowed.length===1;
  patchDirty=true;schedule();
}
function faceView(face){yaw=face===1?0:Math.PI;pitch=0;schedule();}
function updatePatch(){
  const face=paintFace,alpha=opaque[face],n=C.MASK_SIZE;
  patchOverlay.visible=!!(headFit&&alpha&&$('showPatch').checked&&facing(face));
  if(!headFit||!alpha){$('paintCount').textContent='Load an avatar to paint';return;}
  if(!patchDirty)return;
  const mask=stroke?.face===face?stroke.mask:C.decodeMask(project.masks?.[face]),pixels=patchCtx.createImageData(n,n);
  let count=0,total=0;
  for(let i=0;i<mask.length;i++){
    if(!alpha[i])continue;total++;if(!mask[i])continue;
    count++;const j=i*4;pixels.data[j]=40;pixels.data[j+1]=210;pixels.data[j+2]=255;pixels.data[j+3]=115;
  }
  patchCtx.putImageData(pixels,0,0);patchTexture.needsUpdate=true;
  patchOverlay.scale.set(headFit.width,headFit.height,1);patchOverlay.position.set(0,0,face*.001);
  $('paintCount').textContent=(face===1?'Front':'Back')+' patch: '+(total?Math.round(100*count/total):0)+'%';
  patchDirty=false;
}
function pointOnHead(e,z=0){
  hitAt(e);const plane=new T.Plane(new T.Vector3(0,0,1),-z).applyMatrix4(mount.matrixWorld);
  const hit=ray.ray.intersectPlane(plane,new T.Vector3());return hit?mount.worldToLocal(hit):null;
}
function gridPoint(e){
  if(!headFit||!facing(paintFace))return null;
  const p=pointOnHead(e);if(!p)return null;
  const n=C.MASK_SIZE,x=(p.x/headFit.width+.5)*n,y=(.5-p.y/headFit.height)*n;
  // Outside the head, retain a brush-width margin so strokes can reach the edge without huge interpolation steps.
  return x>=-n&&x<=2*n&&y>=-n&&y<=2*n?{x,y}:null;
}
function paintAt(e){
  if(!stroke)return;const p=gridPoint(e);if(!p){stroke.last=null;return;}
  C.paintMask(stroke.mask,opaque[stroke.face],stroke.last||p,p,stroke.radius,headFit.height/headFit.width,stroke.mirror,stroke.erase);
  stroke.last=p;patchDirty=true;schedule();
}
function finishStroke(){
  if(!stroke)return;const next=C.encodeMask(stroke.mask),face=stroke.face,previous=stroke.previous;stroke=null;
  if(next!==previous){checkpoint();project.masks={...(project.masks||{}),[face]:next};}
  patchDirty=true;schedule();
}
$('paintFace').onchange=()=>{if(busy)return;finishStroke();syncPaintFace(Number($('paintFace').value));faceView(paintFace);};
$('showPatch').onchange=schedule;
$('clearPatch').onclick=()=>{if(busy||!headFit)return;finishStroke();const old=project.masks?.[paintFace];if(!old||!old.includes('1'))return;checkpoint();project.masks={...(project.masks||{}),[paintFace]:C.emptyMask()};patchDirty=true;schedule();status('Cleared selected face patch; existing locks are unchanged.');};
function draw(){scheduled=false;root.rotation.set(pitch,yaw,0);camera.position.set(0,0,zoom);camera.lookAt(0,0,0);camera.updateMatrixWorld();root.updateMatrixWorld(true);updatePatch();renderer.render(scene,camera);}
function schedule(){if(!scheduled){scheduled=true;requestAnimationFrame(draw);}}
function resize(){const w=Math.max(1,$('host').clientWidth),h=Math.max(1,$('host').clientHeight);renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();schedule();}
new ResizeObserver(resize).observe($('host'));resize();
function dispose(o){if(!o)return;o.removeFromParent();o.geometry?.dispose();o.material?.dispose();}
function updateScalp(){for(const mesh of [surface,wire]){mesh.scale.set(project.head.width,project.head.height,1);mesh.position.set(...project.head.center);}surface.visible=$('showScalp').checked&&!($('showRef').checked&&avatar);wire.visible=$('showScalp').checked&&!!($('showRef').checked&&avatar);// Hide only the portrait materials, not the attached hair.
if(avatar){for(const m of [].concat(avatar.userData.neckRig.skinnedPlane.material))m.visible=$('showRef').checked;}schedule();}
function checkpoint(){history.push(copy(project));if(history.length>40)history.shift();future=[];buttons();}
function buttons(){
  $('undo').disabled=!history.length||busy;$('redo').disabled=!future.length||busy;
  for(const id of ['save','load','export','append','replace','duplicate','delete','clear'])$(id).disabled=busy||(['duplicate','delete'].includes(id)&&!selection.size)||(['append','replace'].includes(id)&&!headFit);
  for(const id of ['paintPatch','erasePatch','clearPatch'])$(id).disabled=busy||!headFit;
  $('paintFace').disabled=busy||C.facesFor(project.slot).length===1;
  for(const id of ['activeGroup','newGroup','groupName','removeGroup','selectActiveGroup','groupSelection','ungroupSelection','selectAll','deselectAll'])$(id).disabled=busy;
  $('groupSelection').disabled=busy||!selection.size;$('ungroupSelection').disabled=busy||!selection.size;
  $('selectAllGroups').disabled=busy||!project.groups?.length;
  $('selectActiveGroup').disabled=busy||!activeGroup();
  const batch=groupEditTargets().batch;
  $('groupName').disabled=busy||batch;
  $('removeGroup').disabled=busy||batch||!activeGroup();
  for(const input of $('groupFields').querySelectorAll('input'))input.disabled=busy||input.dataset.empty==='true';
}
function setBusy(v){busy=v;buttons();$('pngFiles').disabled=v;for(const id of ['npc','species','gender','slot','reference','hideHeadwear'])$(id).disabled=v;if(!v)syncNpc();}
function download(blob,name){const u=URL.createObjectURL(blob),a=document.createElement('a');a.href=u;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(u),2000);}
function spriteKey(sprite){let h=2166136261;for(let i=0;i<sprite.image.length;i++)h=Math.imul(h^sprite.image.charCodeAt(i),16777619);return 'hair-scale:'+sprite.id+':'+(h>>>0);}
const filename=()=>project.name.replace(/[^a-z0-9_-]+/gi,'-').replace(/^-|-$/g,'')||'hairstyle';
const number=(parent,label,value,min,max,step,onChange)=>{const row=document.createElement('label'),input=document.createElement('input');row.append(document.createTextNode(label),input);input.type='number';input.min=min;input.max=max;input.step=step;input.value=value;input.dataset.last=value;input.addEventListener('change',()=>{const n=input.valueAsNumber;if(!Number.isFinite(n)){input.value=input.dataset.last;return;}const next=C.clamp(n,min,max);input.value=next;input.dataset.last=next;onChange(next);});parent.append(row);return input;};
const button=(parent,name,fn)=>{const el=document.createElement('button');el.textContent=name;el.onclick=fn;parent.append(el);return el;};
const fieldDefs=[['seed','Seed',0,4294967295,1],['spacing','Root spacing',.025,2,.01],['width','Lock width',.03,3,.01],['length','Lock length',.03,3,.01],['lift','Lift angle',-75,85,1],['flow','Flow angle',-180,180,1],['jitter','Variation',0,.9,.05],['offset','Root depth',0,3,.01]];
function patchFields(){const el=$('patchFields');el.replaceChildren();for(const [key,label,min,max,step] of fieldDefs)number(el,label,settings[key],min,max,step,v=>settings[key]=key==='seed'?Math.round(v):v);}
function headFields(){const el=$('headFields');el.replaceChildren();for(const [key,label] of [['width','Head width'],['height','Head height']])number(el,label,project.head[key],.05,5,.01,v=>{if(busy)return;checkpoint();project.head[key]=v;updateScalp();rebuild();});for(let i=0;i<3;i++)number(el,'Center '+['X','Y','Z'][i],project.head.center[i],-5,5,.01,v=>{if(busy)return;checkpoint();project.head.center[i]=v;updateScalp();rebuild();});}
function paletteFields(){const el=$('palette');el.replaceChildren();for(const s of project.palette){const card=document.createElement('div');card.className='sprite';const im=new Image();im.src=atlas?.previews?.[s.id]||s.image;im.alt=s.name;im.title=activeProfile?'Body Color A preview':'Untinted source';const body=document.createElement('div');const title=document.createElement('strong');title.textContent=s.name;body.append(title);card.append(im,body);number(body,'Weight',s.weight,0,100,1,v=>{if(busy)return;checkpoint();s.weight=v;});for(const k of ['rootU','rootV'])number(body,k==='rootU'?'Root X':'Root Y',s[k],0,1,.01,v=>{if(busy)return;checkpoint();s[k]=v;rebuild();});const remove=button(body,'Remove',()=>{if(busy)return;if([...project.locks,...(project.stampTemplate||[])].some(l=>l.sprite===s.id)){status('Replace locks using this sprite before removing it.',true);return;}if(project.palette.length===1){status('Keep at least one sprite.',true);return;}checkpoint();project.palette=project.palette.filter(p=>p.id!==s.id);if(project.stampIds)project.stampIds=project.stampIds.filter(id=>id!==s.id);void refreshAtlas();});remove.disabled=false;el.append(card);}}
const groupDefs=[['length','Length',.01,5,.01],['width','Width',.01,5,.01],['lift','Lift',-75,85,1],['flow','Flow',-180,180,1],['quadSkewX','Quad skew X',-1,1,.01],['inflation','Inflation',0,3,.01],['bulgeProfile','Bulge profile',.4,3,.05],['meshResolution','Mesh resolution',8,32,1],['baseCut','Base cut (widest = 1)',0,1,.0625],['curveSideMid','Spline sideways · middle',-1,1,.01],['curveSideTip','Spline sideways · tip',-1,1,.01],['curveDepthMid','Spline outward · middle',-1,1,.01],['curveDepthTip','Spline outward · tip',-1,1,.01],['pointiness','Pointiness',-1,1,.01],['outlineProtect','Outline protection',0,1,.05],['offset','Depth',0,3,.005],['x','Root X (group position)',-2,2,.01],['y','Root Y (group position)',-2,2,.01],['rootU','Sprite anchor U',0,1,.01],['rootV','Sprite anchor V',0,1,.01],['jitter','New stamp variation',0,.9,.01]];
const groupId=()=> 'g-'+(globalThis.crypto?.randomUUID?.()||Date.now().toString(36)+'-'+Math.random().toString(36).slice(2));
function normalizeGroups(){
  project.groups||=[];const known=new Set(project.groups.map(g=>g.id));
  for(const l of project.locks)if(l.group&&!known.has(l.group)){known.add(l.group);project.groups.push({id:l.group,name:'Group '+(project.groups.length+1),settings:{}});}
  if(!project.groups.length)project.groups.push({id:groupId(),name:'Group 1',settings:{}});
  if(!project.groups.some(g=>g.id===project.activeGroup))project.activeGroup=project.groups[0].id;
}
function activeGroup(){return project.groups?.find(g=>g.id===project.activeGroup);}
function activeMembers(){return project.locks.filter(l=>l.group===project.activeGroup);}
function activeIndices(){const out=[];project.locks.forEach((l,i)=>{if(l.group===project.activeGroup)out.push(i);});return out;}
function groupEditTargets(){
  if(allGroupsSelected)return {batch:true,ids:project.groups.map(g=>g.id)};
  const ids=[...new Set([...selection].map(i=>project.locks[i]?.group).filter(Boolean))];
  return {batch:ids.length>1,ids};
}
const shapeKeys=new Set(['quadSkewX',...Object.keys(C.shellDefaults)]); // Group-only geometry settings do not rewrite lock records.
function groupSetting(g,members,key){
  if(key==='jitter')return g.settings?.jitter??settings.jitter;
  if(shapeKeys.has(key))return g.settings?.[key]??C.shellDefaults[key]??0;
  if(members.length)return C.groupValue(project.head,members,project.palette,key);
  return g.settings?.[key]??(key==='rootU'?.5:key==='rootV'?.2:settings[key]??0);
}
let liveRebuild=0; // Coalesce slider-driven mesh rebuilds to one per animation frame.
function queueLiveRebuild(){if(!liveRebuild)liveRebuild=requestAnimationFrame(()=>{liveRebuild=0;rebuild();});}
// Relative controls have a field-local baseline for the entire selection session.
 // Returning to zero restores that field, including values previously clamped at a limit.
function batchGroupFields(host,ids){
  const note=document.createElement('small');note.className='batch-note';
  note.textContent='Relative adjustments · zero = unchanged. Groups retain their own settings; select again to establish a new baseline.';
  host.append(note);
  for(const [key,label,min,max,step] of groupDefs){
    const row=document.createElement('div');row.className='group-control';
    const span=Number((max-min).toFixed(8));
    function addControl(parent,gradient){
      const name=document.createElement('label');name.textContent=gradient?'Height gradient adjustment':label+' adjustment';
      const range=document.createElement('input'),num=document.createElement('input');range.type='range';num.type='number';
      const bound=gradient?span*2:span;
      range.setAttribute('aria-label',label+(gradient?' height gradient':'')+' adjustment');
      num.setAttribute('aria-label',label+(gradient?' height gradient':'')+' adjustment value');
      const empty=!gradient&&(key==='x'||key==='y')&&!project.locks.some(l=>ids.includes(l.group));
      for(const input of [range,num]){input.min=-bound;input.max=bound;input.step=step;input.value=0;input.dataset.empty=String(empty);}
      let snapshot=null,last=0,gesture=false; // A checkpoint per gesture, one stable baseline per field.
      const show=v=>String(Math.round(v*1000000)/1000000);
      function apply(input){
        if(busy||empty||!parent.isConnected||!Number.isFinite(input.valueAsNumber))return;
        const value=C.clamp(input.valueAsNumber,-bound,bound);
        if(Math.abs(value-last)<1e-8)return;
        try{
          if(!snapshot)snapshot=C.captureGroupAdjustment(project,ids,key,settings,gradient);
          if(!gesture){checkpoint();gesture=true;}
          C.applyGroupAdjustment(project,snapshot,value);last=value;
          if(input!==range)range.value=show(value);if(input!==num)num.value=show(value);
          if(key!=='jitter')queueLiveRebuild();
        }catch(err){status(err.message,true);}
      }
      function end(){
        if(!gesture)return;gesture=false;range.value=num.value=show(last);
        if(liveRebuild){cancelAnimationFrame(liveRebuild);liveRebuild=0;rebuild();}
        lockFields();
      }
      for(const input of [range,num]){
        input.addEventListener('input',()=>apply(input));
        input.addEventListener('change',()=>{apply(input);end();});
        input.addEventListener('blur',end);
      }
      parent.append(name,range,num);
    }
    addControl(row,false);
    const gradientRow=document.createElement('div');gradientRow.className='height-gradient';addControl(gradientRow,true);row.append(gradientRow);host.append(row);
  }
  buttons();
}
function groupFields(){
  normalizeGroups();const group=activeGroup(),members=activeMembers(),sel=$('activeGroup');sel.replaceChildren();
  const counts=new Map();for(const l of project.locks)counts.set(l.group,(counts.get(l.group)||0)+1);
  for(const g of project.groups)sel.append(new Option(g.name+' ('+(counts.get(g.id)||0)+')',g.id));
  sel.value=group.id;$('groupName').value=group.name;$('groupCount').textContent=members.length+' locks · stamps are added to this group';
  const host=$('groupFields');host.replaceChildren();
  const targets=groupEditTargets();
  if(targets.batch){
    const ids=new Set(targets.ids),count=project.locks.filter(l=>ids.has(l.group)).length;
    $('groupName').value='';$('groupName').placeholder=targets.ids.length+' groups selected';
    $('groupCount').textContent=targets.ids.length+' groups · '+count+' grouped locks · relative editing';
    batchGroupFields(host,targets.ids);return;
  }
  $('groupName').placeholder='';
  const curvePreview=document.createElement('div');curvePreview.className='spline-preview';host.append(curvePreview);
  function drawSpline(){const g=activeGroup(),s=g.settings||{},paths=['Side','Depth'].map((axis,i)=>{const mid=s['curve'+axis+'Mid']??0,tip=s['curve'+axis+'Tip']??0;return Array.from({length:41},(_,j)=>{const t=j/40;return (j?'L':'M')+(i*100+50+36*C.curveAt(t,mid,tip)).toFixed(2)+' '+(15+70*t).toFixed(2);}).join(' ');});curvePreview.innerHTML='<svg viewBox="0 0 200 105" role="img" aria-label="Base-to-tip spline offsets"><path d="M50 15V85 M150 15V85" stroke="#8995a4" stroke-dasharray="3 3" fill="none"/><path d="'+paths[0]+'" stroke="#81d5ff" stroke-width="2" fill="none"/><path d="'+paths[1]+'" stroke="#eac181" stroke-width="2" fill="none"/><circle cx="50" cy="15" r="3" fill="#81d5ff"/><circle cx="150" cy="15" r="3" fill="#eac181"/><text x="50" y="100" text-anchor="middle" fill="currentColor" font-size="10">Sideways</text><text x="150" y="100" text-anchor="middle" fill="currentColor" font-size="10">Outward</text></svg>';}
  drawSpline();
  for(const [key,label,min,max,step] of groupDefs){
    const row=document.createElement('div');row.className='group-control';
    const name=document.createElement('label');name.textContent=label;
    const range=document.createElement('input'),num=document.createElement('input');range.type='range';num.type='number';range.setAttribute('aria-label',label);num.setAttribute('aria-label',label+' value');
    const empty=(!members.length&&(key==='x'||key==='y'));
    for(const input of [range,num]){input.min=min;input.max=max;input.step=step;input.dataset.empty=String(empty);}
    const display=v=>String(Math.round(v*10000)/10000);
    range.value=num.value=display(groupSetting(group,members,key));
    let baseline=null,indices=null,changed=false;
    function apply(v,source){
      if(busy||empty||!Number.isFinite(v))return;
      v=C.clamp(v,min,max);if(key==='meshResolution')v=Math.round(v);
      if(!changed){indices=activeIndices();baseline=shapeKeys.has(key)?[]:indices.map(i=>({...project.locks[i]}));if(Math.abs(v-groupSetting(activeGroup(),baseline,key))<1e-7)return;checkpoint();changed=true;}
      const g=activeGroup();g.settings||={};
      if(key!=='x'&&key!=='y')g.settings[key]=v;
      if(shapeKeys.has(key)){queueLiveRebuild();if(key.startsWith('curve'))drawSpline();}
      else if(key!=='jitter'&&baseline.length){
        const updated=C.editGroup(project.head,baseline,project.palette,key,v,min,max);
        updated.forEach((l,i)=>project.locks[indices[i]]=l);queueLiveRebuild();
      }
      if(source!==range)range.value=display(v);if(source!==num)num.value=display(v);
    }
    function end(){if(!changed)return;changed=false;baseline=indices=null;if(liveRebuild){cancelAnimationFrame(liveRebuild);liveRebuild=0;rebuild();}const v=groupSetting(activeGroup(),activeMembers(),key);range.value=num.value=display(v);lockFields();}
    for(const input of [range,num]){
      input.addEventListener('input',()=>{try{apply(input.valueAsNumber,input);}catch(err){status(err.message,true);}});
      input.addEventListener('change',()=>{try{if(!changed&&Number.isFinite(input.valueAsNumber)&&Math.abs(input.valueAsNumber-groupSetting(activeGroup(),activeMembers(),key))>1e-6)apply(input.valueAsNumber,input);}catch(err){status(err.message,true);}end();});
      input.addEventListener('blur',end);
    }
    row.append(name,range,num);
    // Height gradient is a separate, non-destructive group setting.
    const gradientRow=document.createElement('div');gradientRow.className='height-gradient';
    const gradientName=document.createElement('label');gradientName.textContent=key==='jitter'?'Height gradient (new stamps)':'Height gradient';
    const gr=document.createElement('input'),gn=document.createElement('input'),span=max-min;
    gr.type='range';gn.type='number';gr.setAttribute('aria-label',label+' height gradient');gn.setAttribute('aria-label',label+' height gradient value');
    for(const input of [gr,gn]){input.min=-span;input.max=span;input.step=step;input.dataset.empty='false';input.value=display(group.gradients?.[key]??0);}
    let gradientChanged=false;
    function gradientInput(input){
      if(busy||!Number.isFinite(input.valueAsNumber))return;
      const v=C.clamp(input.valueAsNumber,-span,span),g=activeGroup();
      if(!gradientChanged){if(v===(g.gradients?.[key]??0))return;checkpoint();gradientChanged=true;}
      g.gradients||={};g.gradients[key]=v;
      if(input!==gr)gr.value=display(v);if(input!==gn)gn.value=display(v);
      if(key!=='jitter')queueLiveRebuild();
    }
    function gradientEnd(){
      gradientChanged=false;const v=activeGroup().gradients?.[key]??0;gr.value=gn.value=display(v);
      if(liveRebuild){cancelAnimationFrame(liveRebuild);liveRebuild=0;rebuild();}
    }
    for(const input of [gr,gn]){
      input.addEventListener('input',()=>gradientInput(input));
      input.addEventListener('change',()=>{gradientInput(input);gradientEnd();});
      input.addEventListener('blur',gradientEnd);
    }
    gradientRow.append(gradientName,gr,gn);row.append(gradientRow);host.append(row);
  }
  buttons();
}
function setSelection(indices,all=false){allGroupsSelected=all;selection.clear();for(const i of indices)if(i>=0&&i<project.locks.length)selection.add(i);selected=selection.size?[...selection][selection.size-1]:-1;}
function refreshSelection(){lockFields();groupFields();}
$('activeGroup').onchange=()=>{if(busy)return;project.activeGroup=$('activeGroup').value;if(allGroupsSelected||!$('multiSelect').checked)setSelection(activeIndices());refreshSelection();};
$('newGroup').onclick=()=>{if(busy)return;checkpoint();const id=groupId();let n=project.groups.length+1;while(project.groups.some(g=>g.name==='Group '+n))n++;project.groups.push({id,name:'Group '+n,settings:{inflation:.8}});project.activeGroup=id;setSelection([]);refreshSelection();};
$('groupName').onchange=()=>{if(busy||groupEditTargets().batch)return;const name=$('groupName').value.trim().slice(0,80);if(!name){$('groupName').value=activeGroup().name;return;}if(name!==activeGroup().name){checkpoint();activeGroup().name=name;refreshSelection();}};
$('removeGroup').onclick=()=>{if(busy||groupEditTargets().batch||!activeGroup())return;checkpoint();const id=project.activeGroup;for(const l of project.locks)if(l.group===id)delete l.group;project.groups=project.groups.filter(g=>g.id!==id);normalizeGroups();rebuild();refreshSelection();status('Group removed; its locks are kept.');};
$('selectActiveGroup').onclick=()=>{setSelection(activeIndices());refreshSelection();};
$('groupSelection').onclick=()=>{if(busy||!selection.size)return;checkpoint();for(const i of selection)project.locks[i].group=project.activeGroup;allGroupsSelected=false;rebuild();refreshSelection();};
$('ungroupSelection').onclick=()=>{if(busy||!selection.size)return;checkpoint();for(const i of selection)delete project.locks[i].group;allGroupsSelected=false;rebuild();refreshSelection();};
$('selectAll').onclick=$('selectAllGroups').onclick=()=>{if(busy)return;setSelection(project.locks.map((_,i)=>i),true);refreshSelection();};
$('deselectAll').onclick=()=>{setSelection([]);refreshSelection();};
function lockFields(){
  setSelection([...selection],allGroupsSelected);const list=$('lockIndex');list.replaceChildren(new Option('Select a lock','-1'));
  const groupNames=new Map(project.groups.map(g=>[g.id,g.name]));
  project.locks.forEach((l,i)=>list.append(new Option((selection.has(i)?'✓ ':'')+(i+1)+' · '+(project.palette.find(s=>s.id===l.sprite)?.name||l.sprite)+(l.group?' · '+(groupNames.get(l.group)||'Group'):''),String(i))));
  list.value=String(selected);$('selectionCount').textContent=selection.size+' selected';
  const el=$('selectedFields');el.replaceChildren();const l=selection.size===1&&!groupEditTargets().batch?project.locks[selected]:null;
  if(l){
    const row=document.createElement('label'),s=document.createElement('select');row.append('Sprite',s);for(const p of project.palette)s.append(new Option(p.name,p.id));s.value=l.sprite;
    s.onchange=()=>{if(busy)return;checkpoint();l.sprite=s.value;rebuild();refreshSelection();};el.append(row);
    if(C.facesFor(project.slot).length>1){const row=document.createElement('label'),face=document.createElement('select');row.append('Surface',face);face.append(new Option('Front','1'),new Option('Back','-1'));face.value=String(C.faceFor(project.slot,l));face.onchange=()=>{if(busy)return;checkpoint();l.face=Number(face.value);rebuild();};el.append(row);}
    for(const [key,label,min,max,step] of [['x','Root X',-2,2,.01],['y','Root Y',-2,2,.01],['width','Width',.01,5,.01],['length','Length',.01,5,.01],['lift','Lift',-75,85,1],['flow','Flow',-180,180,1],['offset','Depth',0,3,.005],['rootU','Sprite anchor U',0,1,.01],['rootV','Sprite anchor V',0,1,.01]]){
      const value=l[key]??project.palette.find(s=>s.id===l.sprite)?.[key]??.5;
      number(el,label,value,min,max,step,v=>{if(busy)return;checkpoint();l[key]=v;rebuild();groupFields();});
    }
    const f=document.createElement('input');f.type='checkbox';f.checked=l.flip;f.onchange=()=>{if(busy)return;checkpoint();l.flip=f.checked;rebuild();};const label=document.createElement('label');label.append('Mirror sprite',f);el.append(label);
  }else if(selection.size>1){const note=document.createElement('small');note.textContent=groupEditTargets().batch?'Selected groups can be adjusted together without merging. Ungrouped locks are selected for lock actions only.':'Move these locks into the active group to edit them together, or disable whole-group selection to edit one lock.';el.append(note);}
  buttons();updateOutline();
}
function select(i){
  if(i<0){if(!$('multiSelect').checked)setSelection([]);refreshSelection();return;}
  const l=project.locks[i];if(!l)return;
  if(l.group&&!$('multiSelect').checked)project.activeGroup=l.group;
  const indices=$('selectGroup').checked&&l.group?project.locks.flatMap((member,j)=>member.group===l.group?[j]:[]):[i];
  if($('multiSelect').checked){const next=new Set(selection),remove=indices.every(j=>next.has(j));for(const j of indices)remove?next.delete(j):next.add(j);setSelection(next);}
  else setSelection(indices);refreshSelection();
}
function updateOutline(){
  dispose(outline);outline=null;const segments=[],sprites=new Map(project.palette.map(s=>[s.id,s])),contexts=C.groupContexts(project);
  for(const i of selection){const l=project.locks[i],s=l&&sprites.get(l.sprite);if(!s)continue;const effective=C.effectiveGeometry(project.head,l,s,contexts.get(l.group));for(const v of C.lockOutline(project.head,effective.lock,s,project.slot,effective.shape,getShell))segments.push(v);}
  if(segments.length){const geo=new T.BufferGeometry();geo.setAttribute('position',new T.Float32BufferAttribute(segments,3));outline=new T.LineSegments(geo,new T.LineBasicMaterial({color:0x7edaff,depthTest:false}));outline.renderOrder=10;mount.add(outline);}
  schedule();
}
function getShell(id,res){return atlas?.shellSources?.get(id)?.get(res)??null;}
function rebuild(){
  if(!atlas||!rects)return;
  try{
    const g=C.mesh(project,rects,getShell);
    let next=null;
    if(g.indices.length){
      const geometry=new T.BufferGeometry();
      geometry.setAttribute('position',new T.Float32BufferAttribute(g.positions,3));geometry.setAttribute('uv',new T.Float32BufferAttribute(g.uvs,2));geometry.setIndex(g.indices);geometry.computeBoundingSphere();
      next=new T.Mesh(geometry,window.HobunjiSpritePngSurface.makeMaterial(T,atlas.texture,'hair_scale_body_A',{side:T.DoubleSide,alphaTest:.5,transparent:false}));
      next.userData.triangleLocks=Uint16Array.from(g.triangleLocks);
    }
    dispose(hair);hair=next;if(hair)mount.add(hair);
    $('diag').textContent=project.locks.length+' locks · '+g.inflated+' inflated · '+(g.indices.length/3).toLocaleString()+' triangles · '+project.palette.length+' sprite types\nAtlas '+atlas.canvas.width+' × '+atlas.canvas.height+' · '+(hair?1:0)+' hair draw call (preview)';
    if(g.flatFallbacks)$('diag').textContent+='\n'+g.flatFallbacks+' locks could not resolve an opaque silhouette; displayed flat.';
    const tint=activeProfile&&window.bodySpriteTintForColor?.(activeProfile.bodyColors?.A,activeProfile.fighter?.speciesId||'','A');
    $('diag').textContent+='\nTint: '+(tint?.mode==='shadeFill'?'native Body A shade-fill · RGB '+tint.rgb.join(', '):'no Body A tint available');updateOutline();
  }catch(err){dispose(hair);hair=null;dispose(outline);outline=null;$('diag').textContent='Mesh unavailable: '+err.message;status(err.message,true);schedule();}
}
async function refreshAtlas(){setBusy(true);try{const entries=project.palette.slice(),size=256,pad=3,cols=Math.ceil(Math.sqrt(entries.length)),rows=Math.ceil(entries.length/cols),c=canvas(cols*size,rows*size),ctx=c.getContext('2d'),next=Object.create(null);const images=await Promise.all(entries.map(s=>decode(s.image)));for(let i=0;i<entries.length;i++){const x=(i%cols)*size+pad,y=Math.floor(i/cols)*size+pad,w=size-2*pad;ctx.drawImage(images[i],x,y,w,w);next[entries[i].id]=[x/c.width,y/c.height,(x+w)/c.width,(y+w)/c.height];}const preview=canvas(c.width,c.height),px=preview.getContext('2d'),previews=Object.create(null),surfaceApi=window.HobunjiSpritePngSurface;for(let i=0;i<entries.length;i++){const sprite=entries[i],im=images[i],x=(i%cols)*size+pad,y=Math.floor(i/cols)*size+pad,w=size-2*pad;const tinted=activeProfile?.bodyColors?.A&&window.getBodyTintedCanvas?window.getBodyTintedCanvas(im,spriteKey(sprite),activeProfile.bodyColors.A,activeProfile.fighter?.speciesId||'', 'A'):im;px.drawImage(tinted,x,y,w,w);const thumb=canvas(64,64);thumb.getContext('2d').drawImage(tinted,0,0,64,64);previews[sprite.id]=thumb.toDataURL('image/png');}if(!surfaceApi?.makeCanvasTexture)throw Error('Native sprite texture API unavailable.');const texture=surfaceApi.makeCanvasTexture(T,preview,'hair_scale_body_A_atlas');const old=atlas,shellSources=new Map();for(let i=0;i<entries.length;i++){const sprite=entries[i],prior=old?.shellSources?.get(sprite.id);if(prior?.image===sprite.image){shellSources.set(sprite.id,prior);continue;}const im=images[i],ratio=Math.min(1,128/Math.max(im.naturalWidth,im.naturalHeight)),source=canvas(Math.max(1,Math.round(im.naturalWidth*ratio)),Math.max(1,Math.round(im.naturalHeight*ratio))),sx=source.getContext('2d');sx.drawImage(im,0,0,source.width,source.height);shellSources.set(sprite.id,{image:sprite.image,get:Shell.cache(sx.getImageData(0,0,source.width,source.height))});}atlas={canvas:c,texture,previews,shellSources,pixels:ctx.getImageData(0,0,c.width,c.height)};rects=next;rebuild();old?.texture.dispose();paletteFields();refreshSelection();status('Ready.');}catch(e){status('Atlas failed: '+e.message,true);}finally{setBusy(false);}}
async function restore(p){const old=project;project=p;project.masks||={};normalizeGroups();setSelection([]);$('name').value=p.name;$('slot').value=p.slot;syncPaintFace();if(painting())faceView(paintFace);headFields();updateScalp();if(avatar&&old.slot!==p.slot){await loadAvatar(false);return;}const sameImages=old.palette.length===p.palette.length&&old.palette.every((sprite,i)=>sprite.id===p.palette[i].id&&sprite.image===p.palette[i].image);if(!atlas||!sameImages)await refreshAtlas();else{rebuild();paletteFields();refreshSelection();}}
function generate(replace){if(busy)return;try{finishStroke();if(!headFit)throw Error('Load an avatar before generating.');const g=activeGroup(),members=replace?[]:activeMembers(),n=C.MASK_SIZE;let min=Infinity,max=-Infinity;for(const l of members){min=Math.min(min,l.y);max=Math.max(max,l.y);}for(const face of C.facesFor(project.slot)){const mask=project.masks?.[face],alpha=opaque[face];if(!mask||!alpha)continue;for(let i=0;i<mask.length;i++)if(mask[i]==='1'&&alpha[i]){const y=((.5-(Math.floor(i/n)+.5)/n)*headFit.height-project.head.center[1])/project.head.height;min=Math.min(min,y);max=Math.max(max,y);}}const generatedSettings={...settings};for(const key of ['width','length','lift','flow','offset','jitter'])generatedSettings[key]=g.settings?.[key]??settings[key];const locks=C.generatePainted(project.head,headFit,generatedSettings,project.palette,project.slot,project.masks,opaque,y=>C.jitterAtHeight(generatedSettings,g.gradients?.jitter,y,min,max));if(!locks.length)throw Error('Paint a patch on the allowed head surface first.');if(!replace&&project.locks.length+locks.length>C.LIMIT)throw Error('Too many locks.');checkpoint();const grouped=locks.map(l=>({...l,group:project.activeGroup,...(g.settings?.rootU!=null?{rootU:g.settings.rootU}:{}),...(g.settings?.rootV!=null?{rootV:g.settings.rootV}:{})}));project.locks=replace?grouped:project.locks.concat(grouped);setSelection(activeIndices());rebuild();refreshSelection();status('Generated '+locks.length+' locks from painted head patches.');}catch(e){status(e.message,true);}}
$('append').onclick=()=>generate(false);$('replace').onclick=()=>generate(true);
$('lockIndex').onchange=()=>select(Number($('lockIndex').value));
$('duplicate').onclick=()=>{if(busy||!selection.size||project.locks.length+selection.size>C.LIMIT)return;checkpoint();const start=project.locks.length;for(const i of selection){const l=copy(project.locks[i]);l.x=C.clamp(l.x+(l.twin?-.06:.06),-2,2);project.locks.push(l);}setSelection(Array.from({length:project.locks.length-start},(_,i)=>start+i));rebuild();refreshSelection();};
function removeLocks(indices){if(busy||!indices.size)return;checkpoint();project.locks=project.locks.filter((_,i)=>!indices.has(i));setSelection([]);rebuild();refreshSelection();}
function removeLock(i){if(i>=0)removeLocks(new Set([i]));}
$('delete').onclick=()=>removeLocks(selection);$('clear').onclick=()=>{if(busy||!project.locks.length)return;checkpoint();project.locks=[];setSelection([]);rebuild();refreshSelection();};
$('undo').onclick=()=>{if(busy||!history.length)return;future.push(copy(project));void restore(history.pop());};
$('redo').onclick=()=>{if(busy||!future.length)return;history.push(copy(project));void restore(future.pop());};
$('slot').onchange=()=>{if(busy)return;finishStroke();checkpoint();const oldSlot=project.slot;project.slot=$('slot').value;for(const l of [...project.locks,...(project.stampTemplate||[])]){const oldFace=C.faceFor(oldSlot,l);l.face=C.facesFor(project.slot).includes(oldFace)?oldFace:C.slots[project.slot];}syncPaintFace(C.slots[project.slot]);if(painting())faceView(paintFace);if(avatar)void loadAvatar(false);else{rebuild();refreshSelection();}};
$('name').onchange=()=>{if(busy)return;checkpoint();project.name=$('name').value.slice(0,120);};
$('save').onclick=()=>{try{C.validate(project);download(new Blob([JSON.stringify({...project,generator:{...settings}},null,2)],{type:'application/json'}),filename()+'.json');}catch(e){status(e.message,true);}};
$('load').onclick=()=>$('projectFile').click();
$('projectFile').onchange=async e=>{const file=e.target.files[0];e.target.value='';if(!file||busy)return;setBusy(true);try{if(file.size>48e6)throw Error('Project too large.');const p=C.validate(JSON.parse(await file.text()));await Promise.all(p.palette.map(s=>decode(s.image)));checkpoint();const saved=p.generator;if(saved&&typeof saved==='object'){for(const [key,,min,max] of fieldDefs)if(typeof saved[key]==='number'&&Number.isFinite(saved[key]))settings[key]=C.clamp(saved[key],min,max);patchFields();}await restore(p);}catch(err){status('Import failed: '+err.message,true);}finally{setBusy(false);}};
function readPNG(file){return new Promise((resolve,reject)=>{if(!file||file.size>12e6){reject(Error('PNG must be under 12 MB.'));return;}const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(Error('File read failed'));r.readAsDataURL(file);});}
$('pngFiles').onchange=async e=>{const files=[...e.target.files];e.target.value='';if(!files.length||busy)return;setBusy(true);try{if(project.palette.length+files.length>32)throw Error('Maximum 32 sprites.');const entries=[];for(const file of files){const im=await decode(await readPNG(file)),ratio=Math.min(1,512/Math.max(im.width,im.height)),c=canvas(Math.max(1,Math.round(im.width*ratio)),Math.max(1,Math.round(im.height*ratio)));c.getContext('2d').drawImage(im,0,0,c.width,c.height);entries.push({id:'sprite-'+(crypto.randomUUID?.()||Date.now()+'-'+entries.length),name:file.name.replace(/\.png$/i,''),weight:50,rootU:.5,rootV:.1,image:c.toDataURL('image/png')});}checkpoint();project.palette.push(...entries);await refreshAtlas();}catch(err){status(err.message,true);}finally{setBusy(false);}};
function setMode(m){
  finishStroke();if((m==='paintPatch'||m==='erasePatch')&&!headFit){status('Load an avatar to paint.',true);return;}
  mode=m;for(const k of ['orbit','stamp','erase','paintPatch','erasePatch'])$(k).classList.toggle('active',k===m);
  if(painting()){faceView(paintFace);$('showPatch').checked=true;}
  $('hint').textContent=m==='orbit'?'Drag to orbit · click a lock to select · wheel to zoom':m==='stamp'?'Click the opaque head to stamp into the active group · mirror toggle adds a flipped twin.':m==='erase'?'Click a visible lock to erase it.':m==='paintPatch'?'Brush across the opaque head · mirrored painting by default.':'Brush across the patch to erase its placement area.';
  schedule();
}
for(const k of ['orbit','stamp','erase','paintPatch','erasePatch'])$(k).onclick=()=>setMode(k);
for(const [k,y,p] of [['front',0,0],['back',Math.PI,0],['side',Math.PI/2,0],['top',0,Math.PI/2]])$(k).onclick=()=>{
  const face=k==='front'?1:k==='back'?-1:0;
  if(face&&C.facesFor(project.slot).includes(face))syncPaintFace(face);
  else if(painting())setMode('orbit');
  yaw=y;pitch=p;schedule();
};
function changeZoom(f){zoom=C.clamp(zoom*f,.4,20);schedule();}
$('zoomIn').onclick=()=>changeZoom(.85);$('zoomOut').onclick=()=>changeZoom(1.18);
$('showScalp').onchange=updateScalp;$('showRef').onchange=updateScalp;
function hitAt(e){const r=renderer.domElement.getBoundingClientRect();pointer.set((e.clientX-r.left)/r.width*2-1,1-(e.clientY-r.top)/r.height*2);root.rotation.set(pitch,yaw,0);root.updateMatrixWorld(true);ray.setFromCamera(pointer,camera);}
function lockHit(){if(!hair)return -1;let scalpDistance=surface.visible?(ray.intersectObject(surface,false)[0]?.distance??Infinity):Infinity;
  // A lock on the far face is selectable only where the native opaque head does not obscure it.
  if(avatar&&headFit&&$('showRef').checked){
    const face=facing(1)?1:facing(-1)?-1:0,alpha=opaque[face];
    if(alpha){const plane=new T.Plane(new T.Vector3(0,0,1),0).applyMatrix4(mount.matrixWorld),world=ray.ray.intersectPlane(plane,new T.Vector3());
      if(world){const local=mount.worldToLocal(world.clone()),n=C.MASK_SIZE,x=Math.floor((local.x/headFit.width+.5)*n),y=Math.floor((.5-local.y/headFit.height)*n);
        if(x>=0&&x<n&&y>=0&&y<n&&alpha[y*n+x])scalpDistance=Math.min(scalpDistance,ray.ray.origin.distanceTo(world));
      }
    }
  }
  for(const hit of ray.intersectObject(hair,false)){if(hit.distance>scalpDistance+1e-5)break;const {width,height,data}=atlas.pixels,x=C.clamp(Math.floor(hit.uv.x*width),0,width-1),y=C.clamp(Math.floor((1-hit.uv.y)*height),0,height-1);if(data[(y*width+x)*4+3]>=128)return hair.userData.triangleLocks[hit.faceIndex]??-1;}return -1;}
const view=renderer.domElement;
view.addEventListener('pointerdown',e=>{
  if(busy||e.button!==0||drag)return;
  drag={x:e.clientX,y:e.clientY,yaw,pitch,id:e.pointerId,moved:false};view.setPointerCapture(e.pointerId);
  if(painting()&&headFit&&opaque[paintFace]&&facing(paintFace)){
    const previous=project.masks?.[paintFace]||C.emptyMask();
    stroke={face:paintFace,previous,mask:C.decodeMask(previous),last:null,radius:Number($('brush').value)/100,mirror:$('symmetry').checked,erase:mode==='erasePatch'};
    paintAt(e);
  }
});
view.addEventListener('pointermove',e=>{
  if(!drag||drag.id!==e.pointerId)return;
  if(stroke){paintAt(e);return;}
  const dx=e.clientX-drag.x,dy=e.clientY-drag.y;if(Math.hypot(dx,dy)>5)drag.moved=true;
  if(drag.moved&&mode==='orbit'){yaw=drag.yaw+dx*.009;pitch=C.clamp(drag.pitch+dy*.009,-Math.PI/2,Math.PI/2);schedule();}
});
view.addEventListener('pointercancel',e=>{if(drag?.id===e.pointerId){finishStroke();drag=null;}});
view.addEventListener('lostpointercapture',e=>{if(drag?.id===e.pointerId){finishStroke();drag=null;}});
view.addEventListener('pointerup',e=>{
  if(!drag||drag.id!==e.pointerId)return;
  const moved=drag.moved;drag=null;
  if(stroke){paintAt(e);finishStroke();return;}if(painting()||moved||busy)return;
  hitAt(e);if(mode==='orbit'){select(lockHit());return;}if(mode==='erase'){removeLock(lockHit());return;}
  if(!headFit||!facing(paintFace)||!opaque[paintFace]){status('Face the allowed head surface to stamp.',true);return;}
  if(project.locks.length>=C.LIMIT){status('Lock limit reached.',true);return;}
  const point=pointOnHead(e),n=C.MASK_SIZE;if(!point)return;
  const x=Math.floor((point.x/headFit.width+.5)*n),y=Math.floor((.5-point.y/headFit.height)*n);
  if(x<0||x>=n||y<0||y>=n||!opaque[paintFace][y*n+x])return;
  const coords=C.surfaceCoordinates(project.head,point.toArray());
  try{
    const g=activeGroup(),members=activeMembers(),stampSettings={...settings};
    for(const key of ['width','length','lift','flow','offset','jitter'])stampSettings[key]=g.settings?.[key]??groupSetting(g,members,key);
    const low=Math.min(coords.y,...members.map(l=>l.y)),high=Math.max(coords.y,...members.map(l=>l.y));
    const variedSettings=C.jitterAtHeight(stampSettings,g.gradients?.jitter,coords.y,low,high);
    const locks=C.makeStamp({head:project.head,fit:headFit,settings:variedSettings,palette:project.palette,slot:project.slot,face:paintFace,x:coords.x,y:coords.y,symmetric:$('stampSymmetry').checked,seed:(settings.seed+stampCounter++)>>>0,group:g.id,opaque});
    for(const l of locks)for(const key of ['rootU','rootV'])if(g.settings?.[key]!=null)l[key]=g.settings[key];
    if(project.locks.length+locks.length>C.LIMIT)throw Error('Lock limit reached.');
    checkpoint();g.settings||={};for(const key of ['width','length','lift','flow','offset','jitter'])g.settings[key]??=stampSettings[key];project.locks.push(...locks);setSelection(activeIndices());rebuild();refreshSelection();
    status('Stamped '+locks.length+' lock'+(locks.length===1?'':'s')+' into '+g.name+'.');
  }catch(err){status(err.message,true);}
});
view.addEventListener('wheel',e=>{e.preventDefault();changeZoom(Math.exp(C.clamp(e.deltaY,-200,200)*.002));},{passive:false});
const docs=new URL('../../',location.href);
function scanHead(c){const data=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let x0=c.width,y0=c.height,x1=-1,y1=-1;for(let y=0;y<c.height;y++)for(let x=0;x<c.width;x++)if(data[(y*c.width+x)*4+3]>12){x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);}if(x1<0)throw Error('Avatar head has no opaque pixels.');return {x0,y0,x1,y1};}
function alphaMask(c,bounds,mirror=false){const n=C.MASK_SIZE,mask=new Uint8Array(n*n),data=c.getContext('2d').getImageData(0,0,c.width,c.height).data,cutoff=Math.ceil((window.HobunjiSpritePngSurface?.maskAlphaTest?.()??.35)*255);for(let y=0;y<n;y++)for(let x=0;x<n;x++){const px=Math.min(c.width-1,Math.floor(bounds.x0+(x+.5)/n*(bounds.x1-bounds.x0+1))),py=Math.min(c.height-1,Math.floor(bounds.y0+(y+.5)/n*(bounds.y1-bounds.y0+1))),sourceX=mirror?c.width-1-px:px;mask[y*n+x]=data[(py*c.width+sourceX)*4+3]>=cutoff?1:0;}return mask;}
function syncNpc(){const record=npcRecords.find(n=>n.id===$('npc').value);$('species').disabled=$('gender').disabled=!!record;if(record){$('species').value=record.appearance?.speciesId||'mao-ao';$('gender').value=record.appearance?.gender||'male';}}
async function speciesList(){try{const [sr,nr]=await Promise.all([fetch(new URL('config/species/index.json',docs)),fetch(new URL('config/npcs/hobunji-starter-npc-database.json',docs))]);if(!sr.ok||!nr.ok)throw Error('HTTP '+sr.status+'/'+nr.status);const data=await sr.json(),db=await nr.json();$('species').replaceChildren();for(const item of data.entries||[])$('species').append(new Option(item.label||item.speciesId,item.speciesId));if(!$('species').options.length)throw Error('No species found');npcRecords=(db.npcs||db).filter(n=>n.id&&n.appearance?.speciesId);for(const n of npcRecords)$('npc').append(new Option(n.name||n.id,n.id));$('npc').value=npcRecords.some(n=>n.id==='garanki_gabu')?'garanki_gabu':'';if(!$('npc').value)$('species').value='mao-ao';syncNpc();await loadAvatar(true);}catch(e){status('Avatar initialization failed: '+e.message,true);}}
async function loadAvatar(fit=true){const gen=++referenceGeneration;setBusy(true);try{const api=window.NpcAvatarPreview, native=window.PNGPlaneAvatar;if(!api||!native||!window.getBodyTintedCanvas)throw Error('Native avatar or body tint API unavailable.');const speciesId=$('species').value,gender=$('gender').value,record=npcRecords.find(n=>n.id===$('npc').value);const npc=record||{name:'Hair scale reference',appearance:{speciesId,gender,randomSeed:'hair-scale-author'},equippedCosmetics:[],appliedDyes:{}};status('Building actual NPC portrait…');await api.ensurePortraitCosmetics({assetBase:new URL('assets/',docs).href,configBase:new URL('config/',docs).href});const profile=api.buildProfileFromNpcExport(npc);if(!profile)throw Error('Could not build avatar profile.');const none={id:'none',label:'None',tintSlot:null,layers:[]};profile[project.slot]=none;if($('hideHeadwear').checked)for(const k of ['hat','hood','mask'])profile[k]=none;const size=Number(window.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar?.previewPortraitCanvasSize)||200,front=canvas(size,size),back=canvas(size,size),head=canvas(size,size),rearHead=canvas(size,size),opts={seatId:'hair-scale-author',forceEyesOpen:true};await api.renderProfileToCanvas(front,profile,opts);await api.renderProfileToCanvas(back,profile,{...opts,portraitView:'behind'});await api.renderProfileToCanvas(head,profile,{...opts,onlyHeadSprite:true});await api.renderProfileToCanvas(rearHead,profile,{...opts,onlyHeadSprite:true,portraitView:'behind'});if(gen!==referenceGeneration)return;const bounds=scanHead(head),base=Number(window.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar?.worldModelWidth)||.9,model=native.buildSinglePlaneAvatarModel(T,front,{backCanvas:back,headCanvas:head,neckRig:true,profile,appearance:npc.appearance,npcRecord:npc,modelWidth:base,modelHeight:base,name:'HairScaleAvatar',userData:{source:'hair-scale-author',nonInteractive:true}});const rig=model.userData.neckRig;if(!rig?.headScaleJoint){native.disposeAvatarModel(model);throw Error('Native head scale joint unavailable.');}
const mw=model.userData.portraitModelWidth,mh=model.userData.portraitModelHeight,centerX=((bounds.x0+bounds.x1+1)/2/size-.5)*mw,centerY=(.5-(bounds.y0+bounds.y1+1)/2/size)*mh;const width=(bounds.x1-bounds.x0+1)/size*mw,height=(bounds.y1-bounds.y0+1)/size*mh;headFit={width,height};opaque={1:alphaMask(head,bounds),[-1]:alphaMask(rearHead,bounds,true)};patchDirty=true;mount.removeFromParent();if(avatar){avatar.removeFromParent();native.disposeAvatarModel(avatar);}avatar=model;activeProfile=profile;root.add(model);rig.headScaleJoint.add(mount);const mirror=native.getPortraitsFlipped?.()?-1:1;mount.scale.set(mirror,1,1);mount.position.set(centerX*mirror-rig.neckLocal.x,centerY-rig.neckLocal.y,0);root.updateMatrixWorld(true);const world=mount.getWorldPosition(new T.Vector3()),local=root.worldToLocal(world);model.position.sub(local);if(fit){project.head.width=width;project.head.height=height;project.head.center=[0,0,0];zoom=Math.max(1.05,mh*2.0);headFields();}updateScalp();await refreshAtlas();status((npc.name||speciesId)+' · '+project.slot+' · Body color A applied.');}catch(e){if(gen===referenceGeneration)status('Avatar failed: '+e.message,true);}finally{if(gen===referenceGeneration)setBusy(false);}}
$('reference').onclick=()=>void loadAvatar(true);
$('npc').onchange=()=>{syncNpc();void loadAvatar(true);};
$('species').onchange=$('gender').onchange=()=>void loadAvatar(true);
$('hideHeadwear').onchange=()=>void loadAvatar(false);
function makeGLB(){const data=C.mesh(project,rects,getShell);if(!data.indices.length)throw Error('Add locks before exporting.');const pos=new Float32Array(data.positions),uv=new Float32Array(data.uvs),idx=data.positions.length/3>65536?new Uint32Array(data.indices):new Uint16Array(data.indices);for(let i=1;i<uv.length;i+=2)uv[i]=1-uv[i]; // glTF UV origin is top left.
const png=Uint8Array.from(atob(atlas.canvas.toDataURL('image/png').split(',')[1]),c=>c.charCodeAt(0)), align=n=>(n+3)&~3;
const chunks=[new Uint8Array(pos.buffer),new Uint8Array(uv.buffer),new Uint8Array(idx.buffer),png],views=[];let length=0;for(const chunk of chunks){views.push({buffer:0,byteOffset:length,byteLength:chunk.length});length+=align(chunk.length);}views[0].target=34962;views[1].target=34962;views[2].target=34963;
const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];for(let i=0;i<pos.length;i++){const a=i%3;min[a]=Math.min(min[a],pos[i]);max[a]=Math.max(max[a],pos[i]);}
const gltf={asset:{version:'2.0',generator:'Hobunji Hair Scale Author'},extensionsUsed:['KHR_materials_unlit'],scene:0,scenes:[{nodes:[0]}],nodes:[{name:project.name,mesh:0,extras:{hairSlot:project.slot,headBounds:{width:project.head.width,height:project.head.height,center:project.head.center},coordinateSpace:'head-bounds-centered-unflipped',tintSlot:'A'}}],meshes:[{primitives:[{attributes:{POSITION:0,TEXCOORD_0:1},indices:2,material:0}]}],materials:[{name:'Hair scales',doubleSided:true,alphaMode:'MASK',alphaCutoff:.5,pbrMetallicRoughness:{baseColorTexture:{index:0},metallicFactor:0,roughnessFactor:1},extensions:{KHR_materials_unlit:{}}}],textures:[{sampler:0,source:0}],samplers:[{magFilter:9729,minFilter:9729,wrapS:33071,wrapT:33071}],images:[{bufferView:3,mimeType:'image/png'}],buffers:[{byteLength:length}],bufferViews:views,accessors:[{bufferView:0,componentType:5126,count:pos.length/3,type:'VEC3',min,max},{bufferView:1,componentType:5126,count:uv.length/2,type:'VEC2'},{bufferView:2,componentType:idx.BYTES_PER_ELEMENT===4?5125:5123,count:idx.length,type:'SCALAR'}]};
const json=new TextEncoder().encode(JSON.stringify(gltf)),jl=align(json.length),out=new Uint8Array(12+8+jl+8+length),dv=new DataView(out.buffer);dv.setUint32(0,0x46546c67,true);dv.setUint32(4,2,true);dv.setUint32(8,out.length,true);dv.setUint32(12,jl,true);dv.setUint32(16,0x4e4f534a,true);out.fill(32,20,20+jl);out.set(json,20);const offset=20+jl;dv.setUint32(offset,length,true);dv.setUint32(offset+4,0x004e4942,true);chunks.forEach((chunk,i)=>out.set(chunk,offset+8+views[i].byteOffset));return new Blob([out],{type:'model/gltf-binary'});}
$('export').onclick=()=>{try{C.validate(project);download(makeGLB(),filename()+'.glb');status('Exported one mesh with '+project.locks.length+' authored locks.');}catch(e){status(e.message,true);}};
patchFields();headFields();updateScalp();syncPaintFace();groupFields();setBusy(true);void (async()=>{try{project.palette=await loadDefaultPalette();await refreshAtlas();await speciesList();}catch(e){status('Default lock sprites failed to load: '+e.message,true);setBusy(false);}})();
})();
