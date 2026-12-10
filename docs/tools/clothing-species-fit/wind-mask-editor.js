// Native sprite wind rigidity authoring; deliberately independent of fitting grids and pin masks.
(function(){
'use strict';
const API=window.HobunjiPortraitWindMask;
function mount(options){
  const $=id=>document.getElementById(id),panel=$('windMaskDetails'),select=$('windMaskSprite'),stage=$('windMaskCanvas'),status=$('windMaskStatus');
  if(!API||!panel||!select||!stage||!status)return;
  const ctx=stage.getContext('2d',{willReadFrequently:true});
  const auto=$('windMaskAutomatic'),range=$('windMaskRadius'),rangeValue=$('windMaskRadiusValue'),brush=$('windMaskBrush'),tool=$('windMaskTool'),overlay=$('windMaskOverlay');
  let catalog={version:1,sprites:Object.create(null)},repository='',assets=[],current=null,generation=0,stroke=null,undo=[];
  // Separate storage: changing a fitting grid, source species, or radius cannot overwrite painted rigidity.
  const storageKey=()=> 'hobunji_wind_masks_v1:'+repository;
  const message=text=>{status.textContent=text;};
  function persist(){
    if(!current||!current.dirty)return;
    const {key,record,manual}=current;
    record.manualRuns=API.encodeManual(manual);
    catalog.sprites[key]=record;
    try{localStorage.setItem(storageKey(),JSON.stringify(catalog));current.dirty=false;}
    catch(error){message('Local save failed; export the mask catalog before leaving: '+error.message);}
  }
  function sync(){
    auto.disabled=range.disabled=brush.disabled=tool.disabled=overlay.disabled=!current;
    $('windMaskClear').disabled=$('windMaskUndo').disabled=$('windMaskSave').disabled=!current;
    $('windMaskUndo').disabled=!current||!undo.length;
    if(current){auto.checked=current.record.automatic;range.value=String(current.record.radius);rangeValue.textContent=current.record.radius+' px';}
  }
  function draw(){
    if(!current)return;
    const {image,alpha,distance,record,manual}=current;
    const w=record.width,h=record.height;
    ctx.clearRect(0,0,w,h);ctx.drawImage(image,0,0);
    if(!overlay.checked)return;
    const mask=API.buildMask(alpha,w,h,record,distance,manual);
    const tint=ctx.createImageData(w,h);
    let count=0;
    for(let i=0;i<mask.length;i++){
      const m=manual[i],o=i*4;
      if(mask[i])count++;
      if(alpha[i]<=API.ALPHA_THRESHOLD||(!mask[i]&&m!==-1))continue;
      if(m===1){tint.data[o]=255;tint.data[o+1]=89;tint.data[o+2]=130;}
      else if(m===-1){tint.data[o]=83;tint.data[o+1]=172;tint.data[o+2]=255;}
      else{tint.data[o]=70;tint.data[o+1]=226;tint.data[o+2]=139;}
      tint.data[o+3]=135;
    }
    const layer=current.overlay;layer.getContext('2d').putImageData(tint,0,0);
    ctx.drawImage(layer,0,0);$('windMaskCount').textContent=count+' rigid pixels';
  }
  function refresh(){
    if(!panel.open)return;
    persist();const request=++generation;
    current=null;stroke=null;undo=[];sync();ctx.clearRect(0,0,stage.width,stage.height);
    const nextRepo=options.repoBase();
    if(repository!==nextRepo){
      repository=nextRepo;catalog={version:1,sprites:Object.create(null)};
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
    if(!assets.length){message('No authored PNGs for this selection yet.');return;}
    // Merge checked-in records without erasing local edits; the request guard prevents stale repo installs.
    options.fetchCatalog().then(raw=>{
      if(request!==generation||repository!==nextRepo)return;
      const incoming=API.normalizeCatalog(raw);
      for(const [key,record] of Object.entries(incoming.sprites))if(!catalog.sprites[key])catalog.sprites[key]=record;
      loadSelected();
    }).catch(()=>{if(request===generation)loadSelected();});
  }
  async function loadSelected(){
    persist();const request=++generation;
    current=null;stroke=null;undo=[];sync();ctx.clearRect(0,0,stage.width,stage.height);
    const key=select.value,asset=assets.find(item=>API.assetKey(item.path)===key);
    if(!asset)return;
    message('Loading native source PNG…');
    try{
      const image=await options.loadAsset(asset.path);
      if(request!==generation)return;
      const width=image.naturalWidth||image.width,height=image.naturalHeight||image.height;
      const saved=catalog.sprites[key];
      if(saved&&(saved.width!==width||saved.height!==height))throw new Error('Saved mask dimensions differ from this PNG. Export your old catalog before replacing its record.');
      const record=saved?API.normalizeRecord(saved):{width,height,automatic:true,radius:4,manualRuns:[]};
      stage.width=width;stage.height=height;ctx.imageSmoothingEnabled=false;
      ctx.drawImage(image,0,0);
      const alpha=API.alphaFromRGBA(ctx.getImageData(0,0,width,height).data,width,height);
      current={key,image,record,alpha,dirty:false,distance:API.distanceSquared(alpha,width,height),manual:API.decodeManual(record),overlay:Object.assign(document.createElement('canvas'),{width,height})};
      sync();draw();message(width+' × '+height+' native pixels. Green: automatic; pink: manually rigid; blue: manually flexible.');
    }catch(error){if(request===generation)message('Wind mask: '+error.message);}
  }
  function remember(){if(!current)return;undo.push(current.manual.slice());if(undo.length>20)undo.shift();sync();}
  function position(event){
    const r=stage.getBoundingClientRect();
    return {x:(event.clientX-r.left)*stage.width/Math.max(1,r.width)-.5,y:(event.clientY-r.top)*stage.height/Math.max(1,r.height)-.5};
  }
  function paint(from,to){
    if(!current)return;
    const {record,manual,alpha}=current,r=Math.max(1,Number(brush.value)||1),value=Number(tool.value);
    const steps=Math.max(1,Math.ceil(Math.hypot(to.x-from.x,to.y-from.y)/Math.max(1,r*.5)));
    for(let i=0;i<=steps;i++){const t=i/steps;API.stamp(manual,record.width,record.height,from.x+(to.x-from.x)*t,from.y+(to.y-from.y)*t,r,value,alpha);}
    current.dirty=true;draw();
  }
  stage.addEventListener('pointerdown',event=>{
    if(!current||stroke||event.button>0)return;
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
  overlay.addEventListener('change',draw);
  $('windMaskClear').addEventListener('click',()=>{if(current){remember();current.manual.fill(0);current.dirty=true;persist();draw();}});
  $('windMaskUndo').addEventListener('click',()=>{if(current&&undo.length){current.manual=undo.pop();current.dirty=true;persist();sync();draw();}});
  select.addEventListener('change',loadSelected);
  panel.addEventListener('toggle',()=>{if(panel.open)refresh();else{persist();generation++;current=null;stroke=null;sync();}});
  window.addEventListener('hobunji-clothing-fit-assets-refreshed',refresh);
  // Invalidate immediately when a selection changes; a pending image must never paint into the new selection.
  options.selectionControls.forEach(control=>control?.addEventListener('change',()=>{persist();generation++;current=null;stroke=null;sync();message('Waiting for selected sprite artwork…');}));
  $('windMaskSave').addEventListener('click',()=>{if(current){current.dirty=true;persist();message('Saved this sprite mask. Export the catalog to install it in the game.');}});
  $('windMaskExport').addEventListener('click',()=>{
    persist();const url=URL.createObjectURL(new Blob([JSON.stringify(catalog,null,2)+'\n'],{type:'application/json'}));
    const a=document.createElement('a');a.href=url;a.download='portrait-wind-masks.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    message('Exported catalog. Install it at docs/config/portrait-wind-masks.json.');
  });
  $('windMaskImport').addEventListener('change',async event=>{
    const file=event.target.files?.[0];if(!file)return;
    try{
      const request=generation,incoming=API.normalizeCatalog(JSON.parse(await file.text()));
      if(request!==generation)return;
      persist();Object.assign(catalog.sprites,incoming.sprites);current=null;
      localStorage.setItem(storageKey(),JSON.stringify(catalog));await loadSelected();
    }catch(error){message('Import failed: '+error.message);}finally{event.target.value='';}
  });
  sync();if(panel.open)refresh();
}
window.HobunjiWindMaskEditor=Object.freeze({mount});
})();
