// Explicit, opt-in startup work. Nothing schedules itself once the loader releases its generation.
(() => {
  'use strict';
  if(window.FullPreloadRuntime)return;
  const DEADLINE_MS=10*60*1000; // Hard safety limit only for this desktop experiment.
  const IMAGE_BUDGET=512*1024*1024; // Decoded RGBA estimate; not a measurement of browser process memory.
  const SOURCE_MANIFEST='config/full-preload-manifest.json';
  const images=new Map(); // Keeps decoded image objects available to the browser's image cache.
  let job=null;
  const imageType=/\.(?:png|jpe?g|webp|gif|svg)$/i;
  const audioType=/\.(?:mp3|m4a|ogg|wav|flac|aac)$/i;
  const now=()=>performance.now();
  const yieldTask=()=>new Promise(resolve=>setTimeout(resolve,0)); // Bounded preparation yields to loading UI.
  function active(generation){return job?.generation===generation&&job.status==='preparing'&&now()<job.deadline;}
  function check(j){if(!active(j.generation))throw Error('startup preload cancelled or deadline reached');}
  function snapshot(){
    if(!job)return null;
    const {generation,status,stage,completed,total,bytes,failed,decodedImageBytes,imagesDecoded,audioCached,otherCached,zoneReports,art,error,started,finished}=job;
    return {generation,status,stage,completed,total,bytes,failed,decodedImageBytes,imagesDecoded,audioCached,otherCached,zoneReports:zoneReports.map(x=>({...x})),art,error,elapsedMs:Math.round((finished||now())-started),fraction:Math.min(1,(job.assetFraction*.5+job.zoneFraction*.4+job.artFraction*.1))};
  }
  function cancel(generation){
    if(job?.generation!==generation||job.status!=='preparing')return;
    job.status='cancelled';job.finished=now();job.controller.abort();clearTimeout(job.timeout);
  }
  async function request(j,path){
    const url=new URL(path,document.baseURI).href;
    const response=await fetch(url,{cache:'force-cache',signal:j.controller.signal});
    if(!response.ok)throw Error('HTTP '+response.status+' '+path);
    // Consume the complete body so long audio and models are not merely header-warmed.
    const body=await response.blob();
    check(j);
    if(imageType.test(path)){
      if(j.decodedImageBytes<IMAGE_BUDGET&&typeof Image==='function'){
        const image=new Image();image.crossOrigin='anonymous';image.src=url;
        try{
          await image.decode();
          check(j);
          const bytes=image.naturalWidth*image.naturalHeight*4;
          if(j.decodedImageBytes+bytes<=IMAGE_BUDGET){images.set(url,image);j.decodedImageBytes+=bytes;j.imagesDecoded++;}
        }catch(error){if(!active(j.generation))throw error;}
      }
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
          j.completed++;j.assetFraction=j.completed/Math.max(1,j.total);
          await yieldTask();
        }
      }
      await Promise.all(Array.from({length:4},worker));check(j);
      j.assetFraction=1;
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
      j.status=j.failed.length||j.zoneReports.some(r=>r.status!=='ready')||j.art?.failed||j.art?.skipped?'partial':'ready';
    }catch(error){if(j.status==='preparing'){j.status='partial';j.error=String(error.message||error);j.stage='ended with fallback';}}
    finally{clearTimeout(j.timeout);j.finished=now();}
  }
  function start(generation,hooks){
    if(!generation||!hooks||job?.generation===generation)return;
    if(job?.status==='preparing')cancel(job.generation);
    images.clear();
    const started=now();
    job={generation,status:'preparing',stage:'starting',completed:0,total:0,bytes:0,failed:[],decodedImageBytes:0,imagesDecoded:0,audioCached:0,otherCached:0,zoneReports:[],art:null,error:null,started,deadline:started+DEADLINE_MS,finished:null,assetFraction:0,zoneFraction:0,artFraction:0,controller:new AbortController()};
    const j=job;
    j.timeout=setTimeout(()=>{if(j.status==='preparing'){j.status='partial';j.error='10-minute startup safety limit';j.stage='ended with fallback';j.finished=now();j.controller.abort();}},DEADLINE_MS);
    void run(j,hooks);
  }
  window.FullPreloadRuntime=Object.freeze({start,cancel,snapshot,isActive:active});
})();
