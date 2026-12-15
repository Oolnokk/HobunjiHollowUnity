// Mutation-driven status effects. Only blood, exhaustion puffs and actual punishment bursts are live.
(function(global){
'use strict';
const ID='status-vfx',states=new WeakMap(),actors=new Set(),anatomies=new WeakMap(),recipes=new Map(),pending=new Set(); // Weak ownership allows a streamed actor to return without leaking a retired actor.
const PUFF=1,BLOOD=2,MAX_CYCLE_SPRITES=112,MAX_CYCLE_INSTANCES=16,MAX_NPC_INSTANCES=14; // Leave at least eight of the compositor's 24 instance slots for bursts.
const INSTANT_STATUS_IDS=new Set(['woundedHealth','woundedStamina','infectedStamina','shatteredStamina','frostbittenStamina']);
const burstCooldowns=new WeakMap(); // Per-life, per-effect throttle independent of persistent status ownership.
let registered=false,enabled=false,elapsed=0,lastError='',cycleSprites=0,cycleInstances=0,droppedBursts=0;
let viewFrustum,viewProjection,viewBounds; // One conservative camera test per affected actor on the existing status tick.
let culledActors=0; // Report how many otherwise eligible actors are outside the view.
function ensure(){
 const next=actors.size>0;
 if(next&&!registered&&global.RuntimeFrameScheduler?.register){global.RuntimeFrameScheduler.register(ID,frame,{phase:'pre-render',owner:'StatusVfx',enabled:false});registered=true;}
 if(registered&&next!==enabled){enabled=next;elapsed=0;global.RuntimeFrameScheduler.setEnabled(ID,next);}
}
function stop(state,key){
 const loop=state[key];if(!loop)return;state[key]=null;
 cycleSprites-=loop.spriteCapacity||0;cycleInstances--;if(!loop.disposed)loop.dispose();
}
function cleanup(state){stop(state,'puff');stop(state,'blood');state.root=null;}
function remove(entity,state){cleanup(state);actors.delete(state);if(entity)states.delete(entity);}
function changed(entity,id,amount){
 if(!entity||entity.stableRole==='shoulderPet')return;
 const flag=id==='bleedingHealth'?BLOOD:id==='exhausted'||id==='blackStamina'?PUFF:0;
 if(!flag)return;let state=states.get(entity);
 if(!state){if(!(amount>0))return;state={ref:typeof WeakRef==='function'?new WeakRef(entity):{deref:()=>entity},mask:0,puff:null,blood:null,root:null,missing:0};states.set(entity,state);actors.add(state);}
 if(amount>0)state.mask|=flag;else{state.mask&=~flag;stop(state,flag===PUFF?'puff':'blood');}
 if(!state.mask)remove(entity,state);ensure();
}
function initialize(entity){
 if(!entity)return;const old=states.get(entity);if(old)remove(entity,old);burstCooldowns.delete(entity);
 if(entity.afflictions?.bleedingHealth>0)changed(entity,'bleedingHealth',entity.afflictions.bleedingHealth);
 if(entity.exhaustion?.active)changed(entity,'exhausted',99);ensure();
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
 if(entity.exhaustion?.active===false&&state.mask&PUFF){state.mask&=~PUFF;stop(state,'puff');}
 if(!state.mask){remove(entity,state);return;}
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
function frame({deltaMs}){
 elapsed+=Math.max(0,deltaMs||0);if(elapsed<125)return;const delta=elapsed;elapsed=0;
 const pipeline=global.WorldRenderPipeline,scene=pipeline?.getActiveScene?.(),now=global.performance?.now?.()??Date.now();
 const player=global.Combat?.deps?.player,playerState=player&&states.get(player); // Player gets first access to available pools.
 if(playerState)safeUpdate(player,playerState,scene,now,delta,false);
 const cull=!!scene&&actors.size>Number(!!playerState)&&prepareView(pipeline.camera);
 culledActors=0;
 for(const state of actors){if(state===playerState)continue;safeUpdate(state.ref.deref(),state,scene,now,delta,cull);}
 ensure();
}
global.StatusVfx=Object.freeze({changed,initialize,trigger,debugSnapshot:()=>({actors:actors.size,recipes:recipes.size,pending:pending.size,cycleInstances,cycleSprites,culledActors,droppedBursts,lastError})});
})(window);
