// Clothing fitter: per-overwear fit of the parrot-wing shoulder-wrap mask, and its grip-direction gate.
//
// The game cuts kenkari / rakakoan wings (js/overwear-hand-occlusion.js) with the Rugged Poncho's
// shoulder-wrap sprite, mirrored onto the other shoulder, whenever overwear is worn. Each overwear piece
// sits on the shoulders differently, so here the selected piece gets its own offset / scale / skew /
// rotation of that mask, plus a pie on the right shoulder of the front artwork (0° down, 90° right,
// 180° up, 270° left) in which the mask applies. Saved as config/overwear-shoulder-wrap-fit.json, or to
// the browser's local database for the game (Database Source: Local).
//
// Loaded by loader.js after the core editor; talks to it only through window.ClothingSpeciesFitTool.
(function(){
  'use strict';
  const DRAFT='hobunji_overwear_shoulder_wrap_fit_draft_v1';
  const LOCAL_DB_KEY='hobunji_local_db_override_v1_overwearShoulderWrapFit'; // LocalDBOverrides envelope {savedAt, data}.
  const SCHEMA='hobunji_overwear_shoulder_wrap_fit.v1';
  const SLICES=24,STEP=360/SLICES;
  const SLIDERS=[['x','X (canvas)',-.3,.3,.002,0],['y','Y (canvas)',-.3,.3,.002,0],['scaleX','Scale X',.3,2.5,.01,1],['scaleY','Scale Y',.3,2.5,.01,1],
    ['skewX','Skew X (°)',-60,60,.5,0],['skewY','Skew Y (°)',-60,60,.5,0],['rot','Rotate (°)',-90,90,.5,0]];
  const M=()=>window.HobunjiOverwearHandOcclusion;
  const T=window.ClothingSpeciesFitTool;
  if(!T?.wrapMaskContext)return;
  const ctx=()=>T.wrapMaskContext();
  const anchor=document.getElementById('recipeSection');
  if(!anchor)return;
  const host=document.createElement('section');host.id='shoulderWrapMaskSection';
  host.innerHTML='<h2>Wing mask: shoulder wrap</h2>'+
    '<div class="small">Kenkari / rakakoan wings are cut by the Rugged Poncho\'s shoulder-wrap sprite, mirrored over both shoulders, whenever <b>overwear</b> is worn. Fit it to the selected overwear piece (cyan overlay on the 2D canvas; the 3D preview masks live), and paint the pie directly on the right shoulder of the 2D workspace.</div>'+
    '<div id="swmKey" class="small"></div>'+
    '<div class="row"><label class="small"><input id="swmSpecies" type="checkbox"> only for this target species + gender</label><label class="small"><input id="swmShow" type="checkbox" checked> show mask in 2D</label></div>'+
    SLIDERS.map(([k,label,min,max,step,def])=>'<div class="field"><label for="swm_'+k+'">'+label+'</label><div class="row"><input id="swm_'+k+'" type="range" min="'+min+'" max="'+max+'" step="'+step+'" value="'+def+'"><input id="swm_'+k+'Number" type="number" min="'+min+'" max="'+max+'" step="'+step+'" value="'+def+'" aria-label="'+label+'"></div></div>').join('')+
    '<div class="field"><label>Grip directions that use the mask (front artwork)</label>'+
      '<div class="row"><label><input id="swmEditGate" type="checkbox" checked> Paint gate on 2D workspace</label></div>'+
      '<div class="small">Blue = masked. Dark = unmasked. Orange line = live right grip. The opposite shoulder mirrors these sectors. Uncheck painting to edit the cloth grid.</div>'+
      '<div class="row"><label for="swmMotion">3D arm animation</label><select id="swmMotion"><option value="cycle">Cycle dance moves</option><option value="idle">Idle / pause</option><option value="raise-reach">Raise + reach</option><option value="tpose-jiggle">T-pose jiggle</option><option value="overhead-punch">Overhead punch</option><option value="sweep">Full angular sweep</option></select></div>'+
      '<div id="swmMotionStatus" class="small"></div>'+
      '<div class="row"><button type="button" id="swmAllOn">All on</button><button type="button" id="swmAllOff">All off</button><button type="button" id="swmNoGate">No gate</button></div></div>'+
    '<div class="row"><button type="button" id="swmReset">Reset this piece</button><button type="button" id="swmSave">Use in game (local database)</button></div>'+
    '<div class="row"><button type="button" id="swmDownload">Download JSON</button><button type="button" id="swmImport">Import JSON</button><button type="button" id="swmRevert">Revert to repo file</button><input id="swmFile" type="file" accept=".json,application/json" hidden></div>'+
    '<div id="swmStatus" class="small" aria-live="polite"></div>';
  anchor.after(host);
  const $=id=>document.getElementById(id);

  // ---- Data ----
  let config={schema:SCHEMA,fits:{}};
  const normalize=raw=>M()?.normalizeFitConfig?M().normalizeFitConfig(raw):{schema:SCHEMA,fits:{...(raw?.fits||{})}};
  function persist(){try{localStorage.setItem(DRAFT,JSON.stringify(config));}catch(_){}}
  function push(){M()?.setWrapFitConfig?.(config);} // The 3D preview's live wings use the draft.
  async function loadRepo(){
    const base=ctx().repo||'../../';
    try{const r=await fetch(new URL('config/overwear-shoulder-wrap-fit.json',new URL(base,location.href)),{cache:'no-cache'});return r.ok?await r.json():null;}catch(_){return null;}
  }
  let initialized=false; // Prevent the selection poll from publishing an empty config during initial loading.

  // ---- Selection ----
  function garment(){return ctx().garment||null;}
  function isOverwear(){const g=garment();return !!g&&g.slot==='overwear';}
  function key(){
    const g=garment();if(!g)return '';
    const id=String(g.id).toLowerCase();
    const c=ctx();return $('swmSpecies').checked?id+'::'+String(c.species).toLowerCase().replace(/_/g,'-')+'::'+String(c.gender).toLowerCase():id;
  }
  function current(){return config.fits[key()]||config.fits[String(garment()?.id||'').toLowerCase()]||null;}
  function edit(mutator,gateOnly=false){
    const k=key();if(!k||!isOverwear())return;
    const next={...(config.fits[k]||current()||{})};
    mutator(next);
    const clean=M()?.cleanFit?M().cleanFit(next):next;
    if(clean)config.fits[k]=clean;else delete config.fits[k];
    persist();push();refresh();if(!gateOnly)schedulePreview();
  }

  // ---- Sliders ----
  for(const [k,,,,,def] of SLIDERS){
    const range=$('swm_'+k),num=$('swm_'+k+'Number');
    const set=v=>edit(f=>{f[k]=Number(v);if(!Number.isFinite(f[k]))f[k]=def;});
    range.addEventListener('input',()=>{num.value=range.value;set(range.value);});
    num.addEventListener('change',()=>{range.value=num.value;set(num.value);});
  }

  // ---- Pie ----
  const stage=$('stage'),shell=stage.parentElement; // A separate canvas overlays the actual 2D workspace without rebaking its sprite on animation frames.
  shell.style.position='relative';
  const pie=document.createElement('canvas');pie.id='swmPie';pie.setAttribute('aria-label','Right shoulder angular gate');
  pie.style.cssText='position:absolute;z-index:2;image-rendering:auto;cursor:crosshair;touch-action:none;background:transparent;';shell.appendChild(pie);
  const P=pie.getContext('2d');let pieFrame=null; // Current center/radius for pointer hit testing.
  const sectorsOf=f=>Array.isArray(f?.sectors)?f.sectors:null;
  const sliceOn=(sectors,i)=>!sectors||(M()?.angleInSectors?M().angleInSectors((i+.5)*STEP,sectors):false);
  function slicesToSectors(on){
    if(on.every(Boolean))return [[0,360]];
    const out=[];
    for(let i=0;i<SLICES;i++){
      if(!on[i]||on[(i+SLICES-1)%SLICES])continue; // Start of a run.
      let j=i;while(on[(j+1)%SLICES]&&j-i<SLICES-1)j++;
      out.push([i*STEP,(j+1)*STEP]);
    }
    return out;
  }
  function drawPie(){
    const usable=initialized&&isOverwear()&&ctx().region!=='headwear'&&['kenkari','rakakoan'].includes(ctx().species);
    const visible=usable&&$('swmEditGate').checked;
    pie.hidden=!visible;pieFrame=null;
    if(!visible)return;
    const rect=stage.getBoundingClientRect(),parentRect=shell.getBoundingClientRect();
    Object.assign(pie.style,{left:(rect.left-parentRect.left-shell.clientLeft+shell.scrollLeft)+'px',top:(rect.top-parentRect.top-shell.clientTop+shell.scrollTop)+'px',width:rect.width+'px',height:rect.height+'px'});
    if(pie.width!==stage.width)pie.width=stage.width;if(pie.height!==stage.height)pie.height=stage.height;
    P.clearRect(0,0,pie.width,pie.height);
    const projection=T.wrapGateProjection?.();if(!projection)return;
    const {x,y}=projection.center,r=Math.max(16,Math.min(pie.width,pie.height)*.29),sectors=sectorsOf(current());
    pieFrame={x,y,r};
    for(let i=0;i<SLICES;i++){
      const a0=i*STEP,a1=a0+STEP,toScreen=a=>Math.PI/2-a*Math.PI/180;
      P.beginPath();P.moveTo(x,y);P.arc(x,y,r,toScreen(a0),toScreen(a1),true);P.closePath();
      P.fillStyle=sliceOn(sectors,i)?'rgba(69,195,255,.42)':'rgba(15,23,42,.42)';P.fill();
      P.strokeStyle='rgba(12,18,25,.8)';P.lineWidth=.8;P.stroke();
    }
    P.beginPath();P.arc(x,y,2.5,0,Math.PI*2);P.fillStyle='#fff';P.fill();
    if(projection.grip){
      P.beginPath();P.moveTo(x,y);P.lineTo(projection.grip.x,projection.grip.y);P.strokeStyle='#ffb84a';P.lineWidth=1.8;P.stroke();
      P.beginPath();P.arc(projection.grip.x,projection.grip.y,2,0,Math.PI*2);P.fillStyle='#ffb84a';P.fill();
    }
  }
  let paint=null;
  function sliceAt(e){
    if(!pieFrame)return -1;
    const rect=pie.getBoundingClientRect(),x=(e.clientX-rect.left)/rect.width*pie.width-pieFrame.x,y=(e.clientY-rect.top)/rect.height*pie.height-pieFrame.y;
    const distance=Math.hypot(x,y);if(distance<4||distance>pieFrame.r+3)return -1;
    const a=((Math.atan2(x,y)*180/Math.PI)+360)%360;
    return Math.floor(a/STEP)%SLICES;
  }
  function applySlice(i){
    if(i<0||!paint||paint.last===i)return;
    const previous=paint.last;paint.last=i;
    edit(f=>{
      const sectors=sectorsOf(f);
      const on=Array.from({length:SLICES},(_,s)=>sliceOn(sectors,s)); // Ungated means every slice is initially enabled.
      if(previous!=null){const delta=((i-previous+SLICES*1.5)%SLICES)-SLICES/2;for(let j=0;j<Math.abs(delta);j++)on[(previous+Math.sign(delta)*j+SLICES)%SLICES]=paint.value;}
      on[i]=paint.value;f.sectors=slicesToSectors(on);
    },true);
  }
  pie.addEventListener('pointerdown',e=>{
    if(!initialized||!isOverwear())return;
    const i=sliceAt(e);if(i<0)return;
    const sectors=sectorsOf(current());
    paint={value:!sliceOn(sectors,i)};pie.setPointerCapture(e.pointerId);applySlice(i);e.preventDefault();
  });
  pie.addEventListener('pointermove',e=>{if(paint)applySlice(sliceAt(e));});
  const stop=()=>{paint=null;};pie.addEventListener('pointerup',stop);pie.addEventListener('pointercancel',stop);
  $('swmEditGate').onchange=drawPie;

  // Dance arm targets reuse the authored procedural dance styles on the real hand driver.
  // This is a fitting preview, not a new gameplay animation or a second skeleton.
  const danceStyles=['raise-reach','tpose-jiggle','overhead-punch']; // Cycle order for the preview.
  let motionStart=performance.now(),motionRig=null;
  const motionOwner='clothing-fit-gate-preview';
  const motionPose={left:null,right:null}; // Reused per-side target objects, allocated only when a new rig arrives.
  function driveDance(rig){
    const selected=$('swmMotion').value,seconds=(performance.now()-motionStart)/1000;
    const style=selected==='cycle'?danceStyles[Math.floor(seconds/3)%danceStyles.length]:selected;
    const phase=seconds*2*Math.PI*1.5;
    for(const side of ['left','right']){
      const p=motionPose[side],shoulder=rig.shoulderPositionLocal?.(side,p.shoulder);
      if(!shoulder){rig.setSideIdle(side);continue;}
      const reach=rig.armLengthForSide(side),sign=Math.sign(shoulder.x)||(side==='right'?-1:1),target=p.targetLocal;
      target.copy(shoulder);
      if(style==='raise-reach'){
        const blend=.5+.5*Math.sin(phase*.5+(side==='right'?0:Math.PI));
        target.x+=sign*reach*.25*(1-blend);target.y+=reach*(2*blend-1);target.z+=reach*.4*(1-blend);
      }else if(style==='tpose-jiggle'){
        target.x+=sign*reach*.95;target.y+=reach*.16*Math.sin(phase+(side==='right'?0:Math.PI));
      }else if(style==='overhead-punch'){
        const beat=((seconds*1.5+(side==='right'?0:.5))%1+1)%1,punch=Math.pow(Math.max(0,Math.sin(Math.PI*beat)),.4);
        target.x*=1-.5*punch;target.y+=reach*(.12+.88*punch);target.z+=reach*.25*(1-punch);
      }else if(style==='sweep'){
        target.x+=sign*reach*Math.sin(phase*.25);target.y-=reach*Math.cos(phase*.25);
      }
      rig.setSideIdle(side,p); // Shared shoulder solver aims the real Kenkari wing at each target.
    }
    const status='Playing: '+style.replace(/-/g,' ');if($('swmMotionStatus').textContent!==status)$('swmMotionStatus').textContent=status;
  }
  function syncMotion(){
    const c=ctx(),rig=c.rig?.userData?.proceduralHandRig;
    const desired=initialized&&isOverwear()&&['kenkari','rakakoan'].includes(c.species)&&$('swmMotion').value!=='idle'?(rig||null):null;
    if(desired===motionRig)return;
    motionRig?.setPoseProvider?.(motionOwner,null);
    motionRig=desired||null;
    if(motionRig){
      for(const side of ['left','right'])motionPose[side]={shoulder:new window.THREE.Vector3(),targetLocal:new window.THREE.Vector3(),targetWeight:1,overridden:true};
      motionStart=performance.now();motionRig.setPoseProvider(motionOwner,driveDance);
    }else $('swmMotionStatus').textContent='Idle / waiting for 3D rig';
  }
  $('swmMotion').onchange=()=>{motionStart=performance.now();syncMotion();};
  new ResizeObserver(drawPie).observe(stage);
  $('swmAllOn').onclick=()=>edit(f=>{f.sectors=[[0,360]];},true);
  $('swmAllOff').onclick=()=>edit(f=>{f.sectors=[];},true);
  $('swmNoGate').onclick=()=>edit(f=>{f.sectors=[[0,360]];},true); // Explicit always-on overrides a more general inherited gate.

  // ---- Buttons ----
  $('swmReset').onclick=()=>{const k=key();if(!k)return;delete config.fits[k];persist();push();refresh();schedulePreview();note('Reset '+k+'.');};
  $('swmSpecies').onchange=()=>{refresh();schedulePreview();};
  $('swmShow').onchange=()=>T.redraw();
  $('swmSave').onclick=()=>{
    try{localStorage.setItem(LOCAL_DB_KEY,JSON.stringify({savedAt:Date.now(),data:normalize(config)}));note('Saved to the local database. In the game: save-select screen → Database Source → Local.');}
    catch(error){note('Could not save: '+error.message);}
  };
  $('swmDownload').onclick=()=>{
    const out={...normalize(config),note:'Per-overwear placement and grip-direction gate of the shoulder-wrap wing mask (js/overwear-hand-occlusion.js), authored in tools/clothing-species-fit.'};
    const url=URL.createObjectURL(new Blob([JSON.stringify(out,null,2)+'\n'],{type:'application/json'}));
    const a=document.createElement('a');a.href=url;a.download='overwear-shoulder-wrap-fit.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    note('Downloaded. Commit it as docs/config/overwear-shoulder-wrap-fit.json to ship it.');
  };
  $('swmImport').onclick=()=>$('swmFile').click();
  $('swmFile').onchange=async()=>{
    try{const f=$('swmFile').files[0];if(!f)return;if(f.size>1e6)throw Error('File too large');config=normalize(JSON.parse(await f.text()));persist();push();refresh();schedulePreview();note('Imported.');}
    catch(error){note('Import failed: '+error.message);}finally{$('swmFile').value='';}
  };
  $('swmRevert').onclick=async()=>{
    if(!confirm('Discard the draft and reload config/overwear-shoulder-wrap-fit.json?'))return;
    localStorage.removeItem(DRAFT);config=normalize(await loadRepo());push();refresh();schedulePreview();note('Reverted to the repo file.');
  };

  // ---- Status ----
  let message='';
  function note(text){message=text;refresh();}
  function refresh(){
    const g=garment(),f=current()||{};
    const usable=initialized&&isOverwear();
    for(const el of host.querySelectorAll('input,button'))el.disabled=!initialized||(!usable&&!['swmShow','swmDownload','swmImport','swmRevert','swmFile','swmSave'].includes(el.id));
    $('swmKey').textContent=!g?'Pick an overwear piece.':usable?'Editing '+(key()||'')+(config.fits[key()]?'':current()?' (inherits '+String(g.id).toLowerCase()+')':' (sprite as drawn, always masked)'):g.label+' is not overwear: the wing mask only applies under overwear.';
    for(const [k,,,,,def] of SLIDERS){const v=f[k]??def;$('swm_'+k).value=v;$('swm_'+k+'Number').value=v;}
    drawPie();
    $('swmStatus').textContent=(M()?.previewShoulderWrapMask?'':'Runtime mask module not loaded yet (the 3D runtime loads it). ')+message;
  }

  // ---- 2D overlay: the game's mask, fitted and mirrored, projected into the fitting canvas ----
  let overlay=null,previewTimer=0,previewToken=0;
  function schedulePreview(){clearTimeout(previewTimer);previewTimer=setTimeout(buildPreview,120);}
  async function buildPreview(){
    const token=++previewToken;
    overlay=null;
    if(!isOverwear()||!$('swmShow').checked||!M()?.previewShoulderWrapMask){T.redraw();return;}
    try{
      const runtime=await T.runtimePortraitSet();
      const mask=await M().previewShoulderWrapMask({profile:runtime.profile,size:runtime.front.width,fit:current()});
      if(token!==previewToken||!mask)return;
      const projected=T.projectRuntimeFrontToFittingCanvas(mask);
      const tint=document.createElement('canvas');tint.width=projected.width;tint.height=projected.height;
      const t=tint.getContext('2d');t.drawImage(projected,0,0);t.globalCompositeOperation='source-in';t.fillStyle='#35d7ff';t.fillRect(0,0,tint.width,tint.height);
      overlay={canvas:tint,key:key()};
    }catch(error){if(token===previewToken)note('Mask preview unavailable: '+(error?.message||error));}
    T.redraw();
  }
  T.addRenderOverlay(C=>{
    if(overlay&&$('swmShow').checked&&isOverwear()&&overlay.key===key()&&ctx().region!=='headwear'){C.globalAlpha=.55;C.drawImage(overlay.canvas,0,0);}
  });
  // Follow selection changes and the runtime arriving; keep the pie's live grip needles moving.
  let lastSelection='';
  setInterval(()=>{
    if(!initialized)return;
    const c=ctx();const sel=[c.garment?.id,c.species,c.gender,c.region,!!M()?.previewShoulderWrapMask].join('|');
    if(sel!==lastSelection){lastSelection=sel;push();refresh();schedulePreview();}
    else drawPie();
    syncMotion();
  },100);
  // Start only after the pie, status, and preview state exist, including the synchronous saved-draft path.
  refresh();
  (async()=>{
    let draft=null;try{draft=JSON.parse(localStorage.getItem(DRAFT)||'null');}catch(_){}
    config=normalize(draft||await loadRepo()||null);
    initialized=true;push();refresh();schedulePreview();
  })().catch(error=>note('Mask setup failed: '+(error?.message||error)));
})();
