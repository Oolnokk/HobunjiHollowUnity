// Native sprite wind rigidity authoring; deliberately independent of fitting grids and pin masks.
(function(){
'use strict';
const API=window.HobunjiPortraitWindMask;
function mount(options){
  const $=id=>document.getElementById(id),panel=$('windMaskDetails'),select=$('windMaskSprite'),stage=$('windMaskCanvas'),status=$('windMaskStatus');
  if(!API||!panel||!select||!stage||!status)return;
  const ctx=stage.getContext('2d',{willReadFrequently:true});
  const sim=window.HobunjiWindSimulationPreview?.mount({
    canvas:$('windSimCanvas'),paintCanvas:stage,enabled:$('windSimEnabled'),status:$('windSimStatus'),
    direction:$('windSimDirection'),yaw:$('windSimYaw'),strength:$('windSimStrength'),
    directionValue:$('windSimDirectionValue'),yawValue:$('windSimYawValue'),strengthValue:$('windSimStrengthValue'),projection:$('windSimProjection')
  }); // The same GPU warp as gameplay, with a separate authoring-only wind vector.
  const auto=$('windMaskAutomatic'),range=$('windMaskRadius'),rangeValue=$('windMaskRadiusValue'),brush=$('windMaskBrush'),tool=$('windMaskTool'),overlay=$('windMaskOverlay');
  let catalog={version:1,sprites:Object.create(null)},repository='',assets=[],current=null,generation=0,stroke=null,undo=[];
  let randomMode=false,randomResult=null,randomTicket=0; // Separate preview never writes source artwork or changes selection.
  let catalogRequest=null,catalogReady=false,mismatch=null; // Repo-level fetch survives sprite changes; mismatch allows explicit re-authoring.
  // Separate storage: changing a fitting grid, source species, or radius cannot overwrite painted rigidity.
  const storageKey=()=> 'hobunji_wind_masks_v1:'+repository;
  const message=text=>{status.textContent=text;};
  function persist(){
    if(!current||!current.dirty)return true;
    const {key,record,manual}=current;
    record.manualRuns=API.encodeManual(manual);
    catalog.sprites[key]=record;
    try{localStorage.setItem(storageKey(),JSON.stringify(catalog));current.dirty=false;return true;}
    catch(error){message('Local save failed; export the mask catalog before leaving: '+error.message);return false;}
  }
  function sync(){
    auto.disabled=range.disabled=brush.disabled=tool.disabled=overlay.disabled=!current||randomMode;
    $('windReturnSprite').hidden=!randomMode;
    $('windRandomCharacter').disabled=!catalogReady;
    select.disabled=randomMode;
    $('windMaskClear').disabled=$('windMaskUndo').disabled=$('windMaskSave').disabled=!current||randomMode;
    $('windMaskUndo').disabled=!current||!undo.length||randomMode;
    $('windMaskResetChanged').hidden=!mismatch;
    $('windMaskExport').disabled=!catalogReady;
    $('windMaskImport').disabled=!catalogReady;
    $('windMaskDefault').disabled=!current||randomMode;
    if(current){auto.checked=current.record.automatic;const r=current.record.radius??(current.prepared?API.resolveRadius(current.record,current.prepared):0);range.value=String(Math.max(0,r));rangeValue.textContent=r<0?'No soft origin':r+' px';}
  }
  function draw(){
    if(randomMode){if(randomResult){const {canvas,mask}=randomResult;ctx.clearRect(0,0,stage.width,stage.height);ctx.drawImage(canvas,0,0);if(sim?.isEnabled())sim.setSource(canvas,mask);}return;}
    if(!current)return;
    const {image,alpha,rgba,record,manual}=current;
    const w=record.width,h=record.height;
    ctx.clearRect(0,0,w,h);ctx.drawImage(image,0,0);
    if(record.automatic&&!current.prepared)current.prepared=API.prepareAutomatic(rgba,w,h); // One ink-origin flood per sprite, not per slider or brush move.
    const mask=API.buildMask(rgba,w,h,record,current.prepared,manual);
    if(record.automatic){const r=API.resolveRadius(record,current.prepared);range.value=String(Math.max(0,r));rangeValue.textContent=r<0?'No soft origin':r+' px';}
    let rigid=0,visible=0;for(let i=0;i<mask.length;i++){if(alpha[i]>API.ALPHA_THRESHOLD)visible++;if(mask[i])rigid++;}
    const hardness=visible?(100*rigid/visible).toFixed(1):'—';
    let materialRigid=0,materialCount=0;
    if(current.prepared)for(let i=0;i<mask.length;i++)if(alpha[i]>=API.OPAQUE_THRESHOLD&&!current.prepared.ink[i]){materialCount++;if(mask[i])materialRigid++;}
    const materialHardness=materialCount?(100*materialRigid/materialCount).toFixed(1):'—';
    $('windMaskCount').textContent=materialHardness+'% material rigid · '+hardness+'% total rigid (including ink) · '+(current.prepared?.seedCount??0)+' inner-contour origins · '+(current.prepared?.seamCount??0)+' join pixels'+(record.radius===null?' · default '+record.hardness+'%':' · custom radius');
    if(sim?.isEnabled())sim.setSource(image,mask);
    if(!overlay.checked)return;
    const tint=current.tint; // Reuse the overlay buffer instead of allocating an RGBA array on each brush movement.
    tint.data.fill(0);
    for(let i=0;i<mask.length;i++){
      const m=manual[i],o=i*4;
      if(alpha[i]<=API.ALPHA_THRESHOLD||(!mask[i]&&m!==-1&&(!record.automatic||m!==0)))continue;
      if(m===1){tint.data[o]=255;tint.data[o+1]=89;tint.data[o+2]=130;}
      else if(m===-1){tint.data[o]=83;tint.data[o+1]=172;tint.data[o+2]=255;}
      else if(mask[i]&&current.prepared?.seams[i]){tint.data[o]=171;tint.data[o+1]=143;tint.data[o+2]=255;} // Violet attachment guard; manual overrides take precedence.
      else if(mask[i]){tint.data[o]=70;tint.data[o+1]=226;tint.data[o+2]=139;}
      else{tint.data[o]=246;tint.data[o+1]=181;tint.data[o+2]=66;} // Amber shows automatic softness, including black origin pixels.
      tint.data[o+3]=135;
    }
    const layer=current.overlay;layer.getContext('2d').putImageData(tint,0,0);
    ctx.drawImage(layer,0,0);
  }
  function refresh(){
    if(!panel.open)return;
    randomMode=false;randomResult=null;randomTicket++;
    sim?.setActive(true);sim?.setSource(null,null);
    persist();const request=++generation;
    current=null;stroke=null;undo=[];mismatch=null;ctx.clearRect(0,0,stage.width,stage.height);
    const nextRepo=options.repoBase();
    if(repository!==nextRepo){
      repository=nextRepo;catalog={version:1,sprites:Object.create(null)};catalogRequest=null;catalogReady=false;
      try{
        const saved=localStorage.getItem(storageKey());
        if(saved)catalog=API.normalizeCatalog(JSON.parse(saved));
      }catch(error){message('Could not restore local wind masks: '+error.message);}
    }
    const previous=select.value,seen=new Set();
    assets=options.getAssets().filter(asset=>{const key=API.assetKey(asset.path);if(!key||seen.has(key))return false;seen.add(key);return true;});
    select.replaceChildren();
    for(const asset of assets){const option=document.createElement('option');option.value=API.assetKey(asset.path);option.textContent=asset.label+' — '+asset.path;select.append(option);}
    if(assets.some(asset=>API.assetKey(asset.path)===previous))select.value=previous;
    sync();
    // Merge checked-in records before permitting edits or exports. A sprite change
    // must not cancel catalog hydration, and a previous repository may not install data.
    if(!catalogRequest){
      const owner=catalog;
      catalogRequest=Promise.resolve().then(()=>options.fetchCatalog()).then(raw=>{
        if(catalog!==owner)return;
        const incoming=API.normalizeCatalog(raw);
        for(const [key,record] of Object.entries(incoming.sprites))if(!owner.sprites[key])owner.sprites[key]=record;
      }).catch(error=>{if(catalog===owner)message('Repository mask catalog unavailable: '+error.message);})
        .finally(()=>{if(catalog===owner){catalogReady=true;sync();}});
    }
    if(!assets.length){message('No authored PNGs for this selection yet.');return;}
    loadSelected();
  }
  async function loadSelected(){
    sim?.setSource(null,null);
    persist();const request=++generation;
    current=null;stroke=null;undo=[];mismatch=null;sync();ctx.clearRect(0,0,stage.width,stage.height);
    const key=select.value,asset=assets.find(item=>API.assetKey(item.path)===key);
    if(!asset)return;
    message('Loading native source PNG and mask catalog…');
    try{
      await catalogRequest;
      if(request!==generation)return;
      const image=await options.loadAsset(asset.path);
      if(request!==generation)return;
      const width=image.naturalWidth||image.width,height=image.naturalHeight||image.height;
      const saved=catalog.sprites[key];
      if(saved&&(saved.width!==width||saved.height!==height)){
        mismatch={key};sync();message('Saved mask dimensions differ from this PNG. Export a backup, then choose Reset changed sprite to re-author it.');return;
      }
      const record=saved?API.normalizeRecord(saved):API.defaultRecord(width,height,asset.hardness);
      stage.width=width;stage.height=height;stage.style.setProperty('--wind-ar',String(width/height));ctx.imageSmoothingEnabled=false;
      ctx.drawImage(image,0,0);
      const rgba=ctx.getImageData(0,0,width,height).data,alpha=API.alphaFromRGBA(rgba,width,height);
      current={key,image,record,alpha,rgba,defaultHardness:asset.hardness===100?100:95,dirty:false,prepared:null,manual:API.decodeManual(record),tint:ctx.createImageData(width,height),overlay:Object.assign(document.createElement('canvas'),{width,height})};
      sync();draw();message(width+' × '+height+' native pixels. Green: rigid; amber: automatic softness; violet: attachment guard; pink/blue: manual overrides.');
    }catch(error){if(request===generation)message('Wind mask: '+error.message);}
  }
  function remember(){if(!current)return;undo.push(current.manual.slice());if(undo.length>20)undo.shift();sync();}
  function position(event){
    const r=stage.getBoundingClientRect();
    // Pointer capture can send coordinates far outside the canvas. Bound the interpolated stroke work.
    return {x:Math.max(-32,Math.min(stage.width+32,(event.clientX-r.left)*stage.width/Math.max(1,r.width)-.5)),y:Math.max(-32,Math.min(stage.height+32,(event.clientY-r.top)*stage.height/Math.max(1,r.height)-.5))};
  }
  function paint(from,to){
    if(!current)return;
    const {record,manual,alpha}=current,r=Math.max(1,Number(brush.value)||1),value=Number(tool.value);
    const steps=Math.max(1,Math.ceil(Math.hypot(to.x-from.x,to.y-from.y)/Math.max(1,r*.5)));
    for(let i=0;i<=steps;i++){const t=i/steps;API.stamp(manual,record.width,record.height,from.x+(to.x-from.x)*t,from.y+(to.y-from.y)*t,r,value,alpha);}
    current.dirty=true;draw();
  }
  stage.addEventListener('pointerdown',event=>{
    if(randomMode||!current||stroke||event.button>0)return;
    event.preventDefault();remember();const point=position(event);stroke={id:event.pointerId,point};stage.setPointerCapture(event.pointerId);paint(point,point);
  });
  stage.addEventListener('pointermove',event=>{
    if(!stroke||event.pointerId!==stroke.id||!current)return;
    const point=position(event);paint(stroke.point,point);stroke.point=point;
  });
  function finish(event){if(!stroke||event.pointerId!==stroke.id)return;stroke=null;persist();}
  for(const type of ['pointerup','pointercancel','lostpointercapture'])stage.addEventListener(type,finish);
  auto.addEventListener('change',()=>{if(current){current.record.automatic=auto.checked;current.dirty=true;persist();draw();}});
  range.addEventListener('input',()=>{if(current){current.record.radius=Number(range.value);current.dirty=true;rangeValue.textContent=range.value+' px';draw();}});
  range.addEventListener('change',persist);
  $('windMaskDefault').addEventListener('click',()=>{if(current){current.record.automatic=true;current.record.radius=null;current.record.hardness=current.defaultHardness;current.dirty=true;persist();sync();draw();}});
  overlay.addEventListener('change',draw);
  $('windSimEnabled')?.addEventListener('change',draw);
  $('windRandomCharacter').addEventListener('click',async()=>{
    if(!catalogReady||!options.randomPortrait)return;
    persist();const ticket=++randomTicket;randomMode=true;randomResult=null;sim?.setSource(null,null);ctx.clearRect(0,0,stage.width,stage.height);sync();
    $('windRandomCharacter').disabled=true;message('Generating player-legal portrait…');
    try{
      const result=await options.randomPortrait(API.normalizeCatalog(catalog));
      if(ticket!==randomTicket||!panel.open)return;
      randomResult=result;stage.width=result.canvas.width;stage.height=result.canvas.height;
      stage.style.setProperty('--wind-ar',String(stage.width/stage.height));
      $('windSimEnabled').checked=true;draw();
      message('Random player: '+result.label);
      $('windMaskCount').textContent='Combined game portrait mask · source editing paused';
    }catch(error){if(ticket===randomTicket){randomMode=false;randomResult=null;await loadSelected();message('Random portrait: '+error.message);}}
    finally{if(ticket===randomTicket)sync();}
  });
  $('windReturnSprite').addEventListener('click',()=>{randomMode=false;randomResult=null;randomTicket++;loadSelected();});
  $('windMaskClear').addEventListener('click',()=>{if(current){remember();current.manual.fill(0);current.dirty=true;persist();draw();}});
  $('windMaskUndo').addEventListener('click',()=>{if(current&&undo.length){current.manual=undo.pop();current.dirty=true;persist();sync();draw();}});
  select.addEventListener('change',loadSelected);
  panel.addEventListener('toggle',()=>{if(panel.open)refresh();else{randomMode=false;randomResult=null;randomTicket++;sim?.setActive(false);sim?.setSource(null,null);persist();generation++;current=null;stroke=null;sync();}});
  window.addEventListener('hobunji-clothing-fit-assets-refreshed',refresh);
  // Invalidate immediately when a selection changes; a pending image must never paint into the new selection.
  options.selectionControls.forEach(control=>control?.addEventListener('change',()=>{randomMode=false;randomResult=null;randomTicket++;sim?.setSource(null,null);persist();generation++;current=null;stroke=null;mismatch=null;sync();message('Waiting for selected sprite artwork…');}));
  $('windMaskResetChanged').addEventListener('click',()=>{
    if(!mismatch||!window.confirm('Replace this incompatible mask? Export a backup first if you need the original paint.'))return;
    delete catalog.sprites[mismatch.key];mismatch=null;
    try{localStorage.setItem(storageKey(),JSON.stringify(catalog));}catch(error){message('Reset is only in memory: '+error.message);}
    loadSelected();
  });
  $('windMaskSave').addEventListener('click',()=>{if(current){current.dirty=true;if(persist())message('Saved this sprite mask. Export the catalog to install it in the game.');}});
  $('windMaskExport').addEventListener('click',()=>{
    persist();const url=URL.createObjectURL(new Blob([JSON.stringify(catalog,null,2)+'\n'],{type:'application/json'}));
    const a=document.createElement('a');a.href=url;a.download='portrait-wind-masks.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    message('Exported catalog. Install it at docs/config/portrait-wind-masks.json.');
  });
  $('windMaskImport').addEventListener('change',async event=>{
    const file=event.target.files?.[0];if(!file||!catalogReady)return;
    try{
      const request=generation,incoming=API.normalizeCatalog(JSON.parse(await file.text()));
      if(request!==generation)return;
      persist();Object.assign(catalog.sprites,incoming.sprites);current=null;
      try{localStorage.setItem(storageKey(),JSON.stringify(catalog));}catch(error){message('Imported into memory; local storage failed. Export a backup: '+error.message);}
      await loadSelected();
    }catch(error){message('Import failed: '+error.message);}finally{event.target.value='';}
  });
  sync();if(panel.open)refresh();
}
window.HobunjiWindMaskEditor=Object.freeze({mount});
})();
