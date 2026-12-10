// Gameplay condition visuals: mutation-driven active actors, bounded persistent emitters, actual penalty event bursts.
(function(global){
'use strict';
const ID='status-vfx',actors=new Map(),recipes=new Map(),pending=new Set(),MAX_CYCLE_SPRITES=112; // Reserve headroom for immediate combat effects.
const SILENT_STATUS_IDS=new Set(['drunkenFooting','drunkenHealth','shamblingFooting','toddlingFooting','toddlingHealth','shamblingHealth','knockdown','exhausted','woundedHealth']); // Animation-only states and burst-only Wounded Health do not allocate persistent VFX.
const INSTANT_STATUS_IDS=new Set(['woundedHealth','woundedStamina','infectedStamina','shatteredStamina','frostbittenStamina']); // Only authored punishment bursts may be played.
const burstCooldowns=new WeakMap(); // Per-actor burst throttling also works without a persistent recipe.
let registered=false,enabled=false,elapsed=0,lastError='';
function ensure(){
 if(!registered&&global.RuntimeFrameScheduler?.register){global.RuntimeFrameScheduler.register(ID,frame,{phase:'pre-render',owner:'StatusVfx',enabled:false});registered=true;}
 const next=actors.size>0;if(registered&&next!==enabled){enabled=next;global.RuntimeFrameScheduler.setEnabled(ID,next);}
}
function cleanup(state){for(const i of state.loops.values())i?.dispose();state.loops.clear();if(state.root)global.ActorSurfaceEffects?.clear(state.root);state.root=null;state.anatomy=null;state.surfaceKey='';state.surfaceRetryAt=0;state.surfaceCheckAt=0;state.surfacePending=null;}
function changed(entity,id,amount){
 if(!entity||entity.stableRole==='shoulderPet'||(SILENT_STATUS_IDS.has(id)&&id!=='exhausted'))return;let state=actors.get(entity);if(!state&&!(amount>0))return;
 if(!state){state={amounts:Object.create(null),loops:new Map(),root:null,anatomy:null,surfaceKey:'',missing:0};actors.set(entity,state);}
 if(amount>0)state.amounts[id]=amount;else{delete state.amounts[id];state.loops.get(id)?.dispose();state.loops.delete(id);}
 ensure();
}
function initialize(entity){const old=actors.get(entity);if(old){cleanup(old);actors.delete(entity);}for(const [id,amount] of Object.entries(entity?.afflictions||{}))if(amount>0)changed(entity,id,amount);if(entity?.exhaustion?.active)changed(entity,'exhausted',99);ensure();}
function anatomyFor(entity,root){const ref=entity.avatarRef;return global.ParticleAnatomy.create(root,{legs:ref?.legs,handRoot:ref?.handRigAvatarRoot,portraitMeshes:[ref?.frontPortraitMesh,ref?.backPortraitMesh].filter(Boolean)});}
function rootFor(entity){if(entity===global.Combat?.deps?.player)return global.PlayerBodyTransformComposer?.getPlayerMesh?.()||global.Combat?.deps?.getPlayerMesh?.()||global.Combat?.deps?.playerMesh;return entity.avatarRef?.group||entity.root||entity.mesh||null;}
function inScene(root,scene){for(let p=root;p;p=p.parent)if(p===scene)return true;return false;}
function request(id){if(recipes.has(id)||pending.has(id))return;pending.add(id);global.ParticleCompositor.load(id).then(def=>recipes.set(id,def)).catch(e=>{lastError=String(e.message||e);recipes.set(id,null);}).finally(()=>pending.delete(id));}
function trigger(entity,id){
 if(!entity||!INSTANT_STATUS_IDS.has(id)||global.Combat?.shouldPresentCombatVfx?.(entity)===false)return;
 try{const scene=global.WorldRenderPipeline?.getActiveScene?.(),root=rootFor(entity);if(!scene||!root?.getWorldPosition||!inScene(root,scene))return;
 const key='status-'+id+'-burst',state=actors.get(entity),now=global.performance?.now?.()||Date.now();
 let clocks=burstCooldowns.get(entity);if(!clocks){clocks=new Map();burstCooldowns.set(entity,clocks);}
 if(now-(clocks.get(id)??-Infinity)<100)return;
 clocks.set(id,now);
 global.ParticleCompositor.playAtAnchor(key,root,{scene,anatomy:state?.root===root?state.anatomy:anatomyFor(entity,root)});
 }catch(e){lastError=String(e.message||e);}
}
function frame({deltaMs}){
 elapsed+=Math.max(0,deltaMs||0);if(elapsed<125)return;const delta=elapsed;elapsed=0; // Only actors with active status changes are visited, eight times per second.
 const scene=global.WorldRenderPipeline?.getActiveScene?.();if(!scene)return;
 let cycleSprites=0;for(const state of actors.values())for(const i of state.loops.values())if(i&&!i.disposed)cycleSprites+=i.spriteCapacity||0;
 for(const [entity,state] of actors){
  try{
   if(entity.exhaustion?.active){state.amounts.blackStamina=Math.max(1,100-entity.exhaustion.blackStamina);}else{delete state.amounts.exhausted;delete state.amounts.blackStamina;}
   const ids=Object.keys(state.amounts).filter(id=>!SILENT_STATUS_IDS.has(id)).sort(); // Stable mask composition order for identical sets of conditions.
   if(!ids.length||entity.health<=0){cleanup(state);actors.delete(entity);continue;}
   const root=rootFor(entity);if(!root?.getWorldPosition||!inScene(root,scene)){
     if(state.root)cleanup(state);state.missing+=delta;if(state.missing>5000&&!root?.parent&&entity!==global.Combat?.deps?.player)actors.delete(entity);continue;
   }state.missing=0;
   if(global.Combat?.shouldPresentCombatVfx?.(entity)===false){if(state.root)cleanup(state);continue;}
   if(state.root!==root){cleanup(state);state.root=root;state.anatomy=anatomyFor(entity,root);}
   const surfaces=[];
   for(const id of ids){
     const key='status-'+id;request(key);const def=recipes.get(key);if(!def)continue;
     for(const surface of def.surfaces||[])surfaces.push({...surface,statusId:id});
     const live=state.loops.get(id);if(live&&!live.disposed)continue;
     if(cycleSprites>=MAX_CYCLE_SPRITES||!def.layers.some(l=>l.enabled))continue;
     const demand=global.ParticleCompositor.capacityFor(def); // Do not permanently start a partially allocated multi-anchor condition.
     if(demand.sprites>Math.min(20,MAX_CYCLE_SPRITES-cycleSprites))continue;
     const i=global.ParticleCompositor.playAtAnchor(key,root,{scene,anatomy:state.anatomy,loop:true,requireComplete:true,budget:12,spriteBudget:Math.min(20,MAX_CYCLE_SPRITES-cycleSprites),...(id==='windblownStamina'?{emissionDirection:()=>global.ResourceSystem?.getWindblownDirection?.(entity)}:{})});
     if(i){state.loops.set(id,i);cycleSprites+=i.spriteCapacity||0;}
   }
   for(const [id,i] of state.loops)if(!state.amounts[id]){i?.dispose();state.loops.delete(id);}
   const signature=surfaces.map(r=>r.statusId+':'+r.name).join('|');
   const now=Date.now(),painter=global.ActorSurfaceEffects;
   // Only painted actors inspect their source revisions, at most once every two seconds.
   let refresh=false;
   if(surfaces.length&&!state.surfacePending&&now>=(state.surfaceCheckAt||0)){state.surfaceCheckAt=now+2000;refresh=painter.needsRefresh(root,state.anatomy,surfaces);}
   if((signature!==state.surfaceKey||refresh)&&(!surfaces.length||!state.surfaceRetryAt||now>=state.surfaceRetryAt)&&(!state.surfacePending||signature!==state.surfaceKey)){
     state.surfaceKey=signature;
     const task=painter.apply(root,state.anatomy,surfaces,document.baseURI,state.amounts);
     state.surfacePending=task;
     task.catch(e=>{lastError=String(e.message||e);if(state.surfacePending===task){state.surfaceKey='';state.surfaceRetryAt=Date.now()+5000;}}).finally(()=>{if(state.surfacePending===task)state.surfacePending=null;});
   }
  }catch(e){lastError=String(e.message||e);cleanup(state);actors.delete(entity);}
 }
 ensure();
}
global.StatusVfx=Object.freeze({changed,initialize,trigger,debugSnapshot:()=>({actors:actors.size,recipes:recipes.size,pending:pending.size,lastError})});
})(window);
