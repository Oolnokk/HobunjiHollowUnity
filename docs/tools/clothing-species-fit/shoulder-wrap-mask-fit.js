// Clothing fitter: fitted shoulder-wrap mask and editable overwear contour intersection gate.
// The 200×200 canonical front-artwork contour is stored as compact pixel runs, separately from clothing art.
// Loaded by loader.js after the core editor; talks to it only through window.ClothingSpeciesFitTool.
(function(){
  'use strict';
  const DRAFT='hobunji_overwear_shoulder_wrap_fit_draft_v1';
  const LOCAL_DB_KEY='hobunji_local_db_override_v1_overwearShoulderWrapFit'; // LocalDBOverrides envelope {savedAt, data}.
  const SCHEMA='hobunji_overwear_shoulder_wrap_fit.v1';
  const N=200; // Canonical front artwork outline resolution; shared with the runtime.
  const SLIDERS=[['x','X (canvas)',-.3,.3,.002,0],['y','Y (canvas)',-.3,.3,.002,0],['scaleX','Scale X',.3,2.5,.01,1],['scaleY','Scale Y',.3,2.5,.01,1],
    ['skewX','Skew X (°)',-60,60,.5,0],['skewY','Skew Y (°)',-60,60,.5,0],['rot','Rotate (°)',-90,90,.5,0]];
  const M=()=>window.HobunjiOverwearHandOcclusion;
  const T=window.ClothingSpeciesFitTool;
  if(!T?.wrapMaskContext)return;
  const ctx=()=>T.wrapMaskContext();
  const anchor=document.getElementById('recipeSection');
  if(!anchor)return;
  const host=document.createElement('section');host.id='shoulderWrapMaskSection';
  host.innerHTML='<h2>Overwear: arm-driven fabric</h2>'+
    '<div class="small">Kenkari / rakakoan overwear uses two independently deforming fabric halves. The blue boundary controls contact: an arm crossing it lifts and gathers its half of the fabric. Erase the intended arm opening: the unpainted edge is drawn toward the shoulder and arm line during deformation. Stationary fabric stencils the wings.</div>'+
    '<div id="swmKey" class="small"></div>'+
    '<div class="row"><label class="small"><input id="swmSpecies" type="checkbox" checked> only for this target species + gender</label><label class="small"><input id="swmShow" type="checkbox"> show fallback stencil in 2D</label></div>'+
    '<details><summary>Legacy shoulder-wrap stencil fit (fallback only)</summary>'+SLIDERS.map(([k,label,min,max,step,def])=>'<div class="field"><label for="swm_'+k+'">'+label+'</label><div class="row"><input id="swm_'+k+'" type="range" min="'+min+'" max="'+max+'" step="'+step+'" value="'+def+'"><input id="swm_'+k+'Number" type="number" min="'+min+'" max="'+max+'" step="'+step+'" value="'+def+'" aria-label="'+label+'"></div></div>') .join('')+'</details>'+
    '<div class="field"><label>Overwear fabric contact outline</label>'+
      '<div class="row"><label><input id="swmEditGate" type="checkbox" checked> Edit blue outline on workspace</label></div>'+
      '<div class="row"><label for="swmBrushMode">Brush</label><select id="swmBrushMode"><option value="erase">Erase</option><option value="restore">Restore generated outline</option></select><input id="swmBrushSize" aria-label="Brush radius" type="range" min="1" max="20" value="5"></div>'+
      '<div class="small">Blue outline = active boundary. Green arm line = fabric deformation; orange = stationary fabric (stencil). Erase the boundary section that should follow the arm line. Uncheck editing to use the cloth grid.</div>'+
      '<div class="field"><label for="swmRadius">Influence radius (% of portrait width)</label><div class="row"><input id="swmRadius" type="range" min="2" max="100" step="1" value="35"><output id="swmRadiusValue">35%</output></div></div>'+
      '<div class="row"><label for="swmMotion">3D arm animation</label><select id="swmMotion"><option value="cycle">Cycle dance moves</option><option value="idle">Idle / pause</option><option value="raise-reach">Raise + reach</option><option value="tpose-jiggle">T-pose jiggle</option><option value="overhead-punch">Overhead punch</option><option value="sweep">Full angular sweep</option></select></div>'+
      '<div id="swmMotionStatus" class="small"></div><div id="swmFabricStatus" class="small"></div>'+
      '<div class="row"><button type="button" id="swmAllOn">Regenerate outline</button><button type="button" id="swmAllOff">Erase all</button><button type="button" id="swmNoGate">Use automatic outline</button></div></div>'+
    '<div class="row"><button type="button" id="swmReset">Reset this piece</button><button type="button" id="swmSave">Use in game (local database)</button></div>'+
    '<div class="row"><button type="button" id="swmDownload">Download JSON</button><button type="button" id="swmImport">Import JSON</button><button type="button" id="swmRevert">Revert to repo file</button><input id="swmFile" type="file" accept=".json,application/json" hidden></div>'+
    '<div id="swmStatus" class="small" aria-live="polite"></div>';
  anchor.after(host);
  const $=id=>document.getElementById(id);

  // ---- Data ----
  let config={schema:SCHEMA,fits:{}};
  const normalize=raw=>M()?.normalizeFitConfig?M().normalizeFitConfig(raw):{schema:SCHEMA,fits:{...(raw?.fits||{})}};
  function persist(){try{localStorage.setItem(DRAFT,JSON.stringify(config));}catch(_){}}
  function openingRuns(bits){ // Record the actual pixels erased in the fitter, not a re-derived approximation.
    const erased=baseBits.slice();for(let i=0;i<erased.length;i++)if(bits[i])erased[i]=0;
    return M().encodeOutline(erased);
  }
  function push(){
    const runtime=M();if(!runtime)return;
    const c=ctx(),g=garment();
    if(baseBits&&outlineIdentity===selectionIdentity()&&g){
      const exact=String(g.id).toLowerCase()+'::'+String(c.species).toLowerCase().replace(/_/g,'-')+'::'+String(c.gender).toLowerCase();
      runtime.setWrapFitConfig({...config,fits:{...config.fits,[exact]:{...(current()||{}),outline:runtime.encodeOutline(activeBits||baseBits),outlineOpening:openingRuns(activeBits||baseBits)}}});
    }else runtime.setWrapFitConfig(config);
  } // Transient fitted contour drives preview; only explicit edits enter the saved config.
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
  function current(){const k=key(),id=String(garment()?.id||'').toLowerCase(),c=ctx();return config.fits[k]||($('swmSpecies').checked?config.fits[id+'::'+String(c.species).toLowerCase().replace(/_/g,'-')]:null)||config.fits[id]||config.fits['*']||null;}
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

  // ---- Editable contour in the exact fitting workspace ----
  const stage=$('stage'),shell=stage.parentElement;
  shell.style.position='relative';
  const outlineCanvas=document.createElement('canvas');outlineCanvas.id='swmOutline';outlineCanvas.setAttribute('aria-label','Editable blue overwear outline');
  outlineCanvas.style.cssText='position:absolute;z-index:2;image-rendering:auto;cursor:crosshair;touch-action:none;background:transparent;';shell.appendChild(outlineCanvas);
  const P=outlineCanvas.getContext('2d'),blue=document.createElement('canvas');blue.width=blue.height=N;
  const B=blue.getContext('2d'); // Cached outline raster; update only when generation or brush changes it.
  let baseBits=null,activeBits=null,outlineIdentity='',outlineToken=0,outlineRevision=null,outlineFrame=null,stroke=null;
  let outlinePending=false,lastOutlineAttempt=0; // Retry incomplete loading at most twice per second.
  function selectionIdentity(){const c=ctx();return [key(),c.species,c.gender,c.region].join('|');}
  function updateBlue(){
    const pixels=B.createImageData(N,N);
    if(activeBits)for(let i=0;i<activeBits.length;i++)if(activeBits[i]){pixels.data[i*4]=0;pixels.data[i*4+1]=155;pixels.data[i*4+2]=255;pixels.data[i*4+3]=255;}
    B.putImageData(pixels,0,0);
  }
  function loadActive(){
    const runs=current()?.outline;
    activeBits=Array.isArray(runs)?M()?.decodeOutline(runs)?.slice()||null:baseBits?.slice()||null;
    updateBlue();
  }
  async function buildOutline(){
    const id=selectionIdentity(),revision=ctx().outlineRevision,token=++outlineToken;
    if(!initialized||!isOverwear()||ctx().region==='headwear'||!M()?.outlineFromCanvas)return;
    outlinePending=true;lastOutlineAttempt=performance.now();
    try{
      const source=await T.wrapOutlineSource();
      if(token!==outlineToken||id!==selectionIdentity()||revision!==ctx().outlineRevision||!source)return;
      baseBits=M().outlineFromCanvas(source);outlineIdentity=id;outlineRevision=revision;loadActive();push();drawOutline();
    }catch(error){if(token===outlineToken)note('Outline unavailable: '+(error?.message||error));}
    finally{if(token===outlineToken)outlinePending=false;}
  }
  function drawOutline(){
    const visible=initialized&&isOverwear()&&ctx().region!=='headwear'&&['kenkari','rakakoan'].includes(ctx().species)&&$('swmEditGate').checked;
    outlineCanvas.hidden=!visible;outlineFrame=null;
    if(!visible)return;
    const rect=stage.getBoundingClientRect(),parentRect=shell.getBoundingClientRect();
    Object.assign(outlineCanvas.style,{left:(rect.left-parentRect.left-shell.clientLeft+shell.scrollLeft)+'px',top:(rect.top-parentRect.top-shell.clientTop+shell.scrollTop)+'px',width:rect.width+'px',height:rect.height+'px'});
    if(outlineCanvas.width!==stage.width)outlineCanvas.width=stage.width;if(outlineCanvas.height!==stage.height)outlineCanvas.height=stage.height;
    P.clearRect(0,0,outlineCanvas.width,outlineCanvas.height);
    const frame=T.wrapOutlineFrame?.();if(!frame||outlineIdentity!==selectionIdentity()||!activeBits)return;
    outlineFrame=frame;P.imageSmoothingEnabled=false;P.drawImage(blue,frame.x,frame.y,frame.w,frame.h);
    const segments=T.wrapGateProjection?.();
    for(const side of ['left','right']){
      const a=segments?.[side]?.center,b=segments?.[side]?.grip;if(!a||!b)continue;
      const hit=M().outlineIntersects(activeBits,a.x,a.y,b.x,b.y);
      P.beginPath();P.moveTo(frame.x+a.x*frame.w,frame.y+a.y*frame.h);P.lineTo(frame.x+b.x*frame.w,frame.y+b.y*frame.h);P.lineWidth=1.4;P.strokeStyle=hit?'#65ff8b':'#ffb84a';P.stroke();
    }
  }
  function brushPoint(e){
    if(!outlineFrame)return null;
    const rect=outlineCanvas.getBoundingClientRect(),f=outlineFrame;
    return {x:((e.clientX-rect.left)/rect.width*outlineCanvas.width-f.x)*N/f.w,y:((e.clientY-rect.top)/rect.height*outlineCanvas.height-f.y)*N/f.h};
  }
  function dab(x,y){
    const radius=Number($('swmBrushSize').value),restore=$('swmBrushMode').value==='restore';
    let changed=false;
    for(let py=Math.max(0,Math.floor(y-radius));py<=Math.min(N-1,Math.ceil(y+radius));py++)
      for(let px=Math.max(0,Math.floor(x-radius));px<=Math.min(N-1,Math.ceil(x+radius));px++){
        if((px+.5-x)**2+(py+.5-y)**2>radius*radius)continue;
        const i=py*N+px,value=restore?baseBits[i]:0;if(activeBits[i]!==value){activeBits[i]=value;changed=true;}
      }
    return changed;
  }
  function paintTo(point){
    if(!point||!stroke||stroke.id!==selectionIdentity()||!baseBits||!activeBits)return;
    const old=stroke.last||point,steps=Math.max(1,Math.ceil(Math.hypot(point.x-old.x,point.y-old.y)/2));let changed=false;
    for(let i=1;i<=steps;i++)changed=dab(old.x+(point.x-old.x)*i/steps,old.y+(point.y-old.y)*i/steps)||changed;
    stroke.last=point;
    if(changed){stroke.changed=true;updateBlue();push();drawOutline();}
  }
  function commitOutline(bits){
    if(!bits||!M())return;
    edit(f=>{f.outline=M().encodeOutline(bits);f.outlineOpening=openingRuns(bits);delete f.outlineAuto;delete f.sectors;},true);
  }
  outlineCanvas.addEventListener('pointerdown',e=>{
    if(!outlineFrame||!activeBits||!baseBits||!initialized||!isOverwear()||outlinePending)return;
    stroke={id:selectionIdentity(),last:null,changed:false,pointer:e.pointerId};outlineCanvas.setPointerCapture(e.pointerId);paintTo(brushPoint(e));e.preventDefault();
  });
  outlineCanvas.addEventListener('pointermove',e=>{if(stroke?.pointer===e.pointerId)paintTo(brushPoint(e));});
  function endStroke(e){
    if(!stroke||stroke.pointer!==e.pointerId)return;
    const commit=stroke.changed&&stroke.id===selectionIdentity();stroke=null;if(commit)commitOutline(activeBits);
  }
  outlineCanvas.addEventListener('pointerup',endStroke);outlineCanvas.addEventListener('pointercancel',endStroke);outlineCanvas.addEventListener('lostpointercapture',endStroke);
  $('swmEditGate').onchange=drawOutline;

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
  $('swmRadius').oninput=()=>{const v=Number($('swmRadius').value);$('swmRadiusValue').textContent=v+'%';edit(f=>{f.influenceRadius=v/100;},true);};
  $('swmMotion').onchange=()=>{motionStart=performance.now();syncMotion();};
  new ResizeObserver(drawOutline).observe(stage);
  $('swmAllOn').onclick=()=>{if(baseBits){activeBits=baseBits.slice();updateBlue();commitOutline(activeBits);}};
  $('swmAllOff').onclick=()=>{if(baseBits){activeBits=new Uint8Array(N*N);updateBlue();commitOutline(activeBits);}};
  $('swmNoGate').onclick=()=>{if(baseBits){activeBits=baseBits.slice();updateBlue();edit(f=>{delete f.outline;delete f.outlineOpening;delete f.sectors;f.outlineAuto=true;},true);loadActive();push();drawOutline();}};

  // ---- Buttons ----
  $('swmReset').onclick=()=>{const k=key();if(!k)return;delete config.fits[k];loadActive();persist();push();refresh();schedulePreview();note('Reset '+k+'.');};
  $('swmSpecies').onchange=()=>{refresh();schedulePreview();};
  $('swmShow').onchange=()=>T.redraw();
  $('swmSave').onclick=()=>{
    try{localStorage.setItem(LOCAL_DB_KEY,JSON.stringify({savedAt:Date.now(),data:normalize(config)}));note('Saved to the local database. In the game: save-select screen → Database Source → Local.');}
    catch(error){note('Could not save: '+error.message);}
  };
  $('swmDownload').onclick=()=>{
    const out={...normalize(config),note:'Per-overwear fallback stencil placement and edited fabric-contact contour of the shoulder-wrap wing mask (js/overwear-hand-occlusion.js), authored in tools/clothing-species-fit.'};
    const url=URL.createObjectURL(new Blob([JSON.stringify(out,null,2)+'\n'],{type:'application/json'}));
    const a=document.createElement('a');a.href=url;a.download='overwear-shoulder-wrap-fit.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    note('Downloaded. Commit it as docs/config/overwear-shoulder-wrap-fit.json to ship it.');
  };
  $('swmImport').onclick=()=>$('swmFile').click();
  $('swmFile').onchange=async()=>{
    try{const f=$('swmFile').files[0];if(!f)return;if(f.size>1e6)throw Error('File too large');config=normalize(JSON.parse(await f.text()));loadActive();persist();push();refresh();schedulePreview();note('Imported.');}
    catch(error){note('Import failed: '+error.message);}finally{$('swmFile').value='';}
  };
  $('swmRevert').onclick=async()=>{
    if(!confirm('Discard the draft and reload config/overwear-shoulder-wrap-fit.json?'))return;
    localStorage.removeItem(DRAFT);config=normalize(await loadRepo());loadActive();push();refresh();schedulePreview();note('Reverted to the repo file.');
  };

  // ---- Status ----
  let message='';
  function note(text){message=text;refresh();}
  function refresh(){
    const g=garment(),f=current()||{};
    const usable=initialized&&isOverwear();
    for(const el of host.querySelectorAll('input,button,select'))el.disabled=!initialized||(!usable&&!['swmShow','swmDownload','swmImport','swmRevert','swmFile','swmSave'].includes(el.id));
    $('swmKey').textContent=!g?'Pick an overwear piece.':usable?'Editing '+(key()||'')+(config.fits[key()]?'':current()?' (inherits '+String(g.id).toLowerCase()+')':' (automatic garment outline)'):g.label+' is not overwear: the wing mask only applies under overwear.';
    for(const [k,,,,,def] of SLIDERS){const v=f[k]??def;$('swm_'+k).value=v;$('swm_'+k+'Number').value=v;}
    $('swmRadius').value=Math.round((f.influenceRadius??.35)*100);$('swmRadiusValue').textContent=$('swmRadius').value+'%';
    drawOutline();
    $('swmStatus').textContent=(M()?.previewShoulderWrapMask?'':'Runtime module not loaded yet (the 3D runtime loads it). ')+message;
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
  // Follow selection and fitted-raster changes; redraw the lightweight arm overlay at 10 Hz.
  let lastSelection='';
  setInterval(()=>{
    if(!initialized)return;
    const c=ctx(),sel=[selectionIdentity(),!!M()?.outlineFromCanvas].join('|');
    if(sel!==lastSelection){lastSelection=sel;outlineToken++;outlinePending=false;lastOutlineAttempt=0;baseBits=activeBits=null;outlineIdentity='';outlineRevision=null;updateBlue();push();refresh();schedulePreview();}
    if(!stroke&&!outlinePending&&isOverwear()&&M()?.outlineFromCanvas&&outlineRevision!==c.outlineRevision&&performance.now()-lastOutlineAttempt>500)buildOutline();
    drawOutline();syncMotion();
    const fabric=c.rig?.userData?.hobunjiOverwearFabric?.debug?.();
    const status=fabric?.active?'Fabric / stencil · left '+Math.round(fabric.amounts[0]*100)+'% · right '+Math.round(fabric.amounts[1]*100)+'%':fabric?.error?'Fabric error: '+fabric.error:'Fabric: waiting for split portrait / legacy fallback';
    const output=$('swmFabricStatus');if(output.textContent!==status)output.textContent=status;
  },100);
  // Start only after the outline, status, and preview state exist, including the synchronous saved-draft path.
  refresh();
  (async()=>{
    let draft=null;try{draft=JSON.parse(localStorage.getItem(DRAFT)||'null');}catch(_){}
    config=normalize(draft||await loadRepo()||null);
    initialized=true;push();refresh();schedulePreview();
  })().catch(error=>note('Mask setup failed: '+(error?.message||error)));
})();
