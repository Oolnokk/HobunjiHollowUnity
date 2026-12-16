// Clothing fitter: per-overwear fit of the parrot-wing shoulder-wrap mask, and its grip-direction gate.
//
// The game cuts kenkari / rakakoan wings (js/overwear-hand-occlusion.js) with the Rugged Poncho's
// shoulder-wrap sprite, mirrored onto the other shoulder, whenever overwear is worn. Each overwear piece
// sits on the shoulders differently, so here the selected piece gets its own offset / scale / skew /
// rotation of that mask, plus a pie of grip directions (the portrait's side view: 0° down, 90° forward,
// 180° up, 270° back) in which the mask applies. Saved as config/overwear-shoulder-wrap-fit.json, or to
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
    '<div class="small">Kenkari / rakakoan wings are cut by the Rugged Poncho\'s shoulder-wrap sprite, mirrored over both shoulders, whenever <b>overwear</b> is worn. Fit it to the selected overwear piece (cyan overlay on the 2D canvas; the 3D preview masks live), and choose in the pie which grip directions it applies in.</div>'+
    '<div id="swmKey" class="small"></div>'+
    '<div class="row"><label class="small"><input id="swmSpecies" type="checkbox"> only for this target species + gender</label><label class="small"><input id="swmShow" type="checkbox" checked> show mask in 2D</label></div>'+
    SLIDERS.map(([k,label,min,max,step,def])=>'<div class="field"><label for="swm_'+k+'">'+label+'</label><div class="row"><input id="swm_'+k+'" type="range" min="'+min+'" max="'+max+'" step="'+step+'" value="'+def+'"><input id="swm_'+k+'Number" type="number" min="'+min+'" max="'+max+'" step="'+step+'" value="'+def+'" aria-label="'+label+'"></div></div>').join('')+
    '<div class="field"><label>Grip directions that use the mask (side view, character facing right)</label>'+
      '<canvas id="swmPie" width="200" height="200" style="width:200px;height:200px;image-rendering:auto;cursor:pointer;align-self:center;touch-action:none" aria-label="Grip direction pie"></canvas>'+
      '<div class="small">Click or drag around the pie to switch 15° slices. Lit = masked while the grip points that way from its shoulder. No gate = always masked.</div>'+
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
  function edit(mutator){
    const k=key();if(!k||!isOverwear())return;
    const next={...(config.fits[k]||current()||{})};
    mutator(next);
    const clean=M()?.cleanFit?M().cleanFit(next):next;
    if(clean)config.fits[k]=clean;else delete config.fits[k];
    persist();push();refresh();schedulePreview();
  }

  // ---- Sliders ----
  for(const [k,,,,,def] of SLIDERS){
    const range=$('swm_'+k),num=$('swm_'+k+'Number');
    const set=v=>edit(f=>{f[k]=Number(v);if(!Number.isFinite(f[k]))f[k]=def;});
    range.addEventListener('input',()=>{num.value=range.value;set(range.value);});
    num.addEventListener('change',()=>{range.value=num.value;set(num.value);});
  }

  // ---- Pie ----
  const pie=$('swmPie'),P=pie.getContext('2d');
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
  function liveAngle(){
    const rig=ctx().rig?.userData?.proceduralHandRig;
    return rig?.getDebug?.()?.overwearOcclusion?.gripAngle||null;
  }
  function drawPie(){
    const w=pie.width,c=w/2,r=w/2-18,sectors=sectorsOf(current());
    P.clearRect(0,0,w,w);
    for(let i=0;i<SLICES;i++){
      // Screen: 0° down, 90° right (forward), 180° up, 270° left (back).
      const a0=i*STEP,a1=a0+STEP,toScreen=a=>Math.PI/2-a*Math.PI/180;
      P.beginPath();P.moveTo(c,c);P.arc(c,c,r,toScreen(a0),toScreen(a1),true);P.closePath();
      P.fillStyle=sliceOn(sectors,i)?(sectors?'rgba(69,195,255,.75)':'rgba(69,195,255,.3)'):'#1b2430';P.fill();
      P.strokeStyle='#0d1117';P.lineWidth=1;P.stroke();
    }
    P.fillStyle='#9ba7b4';P.font='11px system-ui';P.textAlign='center';P.textBaseline='middle';
    P.fillText('down',c,w-8);P.fillText('up',c,8);P.fillText('fwd',w-12,c);P.fillText('back',14,c);
    P.beginPath();P.arc(c,c,5,0,Math.PI*2);P.fillStyle='#e6edf3';P.fill(); // The shoulder.
    const live=liveAngle();
    for(const [side,color] of [['left','#65d48a'],['right','#ffb84a']]){
      const a=live?.[side];if(a==null)continue;
      const t=a*Math.PI/180;P.beginPath();P.moveTo(c,c);P.lineTo(c+Math.sin(t)*r,c+Math.cos(t)*r);P.strokeStyle=color;P.lineWidth=2;P.stroke();
    }
    if(!sectors){P.fillStyle='#e6edf3';P.fillText('no gate',c,c+18);}
  }
  let paint=null;
  function sliceAt(e){
    const rect=pie.getBoundingClientRect(),x=(e.clientX-rect.left)/rect.width*pie.width-pie.width/2,y=(e.clientY-rect.top)/rect.height*pie.height-pie.height/2;
    if(Math.hypot(x,y)<8)return -1;
    const a=((Math.atan2(x,y)*180/Math.PI)+360)%360;
    return Math.floor(a/STEP)%SLICES;
  }
  function applySlice(i){
    if(i<0||!paint||paint.last===i)return;
    paint.last=i; // Avoid rebaking the mask and writing storage repeatedly within the same slice.
    edit(f=>{
      const sectors=sectorsOf(f);
      // Painting into an ungated pie starts from nothing lit, so the first click picks one direction.
      const on=Array.from({length:SLICES},(_,s)=>!!sectors&&sliceOn(sectors,s));
      on[i]=paint.value;f.sectors=slicesToSectors(on);
    });
  }
  pie.addEventListener('pointerdown',e=>{
    if(!initialized||!isOverwear())return;
    const i=sliceAt(e);if(i<0)return;
    const sectors=sectorsOf(current());
    paint={value:!(sectors&&sliceOn(sectors,i))};pie.setPointerCapture(e.pointerId);applySlice(i);
  });
  pie.addEventListener('pointermove',e=>{if(paint)applySlice(sliceAt(e));});
  const stop=()=>{paint=null;};pie.addEventListener('pointerup',stop);pie.addEventListener('pointercancel',stop);
  $('swmAllOn').onclick=()=>edit(f=>{f.sectors=[[0,360]];});
  $('swmAllOff').onclick=()=>edit(f=>{f.sectors=[];});
  $('swmNoGate').onclick=()=>edit(f=>{delete f.sectors;});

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
  },400);
  // Start only after the pie, status, and preview state exist, including the synchronous saved-draft path.
  refresh();
  (async()=>{
    let draft=null;try{draft=JSON.parse(localStorage.getItem(DRAFT)||'null');}catch(_){}
    config=normalize(draft||await loadRepo()||null);
    initialized=true;push();refresh();schedulePreview();
  })().catch(error=>note('Mask setup failed: '+(error?.message||error)));
})();
