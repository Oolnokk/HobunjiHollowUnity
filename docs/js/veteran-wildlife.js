// One spawn-time identity owns veteran difficulty, size, scars and hide provenance.
(() => {
  'use strict';
  const MIN_TOWN_VALUE=5; // First authored mine tier containing arsenic.
  const TIERS=Object.freeze([
    Object.freeze({label:'Scarred',health:2.5,extraScale:.10,mastery:4,cuts:6,length:.18}),
    Object.freeze({label:'Battleworn',health:3.5,extraScale:.23,mastery:4,cuts:13,length:.25}),
    Object.freeze({label:'Dire',health:5,extraScale:.37,mastery:5,cuts:24,length:.36}),
    Object.freeze({label:'Dread',health:7,extraScale:.50,mastery:5,cuts:43,length:.49}),
  ]); // Higher ranks produce more, longer, intersecting scars rather than growing splotches.
  const debug={spawned:0,last:null,painted:0}; // Mobile diagnostics, updated only at spawn/composition.
  function valid(raw){
    return raw&&Number.isInteger(raw.rank)&&raw.rank>=1&&raw.rank<=TIERS.length&&Number.isInteger(raw.seed)
      ?{rank:raw.rank,seed:raw.seed>>>0}:null;
  }
  function tier(raw){return valid(raw)?TIERS[raw.rank-1]:null;}
  function roll(townValue,random=Math.random){
    const value=Math.floor(Number(townValue)||0); // Hard arsenic-tier unlock.
    if(value<MIN_TOWN_VALUE)return null;
    const progress=Math.min(1,(value-MIN_TOWN_VALUE)/7); // Strongest distribution at Town Value 12.
    if(random()>=.025+.10*progress)return null;
    const weights=[1-progress*.75,progress*.40,progress*.23,progress*.12]; // Gradually shift veteran rank probabilities.
    let sample=random(),index=0;
    for(;index<weights.length-1;index++){sample-=weights[index];if(sample<0)break;}
    return {rank:index+1,seed:Math.floor(random()*4294967296)>>>0};
  }
  function spawnOptions(kind,opts,defs,random){
    if(opts.isHerdMother||opts.isDenMother||opts.isCompanion||opts.lifeStage==='baby'||opts.onBranch)return opts;
    const def=defs?.[kind],coatKind=window.CreatureGenetics?.SPECIES_ALIAS?.[kind]||kind; // Restrict this pass to ground creatures with the native coat renderer.
    if(!def?.sprites||def.swarm||def.isFlyingSpecies||!opts.genotype||!window.CreatureGeneticsRender?.SPECIES?.[coatKind])return opts;
    const veteran=roll(window.TownMine?.getTownValue?.()??0,random);
    if(!veteran)return opts;
    const current=opts.visualSizeClass||window.CreatureGenetics?.creatureSizeClass?.(kind,opts.genotype)||def.defaultSizeClass||'medium';
    const visualSizeClass=current==='small'?'medium':'large'; // Presentation only, not inheritable.
    const next={...opts,veteran,visualSizeClass,wildlifeRole:'predator',veteranSourceDenKey:opts.denKey||null,veteranSourceHerdKey:opts.herdKey||null}; // Count toward the original population without inheriting pack behavior.
    for(const key of ['herdKey','herdHomeX','herdHomeY','herdSleepX','herdSleepY','herdSleepOffsetX','herdSleepOffsetY','denKey','denEntranceX','denEntranceY','linkedPatchId','grazingPatchId','grazingTile','patrolRoute','patrolPoints','patrolIndex','waterTile','wanderRadiusPx'])delete next[key];
    return next;
  }
  function definition(def,record,tile){
    const spec=tier(record);if(!spec)return def;
    return {...def,hostile:true,attackDamage:(Number(def.attackDamage)||8)*(1+record.rank*.17),maxHealth:Math.round((Number(def.maxHealth)||30)*spec.health),maxStamina:Math.round((Number(def.maxStamina)||30)*(1+record.rank*.25)),aggroRangePx:Math.max(Number(def.aggroRangePx)||0,tile*10),leashRangePx:Math.max(Number(def.leashRangePx)||0,tile*18),chaseSpeed:Math.max(Number(def.chaseSpeed)||0,Number(def.moveSpeed)||0)*1.15}; // Private definition clone.
  }
  function configure(actor){
    const record=valid(actor?.veteran),spec=tier(record);if(!spec)return;
    actor.veteran=record;actor.name=spec.label+' '+actor.name;
    actor.homeX=actor.x;actor.homeY=actor.y; // The first wander leg starts at the solitary actor, not its source population's den/station.
    actor.veteranMasteryCap=spec.mastery; // Attack mastery policy reads this spawn-time rank limit.
    actor._veteranRenderGenotype={...actor.genotype,veteranScars:record}; // Never passed into breeding or butchered genetic data.
    debug.spawned++;debug.last={kind:actor.creatureKey,name:actor.name,rank:record.rank,health:actor.maxHealth,scale:1+spec.extraScale};
    window.__farmLog?.('[veteran wildlife] '+JSON.stringify(debug.last),'wildlife');
  }
  function fleeing(actor){return !!actor?.veteran&&(actor.state==='fleeing-low-health'||actor._veteranRetreat===true);}
  function renderGenotypeFor(actor){return actor?._veteranRenderGenotype||actor?.genotype||null;} // Single owner: every frame request must use the scarred render genotype, or its cache signature mismatches ordinary animation and the plain sprite binds.
  function updateThreat(actor,dt,actors,players,walkers,ctx,npcProxy){
    if(!actor.veteran)return false;if(actor.health<=0)return true;
    if(actor.health/Math.max(1,actor.maxHealth)<=.20)actor._veteranRetreat=true;
    if(actor._veteranRetreat&&actor.health/Math.max(1,actor.maxHealth)>=.50&&actor.state!=='fleeing-low-health')actor._veteranRetreat=false;
    if(actor._veteranRetreat){
      if(actor.state!=='fleeing-low-health'&&!(actor._fleeCooldownUntil>performance.now())){actor.state='fleeing-low-health';actor.targetCreature=null;actor.targetPlayer=null;}
      return true;
    }
    if(actor.prone||actor.knockbackT>0||actor._animalAttack||actor.telegraphState||actor._enemyDodge||actor.state==='searching')return true;
    if(actor.state==='chase'&&actor.targetPlayer?.health>0&&(!actor.targetPlayer.areaId||actor.targetPlayer.areaId===actor.areaId))return true;
    actor._veteranScanS=(actor._veteranScanS||0)-dt;if(actor._veteranScanS>0)return true;
    actor._veteranScanS=.4; // Rare idle actors scan at a bounded cadence, not every frame.
    const radius2=(ctx.tile*10)**2; // Same bounded sight radius for all target classes.
    let best=null,bestD2=radius2,priority=null,priorityD2=radius2;
    const consider=(other,important=false)=>{
      if(!other||other===actor||other.health<=0||other._downed||other._denHidden||other._inCutscene||other._deathTransitionStarted||other.state==='fleeing-low-health'||fleeing(other)||!Number.isFinite(other.x)||!Number.isFinite(other.y)||(other.areaId&&other.areaId!==actor.areaId))return;
      const d2=(actor.x-other.x)**2+(actor.y-other.y)**2;
      if(important){if(d2<priorityD2){priorityD2=d2;priority=other;}}
      else if(d2<bestD2){bestD2=d2;best=other;}
    };
    for(const target of actors||[])consider(target,!!target?.isCompanion);
    for(const target of ctx.companions||[])consider(target,true);
    for(const target of players||[])consider(target,true);
    for(const walker of walkers||[])if(walker.area===actor.areaId&&walker.root?.position&&!window.RomanceFamily?.isProtectedFamilyChild?.(walker.rec?.id)&&!window.RomanceFamily?.isBasketBaby?.(walker.rec?.id))consider(npcProxy(walker,actor.areaId,ctx.tile));
    if(priority||best){
      // A wandering boss must not ignore nearby players or their companions because a closer ordinary prey animal wins the ambient scan. Offscreen faction ecology keeps its native nearest-target gate.
      best=priority||best;
      if(!priority&&actor.state==='patrol-chase'&&actor.targetCreature?.health>0&&actor.targetCreature.areaId===actor.areaId)return true;
      if(!priority&&ctx.ambientHuntGate && window.WildlifeFoodWeb?.canStartAmbientHunt?.(actor,best,players,ctx,10,'veteran')===false)return true;
      if(actor.state!=='patrol-chase'&&actor.state!=='chase'){actor.homeX=actor.x;actor.homeY=actor.y;} // Anchor the fight to this encounter, never the original den.
      if((players||[]).includes(best)||best.isPlayer||best.isCompanion){actor.state='chase';actor.targetPlayer=best;actor.targetCreature=null;}
      else{actor.state='patrol-chase';actor.targetCreature=best;actor.targetPlayer=null;}
    }
    return true;
  }
  function rng(seed){let state=seed>>>0;return()=>{state=(state+0x6D2B79F5)>>>0;let t=Math.imul(state^(state>>>15),state|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};}
  const painted=new WeakMap(); // Source-specific bounded cache of composited scar canvases.
  const MAX_SCAR_CANVAS_EDGE=1024; // Same display bound as genotype composites: native tzatzul art is 1617x1000 (~6.2MiB per slot retained).
  const MAX_SCAR_CANVASES_PER_SOURCE=2; // LRU: current + previous veteran per role; daily wanderers must not accumulate ~18MiB each.
  function scarredCanvas(source,record,role='body'){
    const spec=tier(record);if(!spec||!source||typeof document==='undefined')return source;
    const sourceWidth=source.naturalWidth||source.width,sourceHeight=source.naturalHeight||source.height;if(!sourceWidth||!sourceHeight)return source;
    const key=record.rank+':'+record.seed+':'+role;let cache=painted.get(source);
    if(cache?.has(key)){const hit=cache.get(key);cache.delete(key);cache.set(key,hit);return hit;} // Refresh LRU order on remount.
    const scale=Math.min(1,MAX_SCAR_CANVAS_EDGE/Math.max(sourceWidth,sourceHeight)); // Paint at display size: less retained memory and a shorter synchronous paint on mount.
    const width=Math.max(1,Math.round(sourceWidth*scale)),height=Math.max(1,Math.round(sourceHeight*scale));
    const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});if(!ctx)return source;
    ctx.drawImage(source,0,0,width,height);const base=ctx.getImageData(0,0,width,height),pixels=base.data;
    let left=width,right=-1,top=height,bottom=-1;
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){const i=(y*width+x)*4;if(pixels[i+3]>80){left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);}}
    if(right<left)return source;
    const overlay=document.createElement('canvas');overlay.width=width;overlay.height=height;
    const pen=overlay.getContext('2d'),random=rng(record.seed);
    const span=Math.max(1,Math.hypot(right-left,bottom-top)); // Normalize scar lengths to actual opaque sprite bounds.
    pen.lineCap='round';pen.lineJoin='round';
    for(let n=0;n<spec.cuts;n++){
      const x=left+(right-left)*random(),y=top+(bottom-top)*random(),angle=random()*Math.PI*2;
      const length=span*spec.length*(.4+random()*.8),bend=(random()-.5)*length*.38;
      const dx=Math.cos(angle),dy=Math.sin(angle);
      const path=()=>{pen.beginPath();pen.moveTo(x-dx*length*.5,y-dy*length*.5);pen.lineTo(x-dy*bend,y+dx*bend);pen.lineTo(x+dx*length*.5,y+dy*length*.5);};
      pen.strokeStyle='rgba(101,39,57,.70)';pen.lineWidth=Math.max(1.2,span*.008);path();pen.stroke();
      pen.strokeStyle='rgba(239,151,166,.90)';pen.lineWidth=Math.max(.75,span*.004);path();pen.stroke();
    }
    const marks=pen.getImageData(0,0,width,height).data;
    for(let i=0;i<pixels.length;i+=4){
      if(pixels[i+3]<16||Math.max(pixels[i],pixels[i+1],pixels[i+2])<42||!marks[i+3])continue; // Preserve transparent pixels and authored black ink.
      const a=marks[i+3]/255;for(let k=0;k<3;k++)pixels[i+k]=Math.round(pixels[i+k]*(1-a)+marks[i+k]*a);
    }
    ctx.putImageData(base,0,0);if(!cache){cache=new Map();painted.set(source,cache);}
    cache.set(key,canvas);while(cache.size>MAX_SCAR_CANVASES_PER_SOURCE)cache.delete(cache.keys().next().value);debug.painted++;return canvas;
  }
  window.VeteranWildlife=Object.freeze({MIN_TOWN_VALUE,TIERS,valid,tier,roll,spawnOptions,definition,configure,fleeing,renderGenotypeFor,updateThreat,scarredCanvas,debugSnapshot:()=>({...debug})});
})();
