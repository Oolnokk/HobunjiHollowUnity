// Mutation-driven status effects. Existing blood/puffs/bursts and GPU anatomical magic cues.
(function(global){
'use strict';
const ID='status-vfx',states=new WeakMap(),actors=new Set(),anatomies=new WeakMap(),recipes=new Map(),pending=new Set(); // Weak ownership allows a streamed actor to return without leaking a retired actor.
const PUFF=1,BLOOD=2,MAX_CYCLE_SPRITES=112,MAX_CYCLE_INSTANCES=16,MAX_NPC_INSTANCES=14; // Leave at least eight of the compositor's 24 instance slots for bursts.
const INSTANT_STATUS_IDS=new Set(['woundedHealth','woundedStamina','infectedStamina','shatteredStamina']);
const burstCooldowns=new WeakMap(); // Per-life, per-effect throttle independent of persistent status ownership.
let registered=false,enabled=false,elapsed=0,lastError='',cycleSprites=0,cycleInstances=0,droppedBursts=0;
let viewFrustum,viewProjection,viewBounds; // One conservative camera test per affected actor on the existing status tick.
const statusTints=new WeakMap(); // Per-actor source colors survive streaming and corpse fire without retaining actors.
const magicActors=new Set(); // Subset of existing status owners with active GPU cues; no scan of unaffected actors.
let magicBatch=null; // Shared scene batch, allocated only while a magical status is active.
let magicError='',magicRetryAt=0,magicPhase=0,magicSkippedActors=0; // Bounded retry, independent animation phases and mobile overflow diagnostics.
const windSample={x:0,y:0,amount:0};
const panickMotion={x:0,y:0}; // Current movement normalized to full plume bend at 3 tiles/sec.
const motionSample={x:0,y:0}; // Last real movement direction, reused for Hronal trailing shapes. // Read-only actual movement-compositor direction, no render-time RNG.
const visibleMagic=[]; // Refreshed on the existing coarse visibility tick, never scan offscreen owners at 60 Hz.
let culledActors=0; // Report how many otherwise eligible actors are outside the view.
function ensure(){
 const next=actors.size>0||gustImpacts.length>0;
 if(next&&!registered&&global.RuntimeFrameScheduler?.register){global.RuntimeFrameScheduler.register(ID,frame,{phase:'pre-render',owner:'StatusVfx',enabled:false});registered=true;}
 if(registered&&next!==enabled){enabled=next;elapsed=0;global.RuntimeFrameScheduler.setEnabled(ID,next);}
}
function stop(state,key){
 const loop=state[key];if(!loop)return;state[key]=null;
 cycleSprites-=loop.spriteCapacity||0;cycleInstances--;if(!loop.disposed)loop.dispose();
}
function cleanup(state){stop(state,'puff');stop(state,'blood');state.root=null;state.localizedFire=false;}
function disposeMagicBatch(){if(magicBatch){magicBatch.dispose();magicBatch=null;}for(const state of visibleMagic)state.localizedFire=false;}
function remove(entity,state){cleanup(state);actors.delete(state);magicActors.delete(state);if(!magicActors.size&&!gustImpacts.length){disposeMagicBatch();visibleMagic.length=0;}if(entity)states.delete(entity);}
const LEAD_WRAP_MS=360; // Reversible cosmetic transition; gameplay status expires immediately.
function leadProgress(state,now){const a=state.leadWrap;if(!a)return 1;const t=Math.max(0,Math.min(1,(now-a.at)/LEAD_WRAP_MS));return a.from+(a.to-a.from)*t;}
function tintFor(entity,id){return statusTints.get(entity)?.get(id)||null;}
function setTint(entity,id,tint){if(!entity||!global.GpuMagicStatusVfx?.canTint?.(id)||!/^#[0-9a-f]{6}$/i.test(tint))return;let map=statusTints.get(entity);if(!map){map=new Map();statusTints.set(entity,map);}map.set(id,tint);}
function changed(entity,id,amount){
 if(!entity||entity.stableRole==='shoulderPet')return;
 const flag=id==='bleedingHealth'?BLOOD:id==='exhausted'||id==='blackStamina'?PUFF:0;
 const magical=(global.GpuMagicStatusVfx?.isEnabled?.(id)??global.GpuMagicStatusVfx?.has(id))===true;
 if(!flag&&!magical)return;if(!(amount>0))statusTints.get(entity)?.delete(id);let state=states.get(entity);
 if(!state){if(!(amount>0))return;state={ref:typeof WeakRef==='function'?new WeakRef(entity):{deref:()=>entity},mask:0,puff:null,blood:null,root:null,missing:0,magic:new Set(),phase:(magicPhase++*.61803398875)%6.28318530718};states.set(entity,state);actors.add(state);}
 if(magical){
   if(id==='leadboundStamina'){
     const now=global.performance?.now?.()??Date.now(),to=amount>0?1:0;
     if(state.leadWrap?.to!==to){state.leadWrap={at:now,from:state.leadWrap?leadProgress(state,now):0,to};}
     if(to||state.magic.has(id)){state.magic.add(id);magicActors.add(state);}
   }else if(amount>0){state.magic.add(id);magicActors.add(state);}else{state.magic.delete(id);if(!state.magic.size){magicActors.delete(state);if(!magicActors.size&&!gustImpacts.length){disposeMagicBatch();visibleMagic.length=0;}}}
 }else if(amount>0)state.mask|=flag;else{state.mask&=~flag;stop(state,flag===PUFF?'puff':'blood');}
 if(!state.mask&&!state.magic.size)remove(entity,state);ensure();
}
function initialize(entity){
 if(!entity)return;statusTints.delete(entity);const old=states.get(entity);if(old)remove(entity,old);burstCooldowns.delete(entity);
 if(entity.afflictions?.bleedingHealth>0)changed(entity,'bleedingHealth',entity.afflictions.bleedingHealth);
 if(entity.exhaustion?.active)changed(entity,'exhausted',99);
 for(const id of global.GpuMagicStatusVfx?.ids||[]){const amount=entity.afflictions?.[id]||entity._timedCombatDebuffs?.[id]?.stacks||0;if(amount>0)changed(entity,id,amount);}
 ensure();
}
const gustImpacts=[]; // World-space hit snapshots, never retained actor references. Maximum twelve live pulses.
const GUST_SHOUT_MS=320; // Presentation-only impact window, retriggered on actual hit callbacks.
function setLivingGustHeld(entity,held,tint=null){
 if(!entity)return;let state=states.get(entity);if(!held&&!state?.gustHeld)return;
 if(held&&!state?.magic.has('livingGust')){changed(entity,'livingGust',1);state=states.get(entity);}
 if(state)state.gustHeld=!!held;if(held&&tint)setTint(entity,'livingGust',tint);else statusTints.get(entity)?.delete('livingGust');
}
function livingGustHit(entity,target,attackAngle,tint=null){
 try{
 const T=global.THREE,scene=global.WorldRenderPipeline?.getActiveScene?.();
 if(!T||!scene||!entity||!target||global.Combat?.shouldPresentCombatVfx?.(entity,scene)===false)return;
 const attackerRoot=rootFor(entity),targetRoot=rootFor(target);if(!attackerRoot?.getWorldPosition||!targetRoot?.getWorldPosition||!inScene(attackerRoot,scene)||!inScene(targetRoot,scene))return;
 const now=global.performance?.now?.()??Date.now(),start=new T.Vector3(),end=new T.Vector3(),aim=new T.Vector3();
 function position(actor,root,out){try{const anatomy=anatomyFor(actor,root,now);if(anatomy.resolve?.('chest',out))return out;}catch(_){}root.getWorldPosition(out);out.y+=.55;return out;}
 position(entity,attackerRoot,start);position(target,targetRoot,end);
 if(!Number.isFinite(start.x+start.y+start.z+end.x+end.y+end.z))return;
 const angle=Number.isFinite(attackAngle)?attackAngle:Number(entity.angle);
 if(Number.isFinite(angle))aim.set(Math.cos(angle),0,Math.sin(angle));else aim.subVectors(end,start).normalize();
 if(gustImpacts.length>=12)gustImpacts.shift();gustImpacts.push({scene,start,end,aim,at:now,tint});ensure();
 }catch(error){lastError=String(error.message||error);} // Presentation failure must never interrupt a committed hit.
}
function belongsTo(node,root){for(let p=node;p;p=p.parent)if(p===root)return true;return false;}
function anatomyFor(entity,root,now){
 const cached=anatomies.get(root),avatar=cached?.anatomy?.avatar;
 if(cached&&(!avatar||belongsTo(avatar,root))&&cached.rig===avatar?.userData?.neckRig&&(cached.rig||now<cached.retryAt))return cached.anatomy;
 const ref=entity.avatarRef,anatomy=global.ParticleAnatomy.create(root,{legs:ref?.legs,handRoot:ref?.handRigAvatarRoot});
 anatomies.set(root,{anatomy,rig:anatomy.avatar?.userData?.neckRig,retryAt:now+1000});return anatomy;
}
function rootFor(entity){if(entity===global.Combat?.deps?.player)return global.PlayerBodyTransformComposer?.getPlayerMesh?.()||global.Combat?.deps?.getPlayerMesh?.()||global.Combat?.deps?.playerMesh;return entity.avatarRef?.group||entity.root||entity.mesh||null;}
function inScene(root,scene){for(let p=root;p;p=p.parent){if(p.visible===false)return false;if(p===scene)return true;}return false;}
function prepareView(camera){
 const T=global.THREE;
 if(!camera?.projectionMatrix||!camera.matrixWorldInverse||!T?.Frustum||!T?.Matrix4||!T?.Sphere)return false;
 viewFrustum??=new T.Frustum();
 viewProjection??=new T.Matrix4();
 viewBounds??=new T.Sphere();
 camera.updateWorldMatrix?.(true,false);
 viewFrustum.setFromProjectionMatrix(viewProjection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse));
 return true;
}
function outsideView(entity,state,root){
 root.getWorldPosition(viewBounds.center);
 if(!Number.isFinite(viewBounds.center.x+viewBounds.center.y+viewBounds.center.z))return false;
 const size=Math.max(1,Number(entity.def?.modelWidth)||0,Number(entity.def?.modelHeight)||0,
   Number(root.scale?.x)||0,Number(root.scale?.y)||0); // World units used by creature presentation sizing.
 viewBounds.radius=size+1+(state.puff||state.blood?0.5:0); // Allow room for emitted particles and avoid churn at screen edges.
 return !viewFrustum.intersectsSphere(viewBounds);
}
function request(id){
 if(recipes.has(id)||pending.has(id))return;
 pending.add(id);global.ParticleCompositor.load(id).then(def=>recipes.set(id,def?global.ParticleCompositor.capacityFor(def):null)).catch(e=>{lastError=String(e.message||e);recipes.set(id,null);}).finally(()=>pending.delete(id));
}
function trigger(entity,id){
 if(!entity||entity.stableRole==='shoulderPet'||!INSTANT_STATUS_IDS.has(id)||global.Combat?.shouldPresentCombatVfx?.(entity)===false)return;
 try{
 const scene=global.WorldRenderPipeline?.getActiveScene?.(),root=rootFor(entity);if(!scene||!root?.getWorldPosition||!inScene(root,scene))return;
 const now=global.performance?.now?.()??Date.now(),key='status-'+id+'-burst';
 let clocks=burstCooldowns.get(entity);if(!clocks){clocks=new Map();burstCooldowns.set(entity,clocks);}
 if(now-(clocks.get(id)??-Infinity)<100)return;clocks.set(id,now);
 // Boot registers the seven small gameplay recipes; never replay a cold burst after its triggering action.
 const i=global.ParticleCompositor.playAtAnchor(key,root,{scene,anatomy:anatomyFor(entity,root,now),readyOnly:true,requireComplete:true});
 if(!i)droppedBursts++;
 }catch(e){lastError=String(e.message||e);}
}
function start(entity,state,root,scene,key,id,anchor,now){
 if(state[key]?.disposed)stop(state,key);
 if(state[key])return;
 if(cycleInstances>=MAX_CYCLE_INSTANCES||cycleSprites>=MAX_CYCLE_SPRITES)return;
 const player=global.Combat?.deps?.player,playerState=player&&states.get(player); // Two of the sixteen recurring slots are reserved for the player's effects.
 if(entity!==player&&cycleInstances-Number(!!playerState?.puff)-Number(!!playerState?.blood)>=MAX_NPC_INSTANCES)return;
 const recipe='status-'+id;request(recipe);const demand=recipes.get(recipe);if(!demand||!demand.particles||demand.particles>12||demand.sprites>Math.min(20,MAX_CYCLE_SPRITES-cycleSprites))return;
 const anatomy=anatomyFor(entity,root,now);
 if(anatomy.hasAnchor?.(anchor)===false)return; // No pool for a missing or not-yet-streamed semantic socket.
 const i=global.ParticleCompositor.playAtAnchor(recipe,root,{scene,anatomy,loop:true,readyOnly:true,requireComplete:true,budget:12,spriteBudget:Math.min(20,MAX_CYCLE_SPRITES-cycleSprites)});
 if(i){state[key]=i;cycleSprites+=i.spriteCapacity||0;cycleInstances++;}
}
function update(entity,state,scene,now,delta,cull){
 if(!entity||entity.health<=0){remove(entity,state);return;}
 if(state.leadWrap?.to===0&&now-state.leadWrap.at>=LEAD_WRAP_MS){state.magic.delete('leadboundStamina');state.leadWrap=null;if(!state.magic.size)magicActors.delete(state);}
 if(state.magic.has('livingGust')&&!state.gustHeld){state.magic.delete('livingGust');if(!state.magic.size)magicActors.delete(state);}
 if(entity.exhaustion?.active===false&&state.mask&PUFF){state.mask&=~PUFF;stop(state,'puff');}
 if(!state.mask&&!state.magic.size){remove(entity,state);return;}
 if(!scene||global.Combat?.shouldPresentCombatVfx?.(entity,scene)===false){if(state.root)cleanup(state);return;}
 const root=rootFor(entity);
 if(!root?.getWorldPosition||!inScene(root,scene)){
   if(state.root)cleanup(state);state.missing+=delta;
   // WeakRef-capable clients retain the status for streamed-out live entities without retaining their actor/root.
   if(typeof WeakRef!=='function'&&state.missing>5000&&!root?.parent&&entity!==global.Combat?.deps?.player)remove(entity,state);
   return;
 }
 state.missing=0;
 if(cull&&outsideView(entity,state,root)){
   if(state.root)cleanup(state);
   culledActors++;
   return;
 }
 if(state.root!==root){cleanup(state);state.root=root;}
 const binding=anatomies.get(root),bound=binding?.anatomy?.avatar;
 if(bound&&(!belongsTo(bound,root)||binding.rig!==bound.userData?.neckRig)){anatomies.delete(root);cleanup(state);state.root=root;}
 if(state.mask&PUFF)start(entity,state,root,scene,'puff','blackStamina','mouth',now);
 if(state.mask&BLOOD)start(entity,state,root,scene,'blood','bleedingHealth','abdomen',now);
}
function safeUpdate(entity,state,scene,now,delta,cull){try{update(entity,state,scene,now,delta,cull);}catch(e){lastError=String(e.message||e);cleanup(state);}}
function drawMagic(scene,camera,now){
 if((!magicActors.size&&!gustImpacts.length)||!scene||!camera){disposeMagicBatch();return;}
 if(now<magicRetryAt)return;
 try{
   if(magicBatch?.scene!==scene){disposeMagicBatch();magicBatch=global.GpuMagicStatusVfx.createBatch(scene);}
   if(!magicBatch)return;
   magicBatch.begin(camera,now/1000);magicSkippedActors=0;
   for(const hit of gustImpacts)magicBatch.addImpact(hit.start,hit.end,hit.aim,(now-hit.at)/GUST_SHOUT_MS,hit.tint);for(const state of visibleMagic)state.localizedFire=false;
   for(let i=0;i<visibleMagic.length;i++){
     if(magicBatch.remaining()<=0){magicSkippedActors=visibleMagic.length-i;break;}
     const state=visibleMagic[i],actor=state.ref.deref(),root=state.root;
     if(!state.magic.size||!actor||!(actor.health>0)||!root||!inScene(root,scene))continue;
     const anatomy=anatomyFor(actor,root,now);
     state.localizedFire=false;
     const x=Number(actor.x),y=Number(actor.y);panickMotion.x=panickMotion.y=0;if(Number.isFinite(x+y)){const dx=x-state.motionX,dy=y-state.motionY,dt=(now-state.motionAt)/1000;if(Number.isFinite(dx+dy)){if(dx*dx+dy*dy>1e-6){state.flowX=dx;state.flowY=dy;}if(state.magic.has('panickedStamina')&&dt>0&&dt<=.125){const distance=Math.hypot(dx,dy),speed=distance/dt;if(speed>.06){const strength=Math.min(1,(speed-.06)/2.94)/distance;panickMotion.x=dx*strength;panickMotion.y=dy*strength;}}}state.motionX=x;state.motionY=y;state.motionAt=now;}else state.motionAt=undefined;motionSample.x=state.flowX||0;motionSample.y=state.flowY||0;
     for(const id of state.magic){if(magicBatch.remaining()<=0)break;const direction=id==='windblownStamina'&&global.ResourceSystem?.sampleWindblown?.(actor,windSample)?windSample:id==='panickedStamina'?panickMotion:motionSample;const fire=magicBatch.add(id,anatomy,state.phase,direction,undefined,tintFor(actor,id),null,id==='leadboundStamina'?leadProgress(state,now):1);if(fire&&(id==='burningHealth'||id==='kindlingHealth'))state.localizedFire=true;}
   }
   magicBatch.end();magicError='';
 }catch(e){magicError=String(e.message||e);magicRetryAt=now+2000;disposeMagicBatch();}
}
function frame({deltaMs}){
 elapsed+=Math.max(0,deltaMs||0);const needsStatusTick=elapsed>=125;
 if(!needsStatusTick&&!magicActors.size&&!gustImpacts.length)return;
 const pipeline=global.WorldRenderPipeline,scene=pipeline?.getActiveScene?.(),now=global.performance?.now?.()??Date.now();
 for(let i=gustImpacts.length-1;i>=0;i--)if(gustImpacts[i].scene!==scene||now-gustImpacts[i].at>=GUST_SHOUT_MS)gustImpacts.splice(i,1);
 const player=global.Combat?.deps?.player,playerState=player&&states.get(player); // Player gets first access to available pools.
 if(needsStatusTick){const delta=elapsed;elapsed=0;
   visibleMagic.length=0;
   if(playerState){safeUpdate(player,playerState,scene,now,delta,false);if(playerState.root&&playerState.magic.size)visibleMagic.push(playerState);}
   const cull=!!scene&&actors.size>Number(!!playerState)&&prepareView(pipeline.camera);
   culledActors=0;
   for(const state of actors){if(state===playerState)continue;safeUpdate(state.ref.deref(),state,scene,now,delta,cull);if(state.root&&state.magic.size)visibleMagic.push(state);}
   ensure();
 }
 if(magicActors.size||gustImpacts.length)drawMagic(scene,pipeline?.camera,now);else if(magicBatch)disposeMagicBatch();ensure();
}
global.StatusVfx=Object.freeze({changed,initialize,trigger,setLivingGustHeld,livingGustHit,setTint,tintFor,hasLocalizedFire:entity=>{const state=states.get(entity);return !!(state?.root&&state.localizedFire&&magicBatch&&(state.magic.has('burningHealth')||state.magic.has('kindlingHealth')));},debugSnapshot:()=>({actors:actors.size,recipes:recipes.size,pending:pending.size,cycleInstances,cycleSprites,culledActors,droppedBursts,lastError,magicActors:magicActors.size,gustImpacts:gustImpacts.length,gpuMagic:magicBatch?.debugSnapshot()||null,magicSkippedActors,magicError})});
})(window);
