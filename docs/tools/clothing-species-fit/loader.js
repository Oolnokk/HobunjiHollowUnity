(async()=>{
  'use strict';
  window.__hobunjiFitLoaderStarted=true; // Disarms the page-level script-download watchdog.
  const status=document.getElementById('status'); // Bootstrap reports progress before the main editor has loaded.
  const banner=document.createElement('div'); // Independent status avoids overwriting repository/3D load diagnostics.
  banner.id='clothingFitBootstrapStatus';
  banner.setAttribute('role','status');
  banner.setAttribute('aria-live','polite');
  banner.style.cssText='margin:8px 0;padding:8px;border:1px solid #526173;border-radius:6px;font-size:12px;overflow-wrap:anywhere';
  status?.insertAdjacentElement('afterend',banner);
  let failed=false; // Once an error occurs, slower concurrent requests must not overwrite it with progress.
  const progress=(message)=>{if(!failed)banner.textContent=message;}; // Visible even when the app itself cannot initialize.
  async function fetchPart(name){
    const controller=new AbortController(); // Every individual module fetch has a bounded wait on mobile networks.
    const timer=setTimeout(()=>controller.abort(),15000);
    try{
      const response=await fetch(name,{cache:'default',signal:controller.signal});
      if(!response.ok)throw new Error(name+': HTTP '+response.status);
      return await response.text();
    }catch(error){
      if(error?.name==='AbortError')throw new Error(name+': request timed out after 15 seconds');
      throw new Error(name+': '+(error?.message||error));
    }finally{clearTimeout(timer);}
  }
  async function fetchParts(prefix,count,label){
    const output=new Array(count); // Preserve author-specified concatenation order despite concurrent network fetches.
    let cursor=0,complete=0;
    async function worker(){
      while(cursor<count){
        const i=cursor++;
        output[i]=await fetchPart(prefix+(i+1)+'.txt');
        complete++;
        progress('Loading '+label+': '+complete+'/'+count+' modules…');
      }
    }
    progress('Loading '+label+': 0/'+count+' modules…');
    await Promise.all(Array.from({length:Math.min(4,count)},worker));
    return output.join('');
  }
  // Overflow home for the fit autosave: localStorage is small and shared by every page on this host.
  const openStateDb=()=>new Promise((resolve,reject)=>{
    const request=indexedDB.open('hobunji_clothing_species_fit',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('state');
    request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
  });
  const stateRequest=async(mode,run)=>{
    const db=await openStateDb();
    try{return await new Promise((resolve,reject)=>{
      const tx=db.transaction('state',mode),request=run(tx.objectStore('state'));
      tx.oncomplete=()=>resolve(request.result);tx.onerror=tx.onabort=()=>reject(tx.error);
    });}finally{db.close();}
  };
  window.HobunjiFitStateStore={loaded:null,write:state=>stateRequest('readwrite',store=>store.put(state,'autosave'))};
  if(typeof indexedDB!=='undefined')try{
    window.HobunjiFitStateStore.loaded=await Promise.race([
      stateRequest('readonly',store=>store.get('autosave')),
      new Promise(resolve=>setTimeout(resolve,3000)) // A blocked database must not hold up the editor.
    ])||null;
  }catch(error){console.warn('Fit autosave database unavailable',error);}
  try{
    const spline=await fetchPart('headband-spline-fit.js'); // Load sprite-only spline math before the core editor.
    (0,eval)(spline);
    const contour=await fetchPart('contour-fit.js'); // Pure pixel fitter loads before the editor, independently of the optional 3D renderer.
    (0,eval)(contour);
    const beardHood=await fetchPart('../../js/beard-hood-cutout.js'); // The beard mask tool's hood-opening rim tracing, reused for hood-hole detection.
    (0,eval)(beardHood);
    const hoodHole=await fetchPart('hood-hole-deform.js'); // Pure hood-opening quad warp with distance falloff.
    (0,eval)(hoodHole);
    const silhouettePins=await fetchPart('silhouette-pins.js'); // Pure pinned-outline correction applied after the fit and hood-hole deform.
    (0,eval)(silhouettePins);
    const skinDeform=await fetchPart('skin-deform.js'); // Bone skin + deform tool; opens from its own button, any sprite.
    (0,eval)(skinDeform);
    const core=await fetchParts('app.part',12,'clothing fit editor');
    (0,eval)(core); // The 2D tool initializes immediately, independently of Three.js and patch author.
    const behind=await fetchParts('behind.part',5,'behind-sprite extension');
    (0,eval)(behind);
    const wrapMask=await fetchPart('shoulder-wrap-mask-fit.js'); // Per-overwear fit + grip-direction gate of the parrot-wing shoulder-wrap mask.
    (0,eval)(wrapMask);
    const behindPanel=document.getElementById('behindSpritePatchSection');
    if(behindPanel)behindPanel.hidden=document.getElementById('fitRegion')?.value==='headwear';
    banner.remove();
  }catch(error){
    failed=true;
    console.error(error);
    banner.textContent='Clothing fit initialization failed: '+String(error?.message||error);
    banner.style.borderColor='#fb7185';banner.style.color='#fb7185';
    if(status&&status.textContent==='Loading…')status.textContent='Editor startup failed; see the error below.';
    const retry=document.createElement('button'); // Mobile users can retry without browser developer tools.
    retry.type='button';retry.textContent='Retry loading editor';
    retry.style.cssText='display:block;margin-top:8px;padding:8px';
    retry.onclick=()=>location.reload();
    banner.appendChild(retry);
  }
})();
