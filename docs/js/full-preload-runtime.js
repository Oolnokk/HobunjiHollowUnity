// Explicit, opt-in startup work. Nothing schedules itself once the loader releases its generation.
(() => {
  'use strict';
  if(window.FullPreloadRuntime)return;
  const DEADLINE_MS=10*60*1000; // Hard safety limit; successful preparation releases the loader immediately.
  const desktop8GiB = !globalThis.matchMedia?.('(pointer: coarse)')?.matches && (Number(globalThis.navigator?.deviceMemory)>=8 || (!Number(globalThis.navigator?.deviceMemory) && typeof globalThis.matchMedia==='function')); // Desktop fallback assumes 8 GiB system RAM; explicit low-memory/coarse devices keep the smaller budget.
  const IMAGE_BUDGET=(desktop8GiB?1024:512)*1024*1024; // Decoded RGBA estimate, not a browser process or GPU limit.
  const SHARED_IMAGE_BUDGET=IMAGE_BUDGET-48*1024*1024; // Reserve the portrait owner's separate bounded 48 MiB source cache.
  const IMAGE_ENTRY_LIMIT=16384; // Bound tiny image keys independently of decoded byte estimates.
  const ART_BUDGET=(desktop8GiB?768:384)*1024*1024; // Estimated generated animal canvas/texture pairs; consumed by full boot art.
  const SOURCE_MANIFEST='config/full-preload-manifest.json';
  const SOURCE_BUDGET=256*1024*1024; // Compressed source bytes, distinct from decoded images and geometry.
  const sources=new Map(); // Exact same-origin URLs, reused by the real audio decoders.
  let sourceBytes=0; // Strong retained compressed-asset budget.
  const images=new Map(); // Canonical shared decoded source LRU, used by preload and real consumers.
  let imageBytes=0,imageEvictions=0; // Retained decoded bytes, not transient decoder or browser process memory.
  let job=null;
  const imageType=/\.(?:png|jpe?g|webp|gif|svg)$/i;
  const audioType=/\.(?:mp3|m4a|ogg|wav|flac|aac)$/i;
  const now=()=>performance.now();
  const yieldTask=()=>new Promise(resolve=>setTimeout(resolve,0)); // Bounded preparation yields to loading UI.
  function active(generation){return job?.generation===generation&&job.status==='preparing'&&now()<job.deadline;}
  function check(j){if(!active(j.generation))throw Error('startup preload cancelled or deadline reached');}
  function imageKey(url){return new URL(url,document.baseURI).href;}
  function getDecodedImage(url){
    const key=imageKey(url),entry=images.get(key); // LRU access also serves the real portrait/creature consumers.
    if(!entry)return null;
    images.delete(key);images.set(key,entry);
    return entry.image;
  }
  function rememberDecodedImage(url,image,evict=true){
    const key=imageKey(url),bytes=Number(image?.naturalWidth||image?.width)*Number(image?.naturalHeight||image?.height)*4; // RGBA estimate for one strong source reference.
    if(!Number.isSafeInteger(bytes)||bytes<=0||bytes>SHARED_IMAGE_BUDGET)return false;
    if(images.has(key)){getDecodedImage(key);return true;}
    if(evict){
      while(images.size&&(imageBytes+bytes>SHARED_IMAGE_BUDGET||images.size>=IMAGE_ENTRY_LIMIT)){
        const oldest=images.keys().next().value; // Drop reference only; existing rendering consumers remain valid.
        imageBytes-=images.get(oldest).bytes;images.delete(oldest);imageEvictions++;
      }
    }
    if(imageBytes+bytes>SHARED_IMAGE_BUDGET||images.size>=IMAGE_ENTRY_LIMIT)return false;
    images.set(key,{image,bytes});imageBytes+=bytes;
    return true;
  }
  function releaseArtPins(j){
    const release=j.releaseArtPins; // Consume once so a stale job cannot release a newer generation's pins.
    j.releaseArtPins=null;
    try{release?.();}catch(error){console.warn('[full preload] pin cleanup',error);}
  }
  function snapshot(){
    if(!job)return null;
    const {generation,status,stage,completed,total,bytes,failed,imagesDecoded,audioCached,otherCached,zoneReports,art,error,started,finished}=job;
    return {generation,status,stage,completed,total,bytes,failed,decodedImageBytes:imageBytes,imagesDecoded,audioCached,otherCached,sourceBytes,imageBudgetBytes:IMAGE_BUDGET,sharedImageBudgetBytes:SHARED_IMAGE_BUDGET,decodedImageEntries:images.size,decodedImageEvictions:imageEvictions,artBudgetBytes:ART_BUDGET,deadlineMs:DEADLINE_MS,imageDecodeFailures:job.imageDecodeFailures,imagesOverBudget:job.imagesOverBudget,shortAudio:job.shortAudio,zoneReports:zoneReports.map(x=>({...x})),art,error,elapsedMs:Math.round((finished||now())-started),fraction:Math.min(1,(job.assetFraction*.5+job.zoneFraction*.4+job.artFraction*.1))};
  }
  function cancel(generation){
    if(job?.generation!==generation||job.status!=='preparing')return;
    job.status='cancelled';job.finished=now();job.controller.abort();clearTimeout(job.timeout);releaseArtPins(job);
  }
  function fetchAsset(url,options){
    const resolved=new URL(url,document.baseURI).href;
    const blob=(!options?.method||options.method==='GET')&&!options?.signal?.aborted?sources.get(resolved):null;
    return blob?Promise.resolve(new Response(blob,{status:200,headers:{'Content-Type':blob.type||'application/octet-stream'}})):fetch(url,options);
  }
  function loadImage(url,path){
    // Decode before admitting into the shared source cache. Never insert an oversized
    // image into a consumer cache first; consumer lookups reuse the admitted object.
    const cached=getDecodedImage(url);
    if(cached)return Promise.resolve(cached);
    return new Promise((resolve,reject)=>{
      const image=new Image();image.crossOrigin='anonymous';
      image.onload=()=>resolve(image);image.onerror=()=>reject(Error('image load failed '+path));image.src=url;
    });
  }
  async function request(j,path){
    const url=new URL(path,document.baseURI).href;
    const response=await fetch(url,{cache:'force-cache',signal:j.controller.signal});
    if(!response.ok)throw Error('HTTP '+response.status+' '+path);
    // Consume the complete body so long audio and models are not merely header-warmed.
    const body=await response.blob();
    check(j);
    if(!sources.has(url)&&sourceBytes+body.size<=SOURCE_BUDGET){sources.set(url,body);sourceBytes+=body.size;}
    if(imageType.test(path)){
      if((images.has(url)||imageBytes<SHARED_IMAGE_BUDGET)&&typeof Image==='function'){
        try{
          const image=await loadImage(url,path);
          await image.decode?.();
          check(j);
          if(rememberDecodedImage(url,image,false))j.imagesDecoded++; // Preload never evicts useful admitted sources to warm later optional files.
          else j.imagesOverBudget++;
        }catch(error){if(!active(j.generation))throw error;j.imageDecodeFailures++;}
      }else j.imagesOverBudget++;
    }else if(audioType.test(path))j.audioCached++;
    else j.otherCached++;
    j.bytes+=body.size;
  }
  async function run(j,hooks){
    try{
      j.stage='inventorying-source-assets';
      const response=await fetch(SOURCE_MANIFEST,{cache:'force-cache',signal:j.controller.signal});
      if(!response.ok)throw Error('asset manifest HTTP '+response.status);
      const manifest=await response.json();check(j);
      if(manifest.schema!=='hobunji-full-preload/v1'||!Array.isArray(manifest.entries))throw Error('invalid preload manifest');
      const entries=manifest.entries.filter(e=>Array.isArray(e)&&typeof e[0]==='string'&&e[0].startsWith('assets/')&&!e[0].split('/').includes('..'));
      j.total=entries.length;
      j.stage='preloading-art-audio-models';
      let cursor=0;
      async function worker(){
        while(cursor<entries.length&&active(j.generation)){
          const [path]=entries[cursor++];
          try{await request(j,path);}catch(error){if(!active(j.generation))return;if(j.failed.length<50)j.failed.push(path+': '+String(error.message||error));}
          j.completed++;j.assetFraction=.8*j.completed/Math.max(1,j.total);
          await yieldTask();
        }
      }
      await Promise.all(Array.from({length:4},worker));check(j);
      j.stage='decoding-short-sound-effects';
      const clips=entries.filter(([path,bytes])=>path.startsWith('assets/audio/sfx/')&&!path.includes('/bgs/')&&audioType.test(path)&&bytes<=512*1024);
      j.shortAudio={total:clips.length,ready:0,failed:0,unsupported:0};
      for(const [path] of clips){
        check(j);
        try{
          const preload=path.includes('/utterances/')&&window.AnimalVoiceIndependentPlayback?.preloadSource
            ?window.AnimalVoiceIndependentPlayback.preloadSource:window.AudioSystem?.preloadFullSfx;
          if(!preload)j.shortAudio.unsupported++;
          else if(await preload(path,()=>active(j.generation)))j.shortAudio.ready++;
          else j.shortAudio.failed++;
        }catch(_){j.shortAudio.failed++;}
        j.assetFraction=.8+.2*(j.shortAudio.ready+j.shortAudio.failed+j.shortAudio.unsupported)/Math.max(1,j.shortAudio.total);
        await yieldTask();
      }
      // Long recordings remain compressed. Decoding every music/ambience track would multiply memory consumption.
      j.assetFraction=1;j.stage='waiting-for-world-layout';
      await hooks.prepareWorld?.();check(j);
      for(let i=0;i<hooks.zoneIds.length;i++){
        const id=hooks.zoneIds[i];j.stage='building '+id;
        try{
          while(!hooks.prepareZone(id)){check(j);await yieldTask();}
          check(j);
          const report=hooks.zoneStatus(id);
          j.zoneReports.push(report||{mapId:id,status:'unavailable'});
          if(hooks.prepareZoneExtras){
            let first=true;
            while(hooks.prepareZoneExtras(id,first)===false){first=false;check(j);await yieldTask();}
          }
        }catch(error){if(!active(j.generation))throw error;j.zoneReports.push({mapId:id,status:'failed',reason:String(error.message||error)});}
        j.zoneFraction=(i+1)/Math.max(1,hooks.zoneIds.length);await yieldTask();check(j);
      }
      j.zoneFraction=1;j.stage='composing-existing-animal-appearances';
      j.art=await hooks.prepareArt?.();check(j);j.artFraction=.8;
      j.stage='warming-active-scene-materials';
      // Upload only the actual login scene's textures. Full-world GPU uploads can exhaust a 3 GB GPU.
      const scene=hooks.activeScene?.(),renderer=hooks.renderer;
      if(scene&&renderer){
        const textures=new Set();
        scene.traverse(node=>{for(const m of Array.isArray(node.material)?node.material:[node.material])if(m)for(const value of Object.values(m))if(value?.isTexture&&value.image&&value.image.complete!==false)textures.add(value);});
        let count=0;
        for(const texture of textures){check(j);try{renderer.initTexture?.(texture);}catch(_){}if(++count%8===0)await yieldTask();}
        check(j);await renderer.compileAsync?.(scene,hooks.camera);
      }
      check(j);j.artFraction=1;j.stage='complete';
      j.status=j.failed.length||j.imageDecodeFailures||j.imagesOverBudget||j.shortAudio?.failed||j.shortAudio?.unsupported||j.zoneReports.some(r=>r.status!=='ready')||j.art?.failed||j.art?.skipped?'partial':'ready';
    }catch(error){if(j.status==='preparing'){j.status='partial';j.error=String(error.message||error);j.stage='ended with fallback';}}
    finally{clearTimeout(j.timeout);j.finished=now();releaseArtPins(j);}
  }
  function start(generation,hooks){
    if(!generation||!hooks||job?.generation===generation)return;
    if(job?.status==='preparing')cancel(job.generation);
    sources.clear();sourceBytes=0; // Decoded immutable URL entries are reusable across world generations.
    const started=now();
    job={generation,status:'preparing',stage:'starting',completed:0,total:0,bytes:0,failed:[],imagesDecoded:0,imageDecodeFailures:0,imagesOverBudget:0,audioCached:0,otherCached:0,zoneReports:[],art:null,error:null,started,deadline:started+DEADLINE_MS,finished:null,assetFraction:0,zoneFraction:0,artFraction:0,controller:new AbortController(),releaseArtPins:hooks.releaseArtPins};
    const j=job;
    j.timeout=setTimeout(()=>{if(j.status==='preparing'){j.status='partial';j.error='10-minute startup safety limit';j.stage='ended with fallback';j.finished=now();j.controller.abort();releaseArtPins(j);}},DEADLINE_MS);
    void run(j,hooks);
  }
  window.FullPreloadRuntime=Object.freeze({start,cancel,snapshot,isActive:active,fetchAsset,getDecodedImage,rememberDecodedImage,artBudgetBytes:ART_BUDGET});
  window.CreatureGeneticsRender?.adoptSourceCache?.(); // Transfer source loads initiated before this runtime installed.
})();
