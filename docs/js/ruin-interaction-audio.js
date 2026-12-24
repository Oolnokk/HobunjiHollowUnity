// Shared recorded cues for stone interactions and fire ignition in ruins and Puzzle Caves.
// Uses AudioSystem's object-SFX config instead of spawning raw Audio elements.
// Sound-size references: authored 0.82-unit push block for activators; large ruin door for mechanisms.
(function(root,factory){
  const api=factory(root);
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.RuinInteractionAudio=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(root){
  'use strict';
  const REFERENCE_SPAN=Object.freeze({activator:.82,mechanism:4}); // World-space spans whose uploaded recordings play at original pitch.
  const MELODY_PERCUSSION_VOLUME=1; // A scored +9-semitone hit is distinct and substantially louder than the numbered stonebeat meter.
  const LEVER_CLACK_PITCH=.45,LEVER_SLIDE_PITCH=1.9,LEVER_SLIDE_EARSHOT=32;
  const movement=new WeakMap(); // Per physical mechanism: previous progress/direction, to play once per motion or reversal.
  const plateStates=new WeakMap(); // Per physical pressure plate: last pressed state, to suppress continuous audio.
  const pedestalSlides=new WeakMap(); // Per key-statue plinth: the single owned playback handle stops on completion, retrieval or map teardown.
  let pedestalSlideStarts=0,pedestalSlideStops=0; // Mobile diagnostics confirm a 60-second press never restarts its grind on each simulation tick.
  const debug={lastCue:null,lastPitch:1,lastSpan:null,lastTempo:1,lastPitchMode:'neutral',plays:0,metronomeBeats:0,percussionHits:0,lastPercussionVolume:0,lastPercussionPitchSemitones:null,lastPercussionScheduledAtMs:null,lastMetronomeDownbeat:false,metronomeSource:null,metronomePreloaded:null,metronomeReadyState:null,metronomeVolume:0,metronomeError:null}; // Mobile diagnostics prove which recorded pick cue was dispatched and whether its preload is ready. // Mobile-friendly pitch-versus-tempo playback diagnostics.
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  function spanFor(object,explicitSize){
    const override=Number(explicitSize??object?.userData?.ruinSoundSize); // Optional authored physical dimension avoids using decorative parent meshes.
    if(Number.isFinite(override)&&override>0)return override;
    const T=root.THREE;
    if(object?.isObject3D&&T?.Box3&&T?.Vector3){
      try{
        const box=new T.Box3().setFromObject(object);
        if(!box.isEmpty()){
          const size=box.getSize(new T.Vector3());
          const extent=Math.max(size.x,size.y,size.z);
          if(Number.isFinite(extent)&&extent>.01)return extent;
        }
      }catch(_){} // A partially loaded visual should still play its neutral-size cue.
    }
    const scale=object?.scale;
    const extent=Math.max(Number(scale?.x)||0,Number(scale?.y)||0,Number(scale?.z)||0);
    return extent>.01?extent:null;
  }
  function pitchFor(kind,object,options={}){
    if(kind!=='activator'&&kind!=='mechanism')return 1;
    const span=spanFor(object,options.size);
    if(!span)return 1; // Missing geometry never invents object size.
    return clamp(Math.pow(REFERENCE_SPAN[kind]/span,.30),.67,1.6);
  }
  function sourceFor(object,options={}) {
    const T=root.THREE; // The authored object supplies its actual world-space origin, not a camera/player proxy.
    let point=options.position||null; // Puzzle callbacks may provide a world point even when their visual is temporarily unavailable.
    if(object?.getWorldPosition&&T?.Vector3) {
      try {point=object.getWorldPosition(new T.Vector3());}catch(_){} // Detached editor visuals may lack an active scene.
    } else if(!point) point=object?.position||null;
    const area=root.GridTileAccessors?.getCurrentArea?.()||root.Combat?.deps?.getCurrentArea?.();
    return point&&area?root.AudioSystem?.objectSfxSourceAt?.(point.x,point.z,area,point.y):null;
  }
  function play(key,pitch=1,span=null,object=null,options={}){
    const audio=root.AudioSystem;
    if(typeof audio?.playObjectSfxKey!=='function')return false;
    const stone=key==='stoneActivator'||key==='stoneMechanism'; // Only these size-based cues require independent pitch at original duration.
    const source=sourceFor(object,options); // All world-positioned ruin mechanisms now share the 3D object-SFX pipeline.
    if(stone&&typeof audio.playObjectSfxKeyIndependentPitch==='function'){
      if(!audio.playObjectSfxKeyIndependentPitch(key,pitch,1,source))return false;
    }else{
      audio.playObjectSfxKey(key,1,1,source); // Ignition and other neutral-pitch cues retain the origin when supplied.
    }
    debug.lastCue=key;debug.lastPitch=pitch;debug.lastSpan=span;debug.lastTempo=1;
    debug.lastPitchMode=stone?(audio.objectSfxDebugSnapshot?.()?.last?.pitchMode||'neutral'):'neutral';
    debug.plays++;
    return true;
  }
  function activator(object=null,options={}){
    return play('stoneActivator',pitchFor('activator',object,options),spanFor(object,options.size),object,options);
  }
  function mechanism(object=null,options={}){
    try{root.GameFeel?.mechanismMoved?.(object,options);}catch(_){} // Moving stone rumbles the camera and, right after a solve, earns the reveal shot.
    return play('stoneMechanism',pitchFor('mechanism',object,options),spanFor(object,options.size),object,options);
  }
  // A bar lever: the crossbow's loading clack, far below its pitch, at the
  // lever, and the bar's slide, pitched up, from wherever the bar is
  // ({x, y, z, area} in world tiles).
  function leverPull(lever,slideFrom){
    try{root.GameFeel?.mechanismMoved?.(lever,{size:1});}catch(_){}
    const audio=root.AudioSystem;
    if(typeof audio?.playObjectSfxKeyIndependentPitch!=='function')return false;
    audio.playObjectSfxKeyIndependentPitch('beastTrapMechanism',LEVER_CLACK_PITCH,2,sourceFor(lever)); // Always heard: at the lever being pulled, and loud.
    const far=slideFrom&&audio.objectSfxSourceAt?.(slideFrom.x,slideFrom.z,slideFrom.area,slideFrom.y);
    if(far)far.earshotTiles=LEVER_SLIDE_EARSHOT; // Fades with distance but still carries across a fort.
    audio.playObjectSfxKeyIndependentPitch('stoneMechanism',LEVER_SLIDE_PITCH,1,far||sourceFor(lever));
    debug.lastCue='leverPull';debug.plays++;
    return true;
  }
  function startPedestalSlide(object){
    if(!object)return false;
    const previous=pedestalSlides.get(object);
    if(previous?.state==='stopped'){pedestalSlides.delete(object);pedestalSlideStops++;} // Loading screens can stop the audio owner without rerolling the puzzle node.
    else if(previous)return true; // A reread of encounter progress never starts a second layer.
    const handle=root.AudioSystem?.startObjectSfxCrossfadeLoop?.('stoneActivator',sourceFor(object));
    if(!handle)return false;
    pedestalSlides.set(object,handle);pedestalSlideStarts++;
    debug.lastCue='stoneActivator-loop';debug.plays++;
    return true;
  }
  function stopPedestalSlide(object){
    const handle=object&&pedestalSlides.get(object);
    if(!handle)return false;
    pedestalSlides.delete(object);handle.stop?.();pedestalSlideStops++;
    return true;
  }
  function progress(step,total){ // Partial success on a multi-part puzzle: rising bell rung (the final step plays puzzleComplete instead).
    try{return !!root.GameFeel?.progressNote?.(step,total);}catch(_){return false;}
  }
  let lastPuzzleCompleteAt=-Infinity;
  function puzzleComplete(object=null,options={}){
    const now=Number(root.performance?.now?.()??Date.now());
    if(now-lastPuzzleCompleteAt<500)return true; // One solve reported by both a nested puzzle and its chamber plays once.
    lastPuzzleCompleteAt=now;
    try{root.GameFeel?.puzzleSolved?.();}catch(_){} // Original bell motif + reveal window for the mechanism this solve sets moving.
    root.AudioSystem?.playObjectSfxKey?.('puzzleComplete',1,1,sourceFor(object,options));
    debug.lastCue='puzzleComplete';debug.plays++;
    return true;
  }
  function igniteTorch(object=null,options={}){return play('igniteLarge',1,null,object,options);}
  function igniteAmmo(object=null,options={}){return play('igniteSmall',1,null,object,options);}
  function metronomeTick({downbeat=false,beatIndex=0,whenMs=null}={}){
    const audio=root.AudioSystem;
    const normalizedBeat=Number.isFinite(beatIndex)?((Math.trunc(beatIndex)%4+4)%4):0; // Stable 1-2-3-4 sequence regardless of score duration or replay.
    const key='stoneBeat'+(normalizedBeat+1); // Match the configured filename number; the judge supplies beat 0 on entry.
    const configuration=audio?.objectSfxConfig?.();
    const clip=configuration?.[key];
    if(typeof audio?.playObjectSfxKeyMetronome!=='function'||!clip?.url||configuration?.enabled===false){
      debug.metronomeError=!audio?'AudioSystem unavailable':key+' recording missing or disabled';
      debug.lastCue=key;return false;
    }
    const volume=downbeat?.72:.54; // Preserve the existing downbeat accent without changing the new recording's pitch or tempo.
    if(audio.playObjectSfxKeyMetronome(volume,normalizedBeat,whenMs)===false){
      debug.metronomeError=key+' unavailable or audio muted';debug.lastCue=key;return false;
    }
    const playback=audio.objectSfxDebugSnapshot?.()?.last; // Pixel Probe reveals the active numbered recording and preload state.
    debug.metronomeSource=clip.url;
    debug.metronomePreloaded=playback?.preloaded??null;
    debug.metronomeReadyState=playback?.readyState??null;
    debug.metronomeVolume=volume;
    debug.metronomeScheduledAtMs=Number.isFinite(whenMs)?whenMs:null; // Pixel Probe distinguishes precise audio deadlines from frame-time requests.
    debug.metronomeShortVoice=playback?.oneVoice??true;
    debug.metronomeMaxDurationSec=playback?.maxDurationSec??null;
    debug.metronomeError=playback?.found===false?key+' recording failed to resolve':null;
    debug.lastCue=key;debug.lastPitch=1;debug.lastSpan=null;debug.lastTempo=1;
    debug.metronomeBeats++;debug.lastMetronomeDownbeat=!!downbeat;debug.lastMetronomeBeatIndex=normalizedBeat;debug.plays++;
    return !debug.metronomeError;
  }
  function melodyPercussionTick({whenMs=null}={}){
    const audio=root.AudioSystem;
    const clip=audio?.objectSfxConfig?.()?.stoneBeat2; // Authored second-beat recording is also the tune's rhythm-only percussion sample.
    if(!clip?.url||typeof audio?.playObjectSfxKeyMetronome!=='function')return false;
    const hit=audio.playObjectSfxKeyMetronome(MELODY_PERCUSSION_VOLUME,1,whenMs,9); // +9 semitones; one loud independent strike per scored note onset.
    if(hit===false){debug.metronomeError='stoneBeat2 percussion unavailable';return false;}
    debug.percussionHits++;debug.lastPercussionVolume=MELODY_PERCUSSION_VOLUME;debug.lastPercussionPitchSemitones=9;
    debug.lastPercussionScheduledAtMs=Number.isFinite(whenMs)?whenMs:null; // Visible in Pixel Probe without a browser console.
    return true;
  }
  function metronomeStop(){root.AudioSystem?.cancelObjectSfxMetronome?.();} // A released plate cancels future sounds without truncating past Web Audio tails.
  function watchMovement(object,progress,options={}){
    if(!object||!Number.isFinite(progress))return false;
    const previous=movement.get(object);
    const now=Number(root.performance?.now?.()??Date.now()); // Used for an idle timeout rather than resetting on duplicate same-frame progress reads.
    if(!previous){
      movement.set(object,{progress,direction:0,initialMotion:!options.silent&&progress>.001&&progress<.999,lastMoveAt:now}); // The first mid-motion sample is audible; learn its direction without double-playing next frame.
      if(options.silent||progress<=.001||progress>=.999)return false;
      return mechanism(object,options); // A first sampled in-progress animation is a genuine move, not a restored end pose.
    }
    const delta=progress-previous.progress; // Progress is signed, so reversing a sliding door plays again.
    previous.progress=progress;
    if(Math.abs(delta)<.001){
      if(now-previous.lastMoveAt>150)previous.direction=0; // performance.now() is milliseconds: only a genuinely idle 150 ms resets the direction.
      return false;
    }
    previous.lastMoveAt=now;
    const direction=Math.sign(delta);
    if(previous.initialMotion){previous.initialMotion=false;previous.direction=direction;return false;} // First measured direction belongs to the already-audible initial movement.
    if(previous.direction===direction)return false;
    previous.direction=direction;
    return mechanism(object,options);
  }
  function watchPlate(object,pressed,options={}){
    if(!object)return false;
    const next=!!pressed,previous=plateStates.get(object);
    if(previous===next)return false;
    plateStates.set(object,next);
    if(options.silent||previous===undefined&&!next)return false; // An initial unpressed plate is silent.
    return activator(object,options); // A newly seated or released stone plate clicks only on its state edge.
  }
  return Object.freeze({pitchFor,spanFor,activator,mechanism,leverPull,startPedestalSlide,stopPedestalSlide,puzzleComplete,progress,igniteTorch,igniteAmmo,metronomeTick,melodyPercussionTick,metronomeStop,watchMovement,watchPlate,
    debugSnapshot:()=>({...debug,trackedMotion:'per-object',trackedPlates:'per-object',pedestalSlideStarts,pedestalSlideStops,activePedestalSlides:pedestalSlideStarts-pedestalSlideStops})});
});
