// Reusable anatomical pixel masks, independent of the selected garment or its fit grid.
(function(global){
  'use strict';
  const STORAGE='hobunji-shoulder-mask-author-v1'; // Draft library persists across garment switches and reloads.
  const SIZE=200; // Canonical portrait-space pixels, not raw source-sprite dimensions.
  let library={version:1,characters:{}},model=null,key='',profile=null,base='',loadedBase='',loadToken=0;
  let activeSide='left',record=null,drag=null,undo=[],host=null,canvas=null,ctx=null,dirty=false;
  let api=null,saveError=''; // Expose persistence and renderer readiness in the panel.
  const el=id=>host.querySelector('#'+id);
  const empty=()=>({width:SIZE,height:SIZE,left:[],right:[]});
  function loadDraft(){
    try{const raw=localStorage.getItem(STORAGE);return raw?api.validateLibrary(JSON.parse(raw)):null;}
    catch(error){saveError='Saved draft unavailable: '+error.message;return null;}
  }
  function persist(){try{localStorage.setItem(STORAGE,JSON.stringify(library));saveError='';}catch(error){saveError='Draft storage unavailable; export JSON: '+error.message;}}
  function current(){return library.characters[key]||null;}
  function refreshMask(){
    if(!model||!record)return;
    // Snapshot the stroke arrays: pending bakes must never observe later edits.
    model.userData.shoulderMaskPreviewRecord={...record,left:[...record.left],right:[...record.right]};
    const rig=model.userData.proceduralHandRig;
    if(rig?.refreshOverwearMask)void rig.refreshOverwearMask(profile);
    updateStatus();
  }
  function updateStatus(){
    if(!host||host.hidden)return;
    const rig=model?.userData?.proceduralHandRig;
    const d=rig?.getDebug?.()?.overwearOcclusion;
    el('shoulderMaskStatus').textContent=key+' · '+(record?.left.length||0)+' left / '+(record?.right.length||0)+' right pixels · '+(d?.status||'waiting for hand rig')+(d?' · '+d.maskedDraws+' masked draws':'')+(saveError?' · '+saveError:'');
  }
  function render(){
    if(!record||!model)return;
    canvas.width=record.width;canvas.height=record.height;
    ctx.clearRect(0,0,canvas.width,canvas.height);
    ctx.fillStyle='#1c2530';ctx.fillRect(0,0,canvas.width,canvas.height);
    const source=el('shoulderMaskRear').checked?model.userData.backCanvas:model.userData.sourceCanvas;
    if(source){
      if(el('shoulderMaskRear').checked){ctx.save();ctx.translate(canvas.width,0);ctx.scale(-1,1);ctx.drawImage(source,0,0,canvas.width,canvas.height);ctx.restore();}
      else ctx.drawImage(source,0,0,canvas.width,canvas.height);
    }
    if(el('shoulderMaskOverlay').checked){
      const pixels=ctx.createImageData(canvas.width,canvas.height);
      for(const [side,color] of [['left',[40,200,255]],['right',[255,100,170]]]){
        for(const n of record[side]){
          const i=n*4;pixels.data[i]=color[0];pixels.data[i+1]=color[1];pixels.data[i+2]=color[2];pixels.data[i+3]=side===activeSide?180:100;
        }
      }
      const overlay=document.createElement('canvas');overlay.width=canvas.width;overlay.height=canvas.height;overlay.getContext('2d').putImageData(pixels,0,0);
      ctx.drawImage(overlay,0,0);
    }
    updateStatus();
  }
  function saveStroke(){
    if(!dirty)return;
    dirty=false;library.characters[key]=record;persist();refreshMask();render();
  }
  function point(e){
    const r=canvas.getBoundingClientRect();
    return {x:Math.max(0,Math.min(canvas.width-1,Math.floor((e.clientX-r.left)*canvas.width/r.width))),
      y:Math.max(0,Math.min(canvas.height-1,Math.floor((e.clientY-r.top)*canvas.height/r.height)))};
  }
  function paint(from,to,set){
    const radius=Number(el('shoulderMaskBrush').value);
    const distance=Math.max(1,Math.ceil(Math.hypot(to.x-from.x,to.y-from.y)));
    const erase=el('shoulderMaskErase').checked;
    for(let step=0;step<=distance;step++){
      const cx=Math.round(from.x+(to.x-from.x)*step/distance),cy=Math.round(from.y+(to.y-from.y)*step/distance);
      for(let y=Math.max(0,cy-radius);y<=Math.min(record.height-1,cy+radius);y++)for(let x=Math.max(0,cx-radius);x<=Math.min(record.width-1,cx+radius);x++){
        if((x-cx)**2+(y-cy)**2>radius**2)continue;
        const n=y*record.width+x;if(erase)set.delete(n);else set.add(n);
      }
    }
    record[activeSide]=[...set].sort((a,b)=>a-b);dirty=true;render();
  }
  function checkpoint(){undo.push({key,record:JSON.parse(JSON.stringify(record))});if(undo.length>30)undo.shift();}
  function mount(){
    if(host)return;
    host=document.getElementById('shoulderMaskAuthor');if(!host)return;
    host.innerHTML='<h2>Shared shoulder occlusion masks</h2><p class="small">Paint anatomical left (cyan) and right (pink) once per wearer. Only overlapping overwear and pauldron pixels mask the corresponding hand GLB. Rear art is displayed in front-space for consistent coordinates.</p>'+
      '<div class="row"><label>Hand <select id="shoulderMaskSide"><option value="left">Left · cyan</option><option value="right">Right · pink</option></select></label><label><input id="shoulderMaskErase" type="checkbox"> Erase</label><label>Brush <input id="shoulderMaskBrush" type="range" min="1" max="24" value="6"></label></div>'+
      '<div class="row"><label><input id="shoulderMaskRear" type="checkbox"> Rear (mirrored into front-space)</label><label><input id="shoulderMaskOverlay" type="checkbox" checked> Show paint</label><label><input id="shoulderMaskRotate" type="checkbox" checked> Auto-rotate 3D</label></div>'+
      '<canvas id="shoulderMaskCanvas" style="display:block;width:min(100%,340px);height:auto;aspect-ratio:1;touch-action:none;image-rendering:pixelated;border:1px solid #64748b;cursor:crosshair"></canvas>'+
      '<div class="row" style="margin:6px 0"><button id="shoulderMaskUndo" type="button">Undo</button><button id="shoulderMaskClear" type="button">Clear selected hand</button><button id="shoulderMaskExport" type="button">Export mask library</button><button id="shoulderMaskImport" type="button">Import library</button><input id="shoulderMaskFile" type="file" accept=".json,application/json" hidden></div><div class="small" id="shoulderMaskStatus" role="status"></div><div class="small">Export as config/hand-shoulder-occlusion-masks.json; draft paint is local until installed in the repository.</div>';
    canvas=el('shoulderMaskCanvas');ctx=canvas.getContext('2d');
    el('shoulderMaskSide').onchange=()=>{activeSide=el('shoulderMaskSide').value;render();};
    el('shoulderMaskRear').onchange=el('shoulderMaskOverlay').onchange=render;
    canvas.onpointerdown=e=>{if(drag||!record)return;checkpoint();const p=point(e);drag={id:e.pointerId,p,set:new Set(record[activeSide])};canvas.setPointerCapture(e.pointerId);paint(p,p,drag.set);e.preventDefault();};
    canvas.onpointermove=e=>{if(drag?.id!==e.pointerId)return;const p=point(e);paint(drag.p,p,drag.set);drag.p=p;e.preventDefault();};
    const end=e=>{if(drag?.id!==e.pointerId)return;drag=null;saveStroke();};
    canvas.onpointerup=canvas.onpointercancel=canvas.onlostpointercapture=end;
    el('shoulderMaskUndo').onclick=()=>{if(!record)return;const i=undo.findLastIndex(x=>x.key===key);if(i<0)return;record=undo.splice(i,1)[0].record;dirty=true;saveStroke();};
    el('shoulderMaskClear').onclick=()=>{if(!record)return;checkpoint();record[activeSide]=[];dirty=true;saveStroke();};
    el('shoulderMaskExport').onclick=()=>{
      const blob=new Blob([JSON.stringify(library,null,2)+'\n'],{type:'application/json'}),url=URL.createObjectURL(blob);
      const a=document.createElement('a');a.href=url;a.download='hand-shoulder-occlusion-masks.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    };
    el('shoulderMaskImport').onclick=()=>el('shoulderMaskFile').click();
    el('shoulderMaskFile').onchange=async()=>{
      try{const f=el('shoulderMaskFile').files[0];if(!f)return;if(f.size>20*1024*1024)throw Error('File too large');library=api.validateLibrary(JSON.parse(await f.text()));record=current()||empty();undo=[];persist();refreshMask();render();}
      catch(e){saveError='Import failed: '+e.message;updateStatus();}
      finally{el('shoulderMaskFile').value='';}
    };
    setInterval(updateStatus,750); // Readable without a console; no pixel work in the render loop.
  }
  async function bindModel(next,species,gender,nextProfile,nextBase){
    api=global.HobunjiOverwearHandOcclusion;if(!api)return;
    mount();if(!host)return;
    if(drag){drag=null;saveStroke();}
    model=next;key=String(species).toLowerCase()+'::'+gender;profile=nextProfile;base=nextBase;
    const eligible=/^(kenkari|rakakoan)::/.test(key);
    const token=++loadToken;
    host.hidden=true;record=null;undo=undo.filter(entry=>entry.key===key);
    if(!eligible)return;
    // Until the selected library arrives, use an empty per-model preview record.
    // Do not let painting or an old async load write into the next species.
    model.userData.shoulderMaskPreviewRecord=empty();
    if(loadedBase!==base){
      const repoLibrary=await api.loadLibrary(base);
      if(token!==loadToken||model!==next)return;
      const local=loadDraft();
      library={version:1,characters:{...repoLibrary.characters,...local?.characters}};
      loadedBase=base;if(repoLibrary.error)saveError='Repository mask library unavailable: '+repoLibrary.error;
    }
    if(model!==next)return;
    const alias=key.replace(/^rakakoan::/,'kenkari::');
    record=current()|| (library.characters[alias]?JSON.parse(JSON.stringify(library.characters[alias])):empty());
    host.hidden=false;refreshMask();render();
  }
  let last=0;
  function tick(now,three){
    const dt=last?Math.min(.05,Math.max(0,(now-last)/1000)):0;last=now;
    if(!host||host.hidden||!el('shoulderMaskRotate').checked||three.drag)return;
    three.rotY=(three.rotY+dt*.45)%(2*Math.PI);
    three.group.rotation.set(three.rotX,three.rotY,0);
  }
  global.HobunjiShoulderMaskAuthor={bindModel,tick};
})(window);
