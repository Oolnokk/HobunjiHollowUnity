// Same pure pixel routines as the main-thread fallback. No DOM, canvas,
// gameplay, or animation loop in this worker; only transferred RGBA arrays.
'use strict';
self.window=self;
self.__hobunjiPixelWorker=true;
importScripts('color-fill.js?v=20261206h8727c70','sprite-recolor.js?v=20261210worldLoot2','fish-catalog.js?v=20261206h34a3404');
self.onmessage=async event=>{
  const {id,kind,args,buffer}=event.data;
  try{
    const data=new Uint8ClampedArray(buffer),started=performance.now();let shadeFill=null;
    if(kind==='fish-base'){
      for(const _ of self.FishCatalog.pixelSteps(data,args.key,args.sourceKey)){}
    }else if(kind==='fish-pattern'){
      for(const _ of self.FishCatalog.patternSteps(data,args.color)){}
    }else if(kind==='sprite'){
      // The direct shade reference fallback uses the caller's actual config.
      self.SCRATCHBONES_CONFIG={game:{portrait:{tinting:args.config}}};
      self.SpriteRecolor.recolorImageData(data,args.targetHex,args.mode,args.opts);
    }else if(kind==='shade-fill'){
      // Creature coats (js/creature-genetics-render.js recolorPixelsAsync): the same ColorFill call as the main thread.
      self.SCRATCHBONES_CONFIG={game:{portrait:{tinting:args.config}}};
      const mask=args.sourceKey?self.ColorFill.sourceKeyMask(data,args.sourceKey):(args.mask||null);
      self.ColorFill.shadeFillPixels(data,args.targetRgb,{applyMask:mask,sampleMask:mask,shadeReference:args.shadeReference||null,debugLabel:args.debugLabel||null});
      shadeFill=self.ColorFill.debugSnapshot().lastShadeFill;
    }else if(kind==='weaving-motif'){
      if(!self.WeavingPixelMath)importScripts('clothing-weaving-system.js?v=20261208petLatency2');
      self.WeavingPixelMath.prepareWeavingMotifBuffer(data,args);
    }else if(kind==='weaving-compose'){
      if(!self.WeavingPixelMath)importScripts('clothing-weaving-system.js?v=20261208petLatency2');
      const sequence=self.ColorFill.debugSnapshot().shadeFillSequence;
      await self.WeavingPixelMath.composeWeavingPixels(data,args);
      const debug=self.ColorFill.debugSnapshot();
      if(debug.shadeFillSequence!==sequence)shadeFill=debug.lastShadeFill;
    }else throw new Error('Unknown pixel job '+kind);
    self.postMessage({id,buffer,ms:performance.now()-started,fish:self.FishCatalog.getPixelDebug(),shadeFill},[buffer]);
  }catch(error){self.postMessage({id,error:String(error?.message||error)});}
};
