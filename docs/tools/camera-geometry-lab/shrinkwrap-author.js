// Camera geometry lab: author the portrait shrinkwrap spheres (js/portrait-shrinkwrap.js).
//
// Shares the view selection and camera lock of the shoulder view offsets panel
// (shoulder-offset-author.js): pick a view in either grid, then drag the wireframe
// sphere in the viewport or use the sliders. Each view key holds one sphere per
// side; between keys the game blends centre, radius and strength. Views with no
// sphere of their own use the profile's base sphere (if any), else fade it out.
(function(global){
  'use strict';
  const DRAFT_STORE='hobunji_portrait_shrinkwrap_draft_v1';
  const COLS=[['Front',0],['+90°',90],['Back',180],['−90°',270]];
  const ROWS=[['Above',60],['Level',0],['Below',-60]];
  const ROW_INDEX={60:2,0:1,'-60':0};
  const VIEW_NAMES=k=>['Below','Level','Above'][Math.floor(k/4)]+' · '+['front','+90° side','back','−90° side'][k%4];
  const COLORS={left:0x35d7ff,right:0xff9a3c};
  const NEW_SPHERE=Object.freeze({c:[.26,-.02,-.1],r:.13,w:1}); // Roughly a shoulder ball behind the card; drag it into place.
  const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));

  function mount({THREE,three,host,renderer,scene,camera,views}){
    const M=global.HobunjiPortraitShrinkwrap,W=global.HobunjiPortraitTorsoWrap;
    if(!host||!M||!W)return null;
    const el=id=>host.querySelector('#'+id);
    const slider=(id,label,min,max,step,title)=>'<label title="'+title+'">'+label+'<input id="'+id+'" type="range" min="'+min+'" max="'+max+'" step="'+step+'" value="0"><output id="'+id+'Out"></output></label>';
    host.innerHTML='<h2>Shrinkwrap spheres</h2>'+
      '<div class="small">An invisible sphere per shoulder, keyed per view like the offsets above (the two panels share the picked view and side). '+
      'Portrait vertices under the sphere are pulled onto its camera-facing surface; nearby ones partway, fading out over <b>Falloff</b>. '+
      'Depth only: straight on, the art never moves. Units are fractions of portrait height: <b>Out</b> from the centre line, <b>Up</b> from the shoulder line, <b>Forward</b> the way the character faces.</div>'+
      '<div class="small" id="swProfile"></div>'+
      '<div class="svo-grid" id="swGrid"></div>'+
      '<div class="small" id="swEditing"></div>'+
      '<div class="lab-row"><button id="swAdd" type="button">Add sphere at this view</button><button id="swRemove" type="button">Remove this view\'s sphere</button>'+
        '<label title="The right side reuses the left side\'s spheres, mirrored."><input type="checkbox" id="swMirror" checked> Mirror right from left</label></div>'+
      '<div class="lab-grid">'+
        slider('swOut','Out',-.6,.6,.005,'Away from the portrait centre line (each side its own way).')+
        slider('swUp','Up',-.6,.6,.005,'From the shoulder line.')+
        slider('swForward','Forward',-.6,.6,.005,'Along the facing direction (negative: behind the card).')+
        slider('swRadius','Radius',.01,.4,.005,'Sphere radius.')+
        slider('swStrength','Strength',0,1,.01,'0 switches the sphere off at this view.')+
        slider('swFalloff','Falloff (profile)',.005,.3,.005,'How far outside the sphere its pull fades to nothing. One value per profile.')+
      '</div>'+
      '<div class="lab-row"><button id="swBase" type="button" title="Views with no sphere of their own use the base sphere.">Use as base for unkeyed views</button><button id="swClearBase" type="button">Clear base</button>'+
        '<button id="swCopyRow" type="button">Copy to this elevation</button><button id="swCopyAll" type="button">Copy to all views</button><button id="swClear" type="button">Clear profile</button></div>'+
      '<div class="lab-row"><label><input type="checkbox" id="swShow" checked> Show spheres</label><label title="Compare without the spheres, without losing them."><input type="checkbox" id="swBypass"> Bypass spheres (A/B)</label></div>'+
      '<div class="lab-row"><button id="swSave" type="button" title="Saves to this browser\'s local database. Set Database Source to Local on the save-select screen to play with it.">Use in game (local database)</button>'+
        '<button id="swDownload" type="button">Download JSON</button><button id="swImport" type="button">Import JSON</button><button id="swRevert" type="button">Revert to repo file</button>'+
        '<input id="swFile" type="file" accept=".json,application/json" hidden></div>'+
      '<pre id="swStatus" role="status" aria-live="off"></pre>';

    // ---- Draft data ----
    let data=null;
    const saved=(()=>{try{return JSON.parse(localStorage.getItem(DRAFT_STORE)||'null');}catch{return null;}})();
    function commit(message){
      M.setDraft(data);
      try{localStorage.setItem(DRAFT_STORE,JSON.stringify(data));}catch(_){}
      if(message)note(message);
      refreshAll();
    }
    function startFrom(raw){data=M.normalizeConfig(raw);commit();}
    if(saved)data=M.normalizeConfig(saved); // Committed (draft applied + panel refreshed) once the whole panel is built, at the end of mount().
    else{data=M.normalizeConfig(M.getConfig());M.ready.then(cfg=>{if(!localStorage.getItem(DRAFT_STORE))startFrom(cfg);});}

    const avatar=()=>three.avatarModel;
    const plane=()=>avatar()?.userData?.neckRig?.skinnedPlane||global.PNGPlaneAvatar?.portraitFaceMeshes?.(avatar())?.[0]||null;
    const key=()=>views?.getKey?.()??4;
    const side=()=>views?.getSide?.()||'left';
    function profileId(){const d=avatar()?.userData;return d?M.profileKey(d.speciesId,d.gender).exact:null;}
    function profile(create){
      const id=profileId();if(!id)return null;
      let p=data.profiles[id];
      if(!p&&create){p=data.profiles[id]={mirror:el('swMirror').checked,falloff:.06,left:{}};if(!p.mirror)p.right={};}
      return p||null;
    }
    function slot(s=side(),k=key()){
      const p=profile(false);
      if(s==='right'&&(p?p.mirror:el('swMirror').checked))return {side:'left',key:M.mirrorKey(k)};
      return {side:s,key:k};
    }
    function ownSphere(s=side(),k=key()){const p=profile(false),at=slot(s,k);return p?.[at.side]?.[at.key]||null;}
    // What this view shows now: its own sphere, else the base, else null.
    function effectiveSphere(s=side(),k=key()){return ownSphere(s,k)||profile(false)?.base||null;}
    const copy=sphere=>({c:sphere.c.slice(),r:sphere.r,w:sphere.w});
    function writeSphere(sphere,s=side(),k=key()){
      const p=profile(true);if(!p)return;
      const at=slot(s,k);p[at.side]||(p[at.side]={});
      if(sphere)p[at.side][at.key]={c:sphere.c.map(n=>clamp(Math.round(n*10000)/10000,-1,1)),r:clamp(Math.round(sphere.r*10000)/10000,.005,.6),w:clamp(sphere.w,0,1)};
      else delete p[at.side][at.key];
    }
    // Slider/drag edits on a view without its own sphere start from what it shows (base or the default).
    function editable(){return copy(ownSphere()||effectiveSphere()||NEW_SPHERE);}

    // ---- Grid (clicks pick the shared view) ----
    const grid=el('swGrid');
    grid.innerHTML='<span></span>'+COLS.map(([label])=>'<span class="svo-head">'+label+'</span>').join('')+
      ROWS.map(([label,pitch])=>'<span class="svo-head">'+label+'</span>'+
        COLS.map((_,c)=>{const k=ROW_INDEX[pitch]*4+c;return '<button type="button" class="svo-cell" data-key="'+k+'"><i class="l"></i><i class="r"></i></button>';}).join('')).join('');
    const cells=[...grid.querySelectorAll('.svo-cell')];
    for(const cell of cells)cell.addEventListener('click',()=>{views?.selectView?.(Number(cell.dataset.key));refreshAll();});

    // ---- Controls ----
    const axes=[['swOut',0],['swUp',1],['swForward',2]];
    for(const [id,i] of axes)el(id).addEventListener('input',()=>{const s=editable();s.c[i]=Number(el(id).value);writeSphere(s);commit();});
    el('swRadius').addEventListener('input',()=>{const s=editable();s.r=Number(el('swRadius').value);writeSphere(s);commit();});
    el('swStrength').addEventListener('input',()=>{const s=editable();s.w=Number(el('swStrength').value);writeSphere(s);commit();});
    el('swFalloff').addEventListener('input',()=>{const p=profile(true);if(!p)return;p.falloff=Number(el('swFalloff').value);commit();});
    el('swAdd').onclick=()=>{writeSphere(editable());commit('Sphere added at '+VIEW_NAMES(key())+'. Drag it in the viewport or use the sliders.');};
    el('swRemove').onclick=()=>{writeSphere(null);commit('Removed this view\'s sphere'+(profile(false)?.base?'; it now shows the base sphere.':'.'));};
    el('swMirror').addEventListener('change',()=>{
      const p=profile(true);if(!p)return;
      p.mirror=el('swMirror').checked;
      if(!p.mirror&&!p.right){p.right={};for(const [k,v] of Object.entries(p.left))p.right[M.mirrorKey(Number(k))]=copy(v);}
      commit(p.mirror?'Right side mirrors the left again.':'Right side unlinked: it starts as the mirror image.');
    });
    el('swBase').onclick=()=>{const s=effectiveSphere()||NEW_SPHERE,p=profile(true);if(!p)return;p.base=copy(s);commit('Base sphere set: views without their own sphere use it (both sides).');};
    el('swClearBase').onclick=()=>{const p=profile(false);if(p){delete p.base;commit('Base sphere cleared.');}};
    el('swCopyRow').onclick=()=>{const s=effectiveSphere();if(!s)return;const row=Math.floor(key()/4);for(let c=0;c<4;c++)writeSphere(copy(s),side(),row*4+c);commit('Copied to every view at this elevation.');};
    el('swCopyAll').onclick=()=>{const s=effectiveSphere();if(!s)return;for(let k=0;k<12;k++)writeSphere(copy(s),side(),k);commit('Copied to all 12 views.');};
    el('swClear').onclick=()=>{const id=profileId();if(id&&confirm('Clear all shrinkwrap spheres for '+id+'?')){delete data.profiles[id];commit('Profile cleared.');}};
    el('swBypass').addEventListener('change',()=>{M.setEnabled(!el('swBypass').checked);refreshAll();});
    el('swSave').onclick=()=>{
      const db=global.LocalDBOverrides;
      if(!db?.setOverride){note('Local database unavailable on this page.');return;}
      db.setOverride(M.CONFIG_ID,M.normalizeConfig(data));
      note('Saved to the local database. In the game: save-select screen → Database Source → Local.');
    };
    el('swDownload').onclick=()=>{
      const out={...M.normalizeConfig(data),note:'Portrait shrinkwrap spheres (js/portrait-shrinkwrap.js), authored in tools/camera-geometry-lab.'};
      const url=URL.createObjectURL(new Blob([JSON.stringify(out,null,2)+'\n'],{type:'application/json'}));
      const a=document.createElement('a');a.href=url;a.download='portrait-shrinkwrap.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
      note('Downloaded. Commit it as docs/config/portrait-shrinkwrap.json to ship it.');
    };
    el('swImport').onclick=()=>el('swFile').click();
    el('swFile').onchange=async()=>{
      try{const f=el('swFile').files[0];if(!f)return;if(f.size>1e6)throw Error('File too large');startFrom(JSON.parse(await f.text()));note('Imported.');}
      catch(e){note('Import failed: '+e.message);}finally{el('swFile').value='';}
    };
    el('swRevert').onclick=async()=>{
      if(!confirm('Discard the draft and reload docs/config/portrait-shrinkwrap.json?'))return;
      localStorage.removeItem(DRAFT_STORE);
      try{const r=await fetch(new URL('../../'+M.CONFIG_PATH,location.href));startFrom(r.ok?await r.json():null);note('Reverted to the repo file.');}
      catch(e){startFrom(null);note('Repo file unavailable; started empty.');}
    };

    // ---- Viewport gizmos (the blended sphere the portrait is wrapped to right now) ----
    const gizmos={};
    const group=new THREE.Group();group.name='ShrinkwrapSphereGizmos';scene.add(group);
    for(const s of ['left','right']){
      const mesh=new THREE.Mesh(new THREE.SphereGeometry(1,24,16),new THREE.MeshBasicMaterial({color:COLORS[s],wireframe:true,transparent:true,opacity:.35,depthTest:false,depthWrite:false}));
      mesh.renderOrder=9999;mesh.userData.side=s;group.add(mesh);
      gizmos[s]={mesh,local:new THREE.Vector3(),valid:false};
    }
    const v=new THREE.Vector3(),bind=new THREE.Vector3(),skinned=new THREE.Vector3(),camPos=new THREE.Vector3();
    // Bind-space point -> world, carried by the skin of the nearest portrait vertex (good enough for a gizmo).
    function bindToWorld(mesh,point,out){
      const pos=mesh.geometry?.attributes?.position;
      if(!pos){return out.copy(point).applyMatrix4(mesh.matrixWorld);}
      let best=0,bestD=Infinity;
      for(let i=0;i<pos.count;i++){const dx=pos.getX(i)-point.x,dy=pos.getY(i)-point.y,d=dx*dx+dy*dy;if(d<bestD){bestD=d;best=i;}}
      bind.fromBufferAttribute(pos,best);
      if(mesh.isSkinnedMesh&&typeof mesh.getVertexPosition==='function')mesh.getVertexPosition(best,skinned);else skinned.copy(bind);
      return out.copy(skinned).add(v.copy(point).sub(bind)).applyMatrix4(mesh.matrixWorld);
    }
    function updateGizmos(){
      const mesh=plane(),shape=mesh&&W.shapeOf(mesh);
      const spheres=shape&&el('swShow').checked?M.spheresFor(shape):null;
      group.visible=!!spheres;
      if(!spheres)return;
      const e=mesh.matrixWorld.elements,scale=Math.hypot(e[0],e[1],e[2]);
      ['left','right'].forEach((s,i)=>{
        const t=spheres.s[i],g=gizmos[s];
        g.valid=t[4]>0;g.mesh.visible=g.valid;
        if(!g.valid)return;
        g.local.set(t[0],t[1],t[2]);
        bindToWorld(mesh,g.local,g.mesh.position);
        g.mesh.scale.setScalar(Math.max(1e-4,t[3]*scale));
        g.mesh.material.opacity=(s===side()?.45:.2)*Math.max(.3,t[4]);
      });
    }

    // ---- Dragging a sphere ----
    const ray=new THREE.Raycaster(),ndc=new THREE.Vector2(),dragPlane=new THREE.Plane(),hit=new THREE.Vector3(),dir=new THREE.Vector3();
    let drag=null;
    const canvas=renderer.domElement;
    function pointer(e){const r=canvas.getBoundingClientRect();ndc.set((e.clientX-r.left)/r.width*2-1,-(e.clientY-r.top)/r.height*2+1);ray.setFromCamera(ndc,camera);}
    canvas.addEventListener('pointerdown',e=>{
      if(!group.visible)return;
      pointer(e);
      const hits=ray.intersectObjects(['left','right'].filter(s=>gizmos[s].valid).map(s=>gizmos[s].mesh),false);
      if(!hits.length)return;
      const s=hits.find(h=>h.object.userData.side===side())?.object.userData.side||hits[0].object.userData.side;
      e.stopImmediatePropagation();e.preventDefault();
      if(s!==side())views?.setSide?.(s);
      const w=views?.keyWeight?.()??1;
      if(w<.97){note('Pick a view in the grid first: the camera is between views ('+Math.round(w*100)+'% on the selected one), so a drag would not land where you put it.');return;}
      camera.getWorldDirection(dir);dragPlane.setFromNormalAndCoplanarPoint(dir,gizmos[s].mesh.position);
      if(!ray.ray.intersectPlane(dragPlane,hit))return;
      drag={side:s,start:hit.clone(),sphere:editable(),pointerId:e.pointerId};
      canvas.setPointerCapture(e.pointerId);
    },{capture:true});
    canvas.addEventListener('pointermove',e=>{
      if(!drag)return;
      e.stopImmediatePropagation();
      pointer(e);
      const mesh=plane(),shape=mesh&&W.shapeOf(mesh);
      if(!shape||!ray.ray.intersectPlane(dragPlane,hit))return;
      // World move -> portrait-local axes -> key units (fractions of height; Out signed per side).
      v.copy(hit).sub(drag.start);
      const e2=mesh.matrixWorld.elements,len2=(a,b,c)=>(a*a+b*b+c*c)||1;
      const lx=(v.x*e2[0]+v.y*e2[1]+v.z*e2[2])/len2(e2[0],e2[1],e2[2]);
      const ly=(v.x*e2[4]+v.y*e2[5]+v.z*e2[6])/len2(e2[4],e2[5],e2[6]);
      const lz=(v.x*e2[8]+v.y*e2[9]+v.z*e2[10])/len2(e2[8],e2[9],e2[10]);
      const H=shape.height,out=drag.side==='left'?1:-1,s=copy(drag.sphere);
      s.c[0]+=out*lx/H;s.c[1]+=ly/H;s.c[2]+=lz/H;
      writeSphere(s,drag.side);commit();
    },{capture:true});
    const endDrag=e=>{if(!drag)return;e.stopImmediatePropagation();if(canvas.hasPointerCapture?.(drag.pointerId))canvas.releasePointerCapture(drag.pointerId);drag=null;};
    canvas.addEventListener('pointerup',endDrag,{capture:true});canvas.addEventListener('pointercancel',endDrag,{capture:true});

    // ---- Status ----
    let message='',lastStatus=0;
    function note(text){message=text;lastStatus=0;}
    const fmt=n=>(n>=0?'+':'')+n.toFixed(3);
    function refreshAll(){
      const id=profileId(),p=profile(false);
      el('swProfile').textContent=id?'Profile: '+id+(p?'':' (no spheres yet)'):'Waiting for the character…';
      el('swMirror').checked=p?p.mirror:el('swMirror').checked;
      const own=ownSphere(),shown=effectiveSphere()||NEW_SPHERE;
      for(const [sid,i] of axes){el(sid).value=shown.c[i];el(sid+'Out').textContent=fmt(shown.c[i]);}
      el('swRadius').value=shown.r;el('swRadiusOut').textContent=shown.r.toFixed(3);
      el('swStrength').value=shown.w;el('swStrengthOut').textContent=shown.w.toFixed(2);
      const falloff=p?.falloff??.06;el('swFalloff').value=falloff;el('swFalloffOut').textContent=falloff.toFixed(3);
      el('swEditing').textContent='Editing '+side()+' · '+VIEW_NAMES(key())+': '+(own?'own sphere':effectiveSphere()?'shows the base sphere (an edit gives it its own)':'no sphere (an edit adds one)');
      for(const cell of cells){
        const k=Number(cell.dataset.key);
        cell.classList.toggle('selected',k===key());
        cell.querySelector('.l').classList.toggle('on',!!ownSphere('left',k));
        cell.querySelector('.r').classList.toggle('on',!!ownSphere('right',k));
      }
      lastStatus=0;
    }
    function updateStatus(now){
      if(now-lastStatus<200)return;lastStatus=now;
      const mesh=plane(),shape=mesh&&W.shapeOf(mesh),spheres=shape&&M.spheresFor(shape);
      const weights=views?.keyWeight?Math.round(views.keyWeight()*100)+'% on the picked view':'';
      const line=(s,i)=>{const t=spheres?.s[i];return s.toUpperCase()+': '+(t&&t[4]>0?'r '+(t[3]/shape.height).toFixed(3)+' · strength '+t[4].toFixed(2):'off');};
      const text=(M.isEnabled()?'':'BYPASSED · ')+(shape?'':'Portrait not wrapped yet · ')+weights+'\n'+line('left',0)+' · '+line('right',1)+
        '\nDrag a sphere in the screen plane: front/back views move Out + Up, side views Forward + Up.'+(message?'\n'+message:'');
      if(el('swStatus').textContent!==text)el('swStatus').textContent=text;
    }
    refreshAll();
    let last='';
    if(saved)commit(); // Deferred from above: refreshAll() reads state declared further down (a saved draft used to crash startup on a TDZ error).
    return {
      beforeDraw(now){
        const id=profileId()+'|'+key()+'|'+side();if(id!==last){last=id;refreshAll();}
        updateGizmos();updateStatus(now??performance.now());
      },
      getDraft:()=>M.normalizeConfig(data),
      setSphere(sphere,s,k){writeSphere(sphere?copy(M.normalizeConfig({profiles:{x:{left:{0:sphere}}}}).profiles.x.left[0]):null,s,k);commit();},
      setFalloff(n){const p=profile(true);if(p){p.falloff=n;commit();}},
      gizmos,
    };
  }
  global.HobunjiShrinkwrapAuthor={mount};
})(typeof window==='undefined'?globalThis:window);
