// Persistent condition visuals are derived from resource-family totals, not individual recipes.
// Instant punishment recipes remain independently authored in the particle editor.
(function(global){
'use strict';
const ID='status-vfx',actors=new Map(),cooldowns=new WeakMap(),pendingRestores=new Map(); // A retired injury can wait for an absolute pose claim to release. // Only actors with a supported nonzero visual channel have a persistent owner.
const GROUPS=Object.freeze({
 sharp:['bleedingHealth','woundedStamina','woundedHealth','infectedStamina','rentHealth','poisonedHealth'],
 blunt:['bruisedHealth','windedStamina','congealedHealth','shatteredStamina'],
 tothal:['frostbittenStamina','windblownStamina'],
 hronal:['burningHealth','kindlingHealth','leadboundStamina'],
 kanthic:['soulweightedHealth','entrancedHealth'],
 ohthic:['veilmarkedHealth'],
 enhancedHronal:['furiousStamina','temperedFooting'],
 enhancedTothal:['moralizedStamina','currentStamina'],
 enhancedKanthic:['mirroredHealth','pactHealth'],
 enhancedOhthic:['unshackledStamina','weightlessStamina','resoluteFooting','resoluteHealth','guardianHealth']
}); // Wyrm water-cone Rent is sharp; Entranced is applied by Kanthic liches; Shattered is a blunt injury even when a spear mastery applies it.
const channelsById=new Map(Object.entries(GROUPS).flatMap(([channel,ids])=>ids.map(id=>[id,channel])));
const INSTANT=new Set(['woundedHealth','woundedStamina','infectedStamina','shatteredStamina','frostbittenStamina']);
const EXTREMITIES=['leftHand','rightHand','leftFoot','rightFoot'],ALL_SKIN=['portrait',...EXTREMITIES];
const EMITTER_CHANNELS=['enhancedHronal','enhancedTothal','enhancedKanthic','enhancedOhthic','sharp']; // Runtime emitter order and stable budget priority.
const STATUS_INTERVAL_MS=125; // Posture and visibility cadence shared across active actors.
const MAX_PARTICLES=128,MAX_SPRITES=112; // Shared persistent budget leaves room for instantaneous combat VFX.
const OIL='assets/textures/dark_oil.png.png';
const NEGATIVE_SURFACES=Object.freeze(['kanthic','sharp','ohthic']); // Lowest to highest painted priority.
const OUTLINE_PATH='config/particle-effects/status-visuals.json';
const normalizeOutlines=raw=>Object.fromEntries(NEGATIVE_SURFACES.map(id=>[id,Number.isFinite(Number(raw?.[id]))?Math.max(0,Math.min(5,Math.round(Number(raw[id])))):2]));
let outlines=normalizeOutlines(null),outlineLoad=null; // Loaded once; the editor can override a preview independently.
const clamp=(n)=>Math.min(1,Math.max(0,Number(n)||0));
const intensity=n=>clamp(n/100);
const step=n=>n>0?Math.min(10,Math.ceil(n/10)):0; // At most ten texture revisions for one full buildup/recovery.
const ghost=()=>global.Ghostify?.constants?.DEFAULT_COLOR||'#4fd9c6';
let probeRegistered=false,registered=false,enabled=false,lastError='',fireTemplate=null,firePending=null,fireRetryAt=0; // Retry a failed campfire load at most once every five seconds.
function derive(amounts){const totals={};for(const [channel,ids] of Object.entries(GROUPS))totals[channel]=ids.reduce((n,id)=>n+Math.max(0,Number(amounts?.[id])||0),0);return totals;}
function seedFor(entity){let h=2166136261;for(const c of String(entity.id||entity.name||entity.creatureKey||'player'))h=Math.imul(h^c.charCodeAt(0),16777619);return h>>>0;}
const cutCount=points=>Math.min(16,Math.ceil(points/7)); // Rebuild the portrait only when a whole cut is added or recovered.
function surfaceSignature(t){return [step(t.tothal),step(t.hronal),step(t.kanthic),step(t.enhancedKanthic),cutCount(t.sharp),cutCount(t.ohthic)].join(',');}
function cuts(points,seed){let x=seed>>>0;const rnd=()=>{x=(Math.imul(x,1664525)+1013904223)>>>0;return x/4294967296;};return Array.from({length:cutCount(points)},()=>({x:.37+rnd()*.26,y:.29+rnd()*.42,length:.75+rnd()*.25,width:.008+rnd()*.009,angle:rnd()*360-180}));}
function surfaceRules(t,seed,thickness=outlines){
 const out=[]; // Stable family order; no single-affliction skin stacks.
 const kanthic=step(t.enhancedKanthic);if(kanthic)out.push({name:'enhancedKanthic',statusId:'enhancedKanthic',mode:'plasm',regions:EXTREMITIES,seed:seed^12345,opacity:.85,coverage:.08+.065*kanthic,overlay:OIL,outline:0}); // Positive oil is unchanged, below all negative marks.
 for(const family of ['hronal','tothal','kanthic']){const q=step(t[family]);if(!q)continue;out.push({name:family,statusId:family,mode:family==='tothal'?'frost':family==='hronal'?'burn':'plasm',regions:ALL_SKIN,seed:(seed^({tothal:0x17a3,hronal:0x5b91,kanthic:0x9f27}[family]))>>>0,opacity:q/10,coverage:family==='kanthic'?.45:1,outline:family==='kanthic'?thickness[family]:0,priorityInk:true,...(family==='kanthic'?{overlay:OIL}:{})});}

 for(const family of ['sharp','ohthic'])if(t[family]>0)out.push({name:family,statusId:family,mode:'reveal',spectral:family==='ohthic',randomCuts:true,fullPortraitCuts:true,bodySpaceCuts:true,regions:['portrait','pants'],seed:seed^(family==='ohthic'?0x997f:0x174b),color:family==='ohthic'?ghost():'#84212c',opacity:.95,outline:thickness[family],priorityInk:true,strips:cuts(t[family],seed^(family==='ohthic'?0x997f:0x174b))});
 return out;
}
function refreshRules(state){
 const thickness=state.preview?.outlines||outlines,signature=surfaceSignature(state.totals)+'|'+NEGATIVE_SURFACES.map(id=>thickness[id]).join(','); // Both gameplay and preview reuse the same quantized surface recipes.
 if(state.ruleSignature!==signature){state.rules=surfaceRules(state.totals,state.seed,thickness);state.ruleSignature=signature;}
}
function loadOutlines(){if(!outlineLoad){outlineLoad=global.fetch?global.fetch(OUTLINE_PATH,{cache:'no-cache'}).then(r=>{if(!r.ok)throw Error('Status visual config unavailable');return r.json();}).then(data=>{outlines=normalizeOutlines(data.outlines);for(const state of actors.values())state.dirty=true;return {...outlines};}).catch(e=>{lastError=String(e.message||e);return {...outlines};}):Promise.resolve({...outlines});}return outlineLoad;}
function ensure(){if(!probeRegistered&&global.PixelProbeReports?.register){probeRegistered=true;global.PixelProbeReports.register(ID,()=>{const d=global.StatusVfx.debugSnapshot();return ['Status channels: '+d.actors+' actors'+(d.lastError?' · '+d.lastError:''),...d.activeChannels.slice(0,8).map(a=>a.entity+': '+Object.entries(a.totals).filter(([,v])=>v>0).map(([k,v])=>k+' '+Math.round(v)).join(', '))];});}if(!registered&&global.RuntimeFrameScheduler?.register){global.RuntimeFrameScheduler.register(ID,frame,{phase:'pre-render',owner:'StatusVfx',description:'Aggregate condition visual channels',everyMs:STATUS_INTERVAL_MS,enabled:false});registered=true;}const next=actors.size>0||pendingRestores.size>0;if(registered&&next!==enabled){enabled=next;global.RuntimeFrameScheduler.setEnabled(ID,next);}}
function restoreInjury(p){if(!p?.profile)return true;const spine=global.HobunjiCharacterSpine;if(!spine?.setInjury(p.rig,p.profile,p.height,p.pattern,0))return false;if(!p.profile.hunch&&!p.shared&&Math.abs(p.rig.neckReachAppliedY||0)<=1e-9&&p.owner.userData.hobunjiSpine===p.profile)delete p.owner.userData.hobunjiSpine;return true;}
function retireInjury(p,preview){if(!restoreInjury(p)&&!preview)pendingRestores.set(p.rig,p);}
function restorePosture(state){if(state.posture)retireInjury(state.posture,state.preview);}
function updatePosture(state,target,delta){
 const spine=global.HobunjiCharacterSpine,avatar=state.anatomy?.avatar,ref=state.entity.avatarRef;
 const owner=ref?.handRigAvatarRoot||avatar,rig=ref?.statusSpineRig||avatar?.userData?.neckRig;
 const height=Number(ref?.poseModelHeight||owner?.userData?.portraitModelHeight||state.root?.userData?.portraitModelHeight);
 if(!spine||!rig?.splineNodes||!(height>0)||!owner?.userData){if(state.posture){retireInjury(state.posture,state.preview);state.posture=null;}return true;}
 if(state.posture&&state.posture.rig!==rig){retireInjury(state.posture,state.preview);state.posture=null;}
 if(!state.posture){if(!target)return true;
   pendingRestores.delete(rig);state.posture={owner,rig,height,profile:null,shared:!!ref?.spine,pattern:spine.injuryPattern(state.seed),alpha:0}; // Random joint directions remain fixed for this actor and rig.
 }
 const p=state.posture,next=Math.abs(target-p.alpha)<.004?target:p.alpha+(target-p.alpha)*Math.min(1,delta*4);
 if(next===p.alpha&&next!==0)return true;
 const original=owner.userData.hobunjiSpine,profile=ref?.spine||original||rig.appliedSpineProfile||spine.profileFor(0); // Use the current authored baseline, not a frozen age/gait snapshot.
 if(!spine.setInjury(rig,profile,height,p.pattern,next))return false;
 p.alpha=next;p.profile=profile;p.height=height;
 if(next>0||profile.hunch>0||ref?.spine||Math.abs(rig.neckReachAppliedY||0)>1e-9)owner.userData.hobunjiSpine=profile;else if(owner.userData.hobunjiSpine===profile)delete owner.userData.hobunjiSpine;
 if(next===0&&target===0)state.posture=null;
 return true;
}
function cleanup(state){for(const i of state.loops.values())i.dispose();state.loops.clear();if(state.root){restorePosture(state);global.ActorSurfaceEffects?.clear(state.root);}state.posture=null;state.root=null;state.anatomy=null;state.surfaceKey=null;state.surfacePending=null;state.surfaceRetryAt=0;state.surfaceCheckAt=0;state.nextBakeAt=0;}
function changed(entity,id,amount){
 if(!entity||entity.stableRole==='shoulderPet'||!channelsById.has(id))return;
 let state=actors.get(entity);if(!state&&!(amount>0))return;
 if(!state){loadOutlines();state={entity,seed:seedFor(entity),amounts:Object.fromEntries(Object.entries(entity.afflictions||{}).filter(([id,n])=>channelsById.has(id)&&Number(n)>0)),totals:derive({}),loops:new Map(),root:null,anatomy:null,posture:null,surfaceKey:null,ruleSignature:null,rules:[],dirty:true};actors.set(entity,state);}
 const next=Math.max(0,Number(amount)||0);if(next===Number(state.amounts[id]||0)){ensure();return;}
 if(next>0)state.amounts[id]=next;else delete state.amounts[id];
 state.dirty=true;ensure();
}
function initialize(entity){const old=actors.get(entity);if(old){cleanup(old);actors.delete(entity);}for(const [id,amount] of Object.entries(entity?.afflictions||{}))changed(entity,id,amount);ensure();}
function anatomyFor(entity,root){const ref=entity.avatarRef;return global.ParticleAnatomy.create(root,{legs:ref?.legs,handRoot:ref?.handRigAvatarRoot,portraitMeshes:[ref?.frontPortraitMesh,ref?.backPortraitMesh].filter(Boolean)});}
function rootFor(entity){if(entity===global.Combat?.deps?.player)return global.PlayerBodyTransformComposer?.getPlayerMesh?.()||global.Combat?.deps?.getPlayerMesh?.()||global.Combat?.deps?.playerMesh;return entity.avatarRef?.group||entity.root||entity.mesh||null;}
function inScene(root,scene){for(let p=root;p;p=p.parent)if(p===scene)return true;return false;}
function trigger(entity,id){
 if(!entity||!INSTANT.has(id)||global.Combat?.shouldPresentCombatVfx?.(entity)===false)return;
 try{const scene=global.WorldRenderPipeline?.getActiveScene?.(),root=rootFor(entity);if(!scene||!root?.getWorldPosition||!inScene(root,scene))return;
 const state=actors.get(entity),now=global.performance?.now?.()||Date.now();let clocks=cooldowns.get(entity);if(!clocks){clocks=new Map();cooldowns.set(entity,clocks);}
 if(now-(clocks.get(id)??-Infinity)<100)return;clocks.set(id,now);
 global.ParticleCompositor.playAtAnchor('status-'+id+'-burst',root,{scene,anatomy:state?.root===root?state.anatomy:anatomyFor(entity,root)});
 }catch(e){lastError=String(e.message||e);}
}
function requestFire(){if(fireTemplate||firePending||Date.now()<fireRetryAt||!global.AuthoredFurniture?.load)return;fireRetryAt=Date.now()+5000;firePending=Promise.resolve(global.AuthoredFurniture.load('campfire')).then(data=>{fireTemplate=data?.particleEmitters?.find(e=>e.type==='fire'&&e.enabled!==false)||null;}).catch(e=>{lastError=String(e.message||e);}).finally(()=>{firePending=null;});}
// Derived from the authored legacy bleedingHealth droplet layer; retain its motion, colors and fade, not its old surface marks.
const SHARP_DROPLETS=Object.freeze({"name":"Sharp injury blood droplets","type":"magic","magicId":"fey-false-blood","anchor":"abdomen","anchors":[],"distribution":"sphere","radius":0.06,"space":"released","start":0,"duration":20,"burst":0,"rate":5,"life":0.58,"lifeRandom":0.15,"size":0.082,"sizeRandom":0.2,"speed":0,"spread":0.25,"gravity":2.5,"drag":0.5,"spin":0,"colorA":"#bc293c","colorB":"#7d1927","blend":"normal","glow":0,"opacity":0.8,"opacityCurve":[0.4,1,0.85,0.6,0],"sizeCurve":[0.7,1,1,0.8,0.45],"glowCurve":[0.25,1,0.8,0.4,0],"inheritRotation":false,"inheritScale":true,"offset":[0,0,0.025],"motion":"linear","orientation":"velocity","rotation":[0,0,0],"orientationOffset":180,"stretch":1.2,"outline2D":false,"outlineThickness":6,"occludesActor":true});
function enhancedRecipe(channel,seed){
 if(channel==='sharp')return global.ParticleCompositor.normalize({version:1,id:'channel-sharp',effectMode:'cycle',seed,layers:[SHARP_DROPLETS]});
 const layer={name:channel,type:'magic',enabled:true,anchors:EXTREMITIES,anchor:'leftHand',start:0,duration:20,burst:0,rate:4,life:.8,lifeRandom:0,size:.10,sizeRandom:.2,space:'released',distribution:'point',radius:0,speed:.4,spread:.6,gravity:0,spin:0,outline2D:false,occludesActor:false,orientation:'velocity',colorA:'#ffffff',colorB:'#ffffff',opacity:.95,glow:0,blend:'additive',opacityCurve:[.3,1,.8,.4,0],sizeCurve:[.7,1,1,.75,.2]};
 if(channel==='enhancedHronal')Object.assign(layer,{type:'fire',size:.18,burst:7,rate:0,life:.6,space:'attached',colorA:fireTemplate?.colorA||'#ffd45a',colorB:fireTemplate?.colorB||'#ff3d12'});
 if(channel==='enhancedTothal')Object.assign(layer,{magicId:'sleet-needle',size:.11,stretch:1.7,speed:1.2,inheritVelocity:true});
 if(channel==='enhancedKanthic')Object.assign(layer,{magicId:'petroleum-drop',colorA:'#292331',colorB:'#08060b',blend:'normal',size:.095,rate:3,life:.7,gravity:3.6,speed:0,opacity:.9});
 if(channel==='enhancedOhthic')Object.assign(layer,{magicId:'blizzard-orb',colorA:ghost(),colorB:'#b0fff0',size:.34,space:'attached',speed:0,burst:1,rate:0,life:1,duration:0,orientation:'fixed',opacityCurve:[.85,1,.9,1,.85],sizeCurve:[.9,1,.95,1,.9]});
 return global.ParticleCompositor.normalize({version:1,id:'channel-'+channel,effectMode:'cycle',seed,layers:[layer]});
}
function syncEmitters(state,scene,budget){
 for(const channel of EMITTER_CHANNELS){
  const amount=state.totals[channel],current=state.loops.get(channel);
  if(!(amount>0)){if(current){budget.particles-=current.capacity||0;budget.sprites-=current.spriteCapacity||0;current.dispose();state.loops.delete(channel);}continue;}
  if(current&&!current.disposed)continue;
  if(channel==='enhancedHronal'&&!fireTemplate){requestFire();continue;}
  const defs=state.enhancedDefs||(state.enhancedDefs=new Map());let def=defs.get(channel);if(!def){def=enhancedRecipe(channel,state.seed);defs.set(channel,def);}const demand=global.ParticleCompositor.capacityFor(def);
  if(budget.particles+demand.particles>MAX_PARTICLES||budget.sprites+demand.sprites>MAX_SPRITES)continue;
  const options={scene,anatomy:state.anatomy,sceneManaged:true,getCamera:()=>global.WorldRenderPipeline?.camera||global.Combat?.deps?.getActiveCamera?.(),loop:true,requireComplete:true,budget:demand.particles,spriteBudget:demand.sprites,fireTemplate,statusKind:channel,statusIntensity:()=>intensity(state.totals[channel])}; // Share exact intensity, seed, recipe and budget; only clock/camera ownership differs.
  const fx=state.preview?global.ParticleCompositor.create(def,{...options,sceneManaged:false,getCamera:()=>state.preview.camera,assetBase:state.preview.assetBase}):global.ParticleCompositor.play(def,options);
  if(fx){state.loops.set(channel,fx);budget.particles+=fx.capacity||0;budget.sprites+=fx.spriteCapacity||0;}
 }
}
function syncSurfaces(state){
 const painter=global.ActorSurfaceEffects;if(!painter)return;
 const rules=state.rules,signature=state.ruleSignature,now=Date.now();
 if(state.surfacePending||now<(state.surfaceRetryAt||0))return;
 if(!rules.length){if(state.surfaceKey!==null)painter.clear(state.root);state.surfaceKey=null;return;}
 if(now<(state.nextBakeAt||0))return;
 if(signature===state.surfaceKey){
  if(now<(state.surfaceCheckAt||0))return;
  state.surfaceCheckAt=now+2000;
  if(!painter.needsRefresh(state.root,state.anatomy,rules))return;
 }
 state.nextBakeAt=now+250;state.surfaceCheckAt=now+2000; // Wait for the next cadence before inspecting a newly painted rig.
 state.surfaceKey=signature;
 const task=painter.apply(state.root,state.anatomy,rules,state.preview?.assetBase||document.baseURI,99);state.surfacePending=task;
 task.catch(e=>{lastError=String(e.message||e);if(state.surfacePending===task){state.surfaceKey='';state.surfaceRetryAt=Date.now()+5000;}}).finally(()=>{if(state.surfacePending===task){state.surfacePending=null;state.preview?.onPaint?.();}});
}
function frame({sinceLastRunMs}){
 const delta=Math.min(.25,(sinceLastRunMs||STATUS_INTERVAL_MS)/1000); // Bound pose integration after a suspended tab.
 for(const [rig,p] of pendingRestores)if(restoreInjury(p))pendingRestores.delete(rig);
 const scene=global.WorldRenderPipeline?.getActiveScene?.();if(!scene){ensure();return;}
 const budget={particles:0,sprites:0};for(const s of actors.values())for(const i of s.loops.values())if(!i.disposed){budget.particles+=i.capacity||0;budget.sprites+=i.spriteCapacity||0;}
 for(const [entity,state] of actors){
  try{
   if(state.dirty){
    state.totals=derive(state.amounts);state.hasAmounts=Object.values(state.totals).some(amount=>amount>0);
    refreshRules(state);
    state.dirty=false;
   }
   const active=state.hasAmounts;
   if(entity.health<=0){cleanup(state);actors.delete(entity);continue;}
   const root=rootFor(entity);
   if(!root?.getWorldPosition||!inScene(root,scene)){if(state.root)cleanup(state);state.missing=(state.missing||0)+delta;if(!active||state.missing>5&&!root?.parent&&entity!==global.Combat?.deps?.player)actors.delete(entity);continue;}state.missing=0;
   if(global.Combat?.shouldPresentCombatVfx?.(entity)===false){if(state.root)cleanup(state);continue;}
   if(!active&&!state.posture){cleanup(state);actors.delete(entity);continue;}
   if(state.root!==root){cleanup(state);state.root=root;state.anatomy=anatomyFor(entity,root);}
   updatePosture(state,intensity(state.totals.blunt),delta);
   syncSurfaces(state);syncEmitters(state,scene,budget);
   if(!active&&!state.posture){cleanup(state);actors.delete(entity);}
  }catch(e){lastError=String(e.message||e);cleanup(state);actors.delete(entity);}
 }
 ensure();
}
// Isolated authoring view of the actual persistent runtime; it never registers a game actor or RAF.
function createPreview({root,anatomy,scene,camera,assetBase,entityId,onPaint,outlineThickness}){
 if(!root||!anatomy||!scene)throw new Error('Live status preview requires an NPC rig.');
 const state={entity:{id:entityId||'preview'},seed:seedFor({id:entityId||'preview'}),root,anatomy,totals:derive({}),loops:new Map(),posture:null,surfaceKey:null,ruleSignature:null,rules:[],preview:{camera,assetBase,onPaint,outlines:normalizeOutlines(outlineThickness||outlines)}}; // Dedicated lifecycle, same visual owners as gameplay.
 let time=0,debt=STATUS_INTERVAL_MS/1000,disposed=false,dirty=true; // Fixed-step preview advances only while the editor plays.
 function setTotals(values){if(disposed)return;for(const channel of Object.keys(GROUPS)){const n=Math.max(0,Math.min(120,Number(values?.[channel])||0));if(n!==state.totals[channel]){state.totals[channel]=n;dirty=true;}}}
 function count(key){let n=0;for(const fx of state.loops.values())if(!fx.disposed)n+=fx[key]||0;return n;}
 function update(dt){
  if(disposed)return;dt=Math.max(0,Math.min(.25,Number(dt)||0));time+=dt;debt+=dt;
  if(dirty||debt>=STATUS_INTERVAL_MS/1000){
   const delta=Math.min(.25,debt);debt=0;
   if(dirty){refreshRules(state);dirty=false;}
   updatePosture(state,intensity(state.totals.blunt),delta);
   syncSurfaces(state);
   syncEmitters(state,scene,{particles:count('capacity'),sprites:count('spriteCapacity')});
  }
  if(dt)for(const fx of state.loops.values())fx.update(dt,camera);
 }
 function setOutlines(values){state.preview.outlines=normalizeOutlines(values);dirty=true;}
 return {setTotals,setOutlines,update,get time(){return time;},get done(){return disposed;},get liveCount(){return count('liveCount');},get capacity(){return count('capacity');},get spriteCapacity(){return count('spriteCapacity');},
  debugSnapshot:()=>({totals:{...state.totals},channels:[...state.loops.keys()],surfaceRules:state.rules.map(r=>({name:r.name,opacity:r.opacity,outline:r.outline,fullPortraitCuts:!!r.fullPortraitCuts,bodySpaceCuts:!!r.bodySpaceCuts,regions:r.regions,appearanceOnly:!!r.appearanceOnly,cuts:r.strips?.length||0,spectral:!!r.spectral})),posture:state.posture?.alpha||0,spineOffsets:state.posture?.pattern.map(p=>({x:p.x*state.posture.alpha,y:p.y*state.posture.alpha,z:p.z*state.posture.alpha}))||[],paintPending:!!state.surfacePending,lastError}),
  dispose(){if(disposed)return;disposed=true;cleanup(state);}};
}
global.StatusVfx=Object.freeze({changed,initialize,trigger,derive,surfaceRules,enhancedRecipe,createPreview,loadOutlines,normalizeOutlines,outlinePath:OUTLINE_PATH,negativeSurfaces:NEGATIVE_SURFACES,channels:Object.freeze(Object.keys(GROUPS)),debugSnapshot:()=>({actors:actors.size,channels:Object.keys(GROUPS),activeChannels:[...actors.values()].map(s=>({entity:s.entity.id||'player',totals:s.totals})),lastError})});
})(window);
