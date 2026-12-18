// Camera geometry lab: author the view-angle shoulder target offsets (js/shoulder-view-offsets.js).
//
// Workflow: click a view in the 3x4 grid (the camera locks to that view, even while
// the arm pose cycle swings or the stance turns the body), then drag the cyan (left)
// or orange (right) shoulder marker in the viewport, or use the Out / Up / Forward
// sliders. The edit goes into that one view key; between keys the game blends.
// Save to the local database to play it in the game, or download the JSON to commit
// as docs/config/shoulder-view-offsets.json.
(function(global){
  'use strict';
  const DRAFT_STORE='hobunji_shoulder_view_offsets_draft_v2'; // Unsaved authoring copy, so a reload never loses work.
  const COLS=[['Front',0],['+90° side',90],['Back',180],['−90° side',270]];
  const ROWS=[['Above',60],['Level',0],['Below',-60]]; // Displayed top to bottom; key row index is 2,1,0.
  const ROW_INDEX={60:2,0:1,'-60':0};
  const COLORS={left:0x35d7ff,right:0xff9a3c};
  const CSS={left:'#35d7ff',right:'#ff9a3c'};
  const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));
  const wrapDelta=d=>((d+540)%360)-180;

  function mount({THREE,three,host,renderer,scene,camera}){
    const M=global.HobunjiShoulderViewOffsets;
    if(!host||!M)return null;
    const el=id=>host.querySelector('#'+id);
    host.innerHTML='<h2>Shoulder view offsets</h2>'+
      '<div class="small">Move each shoulder target per view angle. Pick a view, then drag a shoulder marker in the viewport or use the sliders. '+
      'The game blends between views. Offsets are in the character\'s own frame, in fractions of portrait height: <b>Out</b> away from the body\'s centre, <b>Up</b>, <b>Forward</b> the way the character faces. The view only decides how much each key counts.</div>'+
      '<div class="small" id="svoProfile"></div>'+
      '<div class="svo-grid" id="svoGrid"></div>'+
      '<div class="lab-row"><span>Editing</span>'+
        '<label><input type="radio" name="svoSide" value="left" checked> <span style="color:'+CSS.left+'">● Left</span></label>'+
        '<label><input type="radio" name="svoSide" value="right"> <span style="color:'+CSS.right+'">● Right</span></label>'+
        '<label title="The right hand reuses the left hand\'s offsets, mirrored (its side views swapped)."><input type="checkbox" id="svoMirror" checked> Mirror right from left</label></div>'+
      '<div class="lab-grid">'+
        '<label>Out<input id="svoOut" type="range" min="-.25" max=".25" step=".001" value="0"><output id="svoOutOut"></output></label>'+
        '<label>Up<input id="svoUp" type="range" min="-.25" max=".25" step=".001" value="0"><output id="svoUpOut"></output></label>'+
        '<label>Forward<input id="svoForward" type="range" min="-.25" max=".25" step=".001" value="0"><output id="svoForwardOut"></output></label>'+
        '<label title="Compare with the offsets switched off, without losing them."><span><input type="checkbox" id="svoBypass"> Bypass offsets (A/B)</span></label>'+
      '</div>'+
      '<div class="lab-row"><button id="svoResetKey" type="button">Reset this view</button><button id="svoCopyRow" type="button">Copy to this elevation</button>'+
        '<button id="svoCopyAll" type="button">Copy to all views</button><button id="svoClear" type="button">Clear profile</button></div>'+
      '<div class="lab-row"><label><input type="checkbox" id="svoMarkers" checked> Show shoulder markers</label><label><input type="checkbox" id="svoLock" checked> Lock camera to picked view</label></div>'+
      '<div class="lab-row"><button id="svoSave" type="button" title="Saves to this browser\'s local database. Set Database Source to Local on the save-select screen to play with it.">Use in game (local database)</button>'+
        '<button id="svoDownload" type="button">Download JSON</button><button id="svoImport" type="button">Import JSON</button><button id="svoRevert" type="button">Revert to repo file</button>'+
        '<input id="svoFile" type="file" accept=".json,application/json" hidden></div>'+
      '<pre id="svoStatus" role="status" aria-live="off"></pre>';

    // ---- Draft data ----
    let data=null; // Normalized config being edited; pushed to the runtime as its live draft.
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

    // ---- Selection ----
    let key=4; // Level / Front.
    let side='left';
    let lock=null; // {yaw,pitch} the camera is held at, or null.
    function avatar(){return three.avatarModel;}
    function profileId(){
      const d=avatar()?.userData;
      return d?M.profileKey(d.speciesId,d.gender).exact:null;
    }
    function profile(create){
      const id=profileId();if(!id)return null;
      let p=data.profiles[id];
      if(!p&&create){p=data.profiles[id]={mirror:el('svoMirror').checked,left:{}};if(!p.mirror)p.right={};}
      return p||null;
    }
    // Where (side, key) is stored: a mirrored right hand edits the left hand's mirrored key.
    function slot(s=side,k=key){
      const p=profile(false);
      if(s==='right'&&(p?p.mirror:el('svoMirror').checked))return {side:'left',key:M.mirrorKey(k)};
      return {side:s,key:k};
    }
    function readVector(s=side,k=key){
      const p=profile(false);if(!p)return [0,0,0];
      const at=slot(s,k);return (p[at.side]?.[at.key]||[0,0,0]).slice();
    }
    function writeVector(v,s=side,k=key){
      const p=profile(true);if(!p)return;
      const at=slot(s,k);p[at.side]||(p[at.side]={});
      const clean=v.map(n=>clamp(Math.round(n*10000)/10000,-.5,.5));
      if(clean.every(n=>n===0))delete p[at.side][at.key];else p[at.side][at.key]=clean;
    }

    // ---- View grid ----
    const grid=el('svoGrid');
    grid.innerHTML='<span></span>'+COLS.map(([label])=>'<span class="svo-head">'+label+'</span>').join('')+
      ROWS.map(([label,pitch])=>'<span class="svo-head">'+label+'</span>'+
        COLS.map(([,yaw],c)=>{const k=ROW_INDEX[pitch]*4+c;return '<button type="button" class="svo-cell" data-key="'+k+'" data-yaw="'+yaw+'" data-pitch="'+pitch+'"><i class="l"></i><i class="r"></i></button>';}).join('')).join('');
    const cells=[...grid.querySelectorAll('.svo-cell')];
    for(const cell of cells)cell.addEventListener('click',()=>{
      key=Number(cell.dataset.key);
      if(el('svoLock').checked)lockTo(Number(cell.dataset.yaw),Number(cell.dataset.pitch));
      refreshAll();
    });
    // While a view is locked the lab's game facing deadzone is switched off: the game never shows a portrait
    // closer than that to edge-on, so with it on the side keys could not be seen (or dragged) on their own.
    let deadzoneBeforeLock=null;
    function lockTo(yaw,pitch){
      const dz=document.getElementById('labDeadzone');
      if(!lock&&dz){deadzoneBeforeLock=dz.checked;dz.checked=false;dz.dispatchEvent(new Event('change'));}
      lock={yaw,pitch};
      const orbit=document.getElementById('labOrbit'),sweep=document.getElementById('labSweep');
      if(orbit)orbit.checked=false;if(sweep)sweep.checked=false;
      three.rotY=-yaw*Math.PI/180;three.rotX=pitch*Math.PI/180; // First guess; beforeDraw corrects for body yaw.
    }
    function releaseLock(){
      if(!lock)return;lock=null;
      const dz=document.getElementById('labDeadzone');
      if(dz&&deadzoneBeforeLock!=null&&dz.checked!==deadzoneBeforeLock){dz.checked=deadzoneBeforeLock;dz.dispatchEvent(new Event('change'));}
      deadzoneBeforeLock=null;refreshAll();
    }
    el('svoLock').addEventListener('change',()=>{if(!el('svoLock').checked)releaseLock();else{const c=cells.find(x=>Number(x.dataset.key)===key);lockTo(Number(c.dataset.yaw),Number(c.dataset.pitch));}});

    // ---- Sliders and buttons ----
    const sliders=[['svoOut',0],['svoUp',1],['svoForward',2]];
    for(const [id,i] of sliders)el(id).addEventListener('input',()=>{const v=readVector();v[i]=Number(el(id).value);writeVector(v);commit();});
    host.querySelectorAll('input[name=svoSide]').forEach(r=>r.addEventListener('change',()=>{side=r.value;refreshAll();}));
    el('svoMirror').addEventListener('change',()=>{
      const p=profile(true);if(!p)return;
      p.mirror=el('svoMirror').checked;
      if(!p.mirror&&!p.right){p.right={};for(const [k,v] of Object.entries(p.left))p.right[M.mirrorKey(Number(k))]=v.slice();} // Unlink: start from the mirror image.
      commit(p.mirror?'Right hand mirrors the left again.':'Right hand unlinked: it starts as the mirror image and can now be edited separately.');
    });
    el('svoBypass').addEventListener('change',()=>{M.setEnabled(!el('svoBypass').checked);refreshAll();});
    el('svoResetKey').onclick=()=>{writeVector([0,0,0]);commit('Reset this view.');};
    el('svoCopyRow').onclick=()=>{const v=readVector(),row=Math.floor(key/4);for(let c=0;c<4;c++)writeVector(v,side,row*4+c);commit('Copied to every view at this elevation.');};
    el('svoCopyAll').onclick=()=>{const v=readVector();for(let k=0;k<12;k++)writeVector(v,side,k);commit('Copied to all 12 views.');};
    el('svoClear').onclick=()=>{const id=profileId();if(id&&confirm('Clear all shoulder view offsets for '+id+'?')){delete data.profiles[id];commit('Profile cleared.');}};
    el('svoSave').onclick=()=>{
      const db=global.LocalDBOverrides;
      if(!db?.setOverride){note('Local database unavailable on this page.');return;}
      db.setOverride(M.CONFIG_ID,M.normalizeConfig(data));
      note('Saved to the local database. In the game: save-select screen → Database Source → Local.'+(db.getSourceMode?.()==='local'?' (Already Local: a running game picks it up.)':''));
    };
    el('svoDownload').onclick=()=>{
      const out={...M.normalizeConfig(data),note:'View-angle shoulder target offsets (js/shoulder-view-offsets.js), authored in tools/camera-geometry-lab.'};
      const url=URL.createObjectURL(new Blob([JSON.stringify(out,null,2)+'\n'],{type:'application/json'}));
      const a=document.createElement('a');a.href=url;a.download='shoulder-view-offsets.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
      note('Downloaded. Commit it as docs/config/shoulder-view-offsets.json to ship it.');
    };
    el('svoImport').onclick=()=>el('svoFile').click();
    el('svoFile').onchange=async()=>{
      try{const f=el('svoFile').files[0];if(!f)return;if(f.size>1e6)throw Error('File too large');startFrom(JSON.parse(await f.text()));note('Imported.');}
      catch(e){note('Import failed: '+e.message);}finally{el('svoFile').value='';}
    };
    el('svoRevert').onclick=async()=>{
      if(!confirm('Discard the draft and reload docs/config/shoulder-view-offsets.json?'))return;
      localStorage.removeItem(DRAFT_STORE);
      try{const r=await fetch(new URL('../../'+M.CONFIG_PATH,location.href));startFrom(r.ok?await r.json():null);note('Reverted to the repo file.');}
      catch(e){startFrom(null);note('Repo file unavailable; started empty.');}
    };

    // ---- Viewport markers and dragging ----
    const markerGroup=new THREE.Group();markerGroup.name='ShoulderViewOffsetMarkers';markerGroup.renderOrder=10000;scene.add(markerGroup);
    const markers={};
    for(const s of ['left','right']){
      const mat=new THREE.MeshBasicMaterial({color:COLORS[s],depthTest:false,depthWrite:false,transparent:true,opacity:.95});
      const ghostMat=new THREE.MeshBasicMaterial({color:COLORS[s],depthTest:false,depthWrite:false,transparent:true,opacity:.35});
      const dot=new THREE.Mesh(new THREE.SphereGeometry(1,16,12),mat);dot.renderOrder=10001;dot.userData.side=s;
      const ghost=new THREE.Mesh(new THREE.SphereGeometry(1,12,8),ghostMat);ghost.renderOrder=10000;
      const lineGeo=new THREE.BufferGeometry().setAttribute('position',new THREE.Float32BufferAttribute([0,0,0,0,0,0],3));
      const line=new THREE.Line(lineGeo,new THREE.LineBasicMaterial({color:COLORS[s],depthTest:false,transparent:true,opacity:.7}));line.renderOrder=10000;
      markerGroup.add(dot,ghost,line);
      markers[s]={dot,ghost,line,final:new THREE.Vector3(),base:new THREE.Vector3(),valid:false};
    }
    const tmp=new THREE.Vector3(),delta=new THREE.Vector3(),camPos=new THREE.Vector3();
    function rigParent(){
      const rig=avatar()?.userData?.proceduralHandRig;
      return rig?{rig,parent:rig.parent||avatar()?.parent||null}:null;
    }
    function updateMarkers(){
      const r=rigParent(),show=el('svoMarkers').checked;
      markerGroup.visible=!!(show&&r?.parent);
      if(!markerGroup.visible)return;
      camera.getWorldPosition(camPos);
      for(const s of ['left','right']){
        const m=markers[s];
        m.valid=!!(r.rig.copySolvedShoulderForPreview?.(s,m.final));
        m.dot.visible=m.ghost.visible=m.line.visible=m.valid;
        if(!m.valid)continue;
        r.parent.updateWorldMatrix(true,false);r.parent.localToWorld(m.final); // The solved target already includes the offset.
        const off=M.offsetWorld(THREE,avatar(),s,m.final,tmp);
        m.base.copy(m.final);if(off)m.base.sub(off);
        const size=camPos.distanceTo(m.final)*.0055; // Constant on-screen size.
        m.dot.position.copy(m.final);m.dot.scale.setScalar(size*(s===side?1.25:1));
        m.ghost.position.copy(m.base);m.ghost.scale.setScalar(size*.6);m.ghost.visible=!!off;
        const pos=m.line.geometry.attributes.position;pos.setXYZ(0,m.base.x,m.base.y,m.base.z);pos.setXYZ(1,m.final.x,m.final.y,m.final.z);pos.needsUpdate=true;
        m.line.visible=!!off;m.line.geometry.computeBoundingSphere();
      }
    }
    // Hold the camera on the picked view, correcting for stance body yaw and the swing cycle.
    const view={};
    function holdLock(){
      if(!lock)return;
      if(three.drag||document.getElementById('labOrbit')?.checked){releaseLock();return;} // The user took the camera back.
      camera.getWorldPosition(camPos);
      if(!M.viewOf(THREE,avatar(),camPos,view))return;
      const dy=wrapDelta(lock.yaw-view.yaw),dp=lock.pitch-view.pitch;
      if(Math.abs(dy)>.05)three.rotY-=dy*Math.PI/180*.8;
      if(Math.abs(dp)>.05)three.rotX=clamp(three.rotX+dp*Math.PI/180*.8,-1.2,1.2);
    }
    const ray=new THREE.Raycaster(),ndc=new THREE.Vector2(),dragPlane=new THREE.Plane(),hit=new THREE.Vector3();
    let drag=null;
    const canvas=renderer.domElement;
    function pointer(e){const r=canvas.getBoundingClientRect();ndc.set((e.clientX-r.left)/r.width*2-1,-(e.clientY-r.top)/r.height*2+1);ray.setFromCamera(ndc,camera);}
    canvas.addEventListener('pointerdown',e=>{
      if(!markerGroup.visible)return;
      pointer(e);
      const hits=ray.intersectObjects(['left','right'].filter(s=>markers[s].valid).map(s=>markers[s].dot),false);
      if(!hits.length)return;
      e.stopImmediatePropagation();e.preventDefault(); // The marker wins over the orbit drag.
      const s=hits[0].object.userData.side;
      side=s;host.querySelector('input[name=svoSide][value='+s+']').checked=true;
      const w=keyWeight();
      if(w<.97){note('Pick a view in the grid first: the camera is between views ('+Math.round(w*100)+'% on the selected one), so a drag would not land where you put it.');refreshAll();return;}
      camera.getWorldDirection(tmp);dragPlane.setFromNormalAndCoplanarPoint(tmp,markers[s].final);
      if(!ray.ray.intersectPlane(dragPlane,hit))return;
      drag={side:s,start:hit.clone(),startVector:readVector(s),startFinal:markers[s].final.clone(),pointerId:e.pointerId};
      canvas.setPointerCapture(e.pointerId);
    },{capture:true});
    canvas.addEventListener('pointermove',e=>{
      if(!drag)return;
      e.stopImmediatePropagation();
      pointer(e);
      if(!ray.ray.intersectPlane(dragPlane,hit))return;
      delta.copy(hit).sub(drag.start);
      const d=M.worldDeltaToOffset(THREE,avatar(),drag.side,drag.startFinal,delta);
      if(!d)return;
      // The marker follows the pointer on a camera-facing plane; that move is written back in character
      // axes, so a side view drags Forward and a front view drags Out.
      const v=drag.startVector.map((n,i)=>n+d[i]);
      writeVector(v,drag.side);commit();
    },{capture:true});
    const endDrag=e=>{if(!drag)return;e.stopImmediatePropagation();if(canvas.hasPointerCapture?.(drag.pointerId))canvas.releasePointerCapture(drag.pointerId);drag=null;};
    canvas.addEventListener('pointerup',endDrag,{capture:true});canvas.addEventListener('pointercancel',endDrag,{capture:true});

    // ---- Status ----
    function keyWeight(){
      camera.getWorldPosition(camPos);
      if(!avatar()||!M.viewOf(THREE,avatar(),camPos,view))return 0;
      const cfg=data||M.normalizeConfig(null);
      let w=0;for(const [k,x] of M.weights(view.yaw,view.pitch,cfg.yawDeadzoneDeg,cfg.pitchDeadzoneDeg))if(k===key)w+=x;
      return w;
    }
    let message='',lastStatus=0;
    function note(text){message=text;lastStatus=0;}
    function refreshAll(){
      const id=profileId(),p=profile(false);
      el('svoProfile').textContent=id?'Profile: '+id+(p?'':' (no offsets yet)'):'Waiting for the character…';
      el('svoMirror').checked=p?p.mirror:el('svoMirror').checked;
      const v=readVector();
      for(const [sid,i] of sliders){el(sid).value=v[i];el(sid+'Out').textContent=(v[i]>=0?'+':'')+v[i].toFixed(3);}
      for(const cell of cells){
        const k=Number(cell.dataset.key);
        cell.classList.toggle('selected',k===key);
        cell.querySelector('.l').classList.toggle('on',readVector('left',k).some(n=>n));
        cell.querySelector('.r').classList.toggle('on',readVector('right',k).some(n=>n));
      }
      lastStatus=0;
    }
    function updateStatus(now){
      if(now-lastStatus<200)return;lastStatus=now;
      camera.getWorldPosition(camPos);
      const has=avatar()&&M.viewOf(THREE,avatar(),camPos,view);
      const cfg=data||M.normalizeConfig(null);
      const w=has?M.weights(view.yaw,view.pitch,cfg.yawDeadzoneDeg,cfg.pitchDeadzoneDeg):[];
      for(const cell of cells){
        let x=0;for(const [k,wk] of w)if(k===Number(cell.dataset.key))x+=wk;
        cell.style.setProperty('--w',x.toFixed(3));
      }
      const live=M.debug().last;
      const text=(has?'View yaw '+view.yaw.toFixed(1)+'° · elevation '+view.pitch.toFixed(1)+'°':'View: waiting')+
        ' · selected view weight '+Math.round(keyWeight()*100)+'%'+(lock?' · camera locked (facing deadzone off; orbit to release)':'')+
        (M.isEnabled()?'':' · BYPASSED')+'\n'+
        ['left','right'].map(s=>s.toUpperCase()+': '+(live[s]?.offset?'['+live[s].offset.join(', ')+']':'no offset')).join(' · ')+
        (key%2?'\nSide view: the game turns characters away from edge-on, so in play this key blends in only partway.':'')+
        '\nDrag a marker to move it in the screen plane. Front/back views edit Out + Up; side views edit Forward + Up.'+(message?'\n'+message:'');
      if(el('svoStatus').textContent!==text)el('svoStatus').textContent=text;
    }
    refreshAll();
    let lastId=null;
    if(saved)commit(); // Deferred from above: refreshAll() reads state declared further down (a saved draft used to crash startup on a TDZ error).
    return {
      beforeDraw(now){
        const id=profileId();if(id!==lastId){lastId=id;refreshAll();}
        holdLock();updateMarkers();updateStatus(now??performance.now());
      },
      selectView(k,lockView=true){const c=cells.find(x=>Number(x.dataset.key)===k);if(!c)return;key=k;if(lockView)lockTo(Number(c.dataset.yaw),Number(c.dataset.pitch));refreshAll();},
      setSide(s){side=s==='right'?'right':'left';host.querySelector('input[name=svoSide][value='+side+']').checked=true;refreshAll();},
      setVector(v){writeVector(v);commit();},
      getDraft:()=>M.normalizeConfig(data),
      getKey:()=>key,getSide:()=>side,isLocked:()=>!!lock, // Shared view selection: the shrinkwrap sphere editor edits the same view.
      markers,keyWeight,
    };
  }
  global.HobunjiShoulderOffsetAuthor={mount};
})(typeof window==='undefined'?globalThis:window);
