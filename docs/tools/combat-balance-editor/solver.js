/* Read-only balance draft solver. No gameplay imports, saves, or live tuning. */
(function(root){
'use strict';
const clamp=(n,lo,hi)=>Math.max(lo,Math.min(hi,n));
const integer=(n,lo,hi)=>Number.isInteger(n)&&n>=lo&&n<=hi;
const num=(n,f=0)=>typeof n==='number'&&Number.isFinite(n)?n:f;
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o||{},k);
const positive=n=>typeof n==='number'&&Number.isFinite(n)&&n>0;
const round=n=>Number(n.toFixed(6));
const stat=(m,k)=>Math.max(.1,1+num(m.stats[k]));
const pet=(m,k)=>Math.max(.1,1+num(m.companion[k]));
const rank=(m,k)=>num(m.perkRanks[k]);
const fields=['stat','afflictions','quickBonusAfflictions']; // Additive mastery channels; duration/instant effects are not assumed additive.
const blank=()=>({stats:{},companion:{},perkRanks:{}});
function trinketMetrics(d,settings){
  const metric=(id,label,stats,perkRanks,companion,score)=>({id,label,keys:{stats,perkRanks,companion},score});
  const healthKeys=['outgoingHealthDamage',...(settings.lowHealth?['lowHealthDamage']:[]),...(settings.prone?['proneTargetDamage']:[]),...(settings.ranged?['rangedDamage']:[])];
  const health=m=>healthKeys.reduce((p,k)=>p*stat(m,k),1);
  const rows=[
    metric('health','Conditional direct Health',healthKeys,[],[],health),
    metric('footing','Outgoing Footing',['outgoingFootingDamage',...(settings.heavy?['heavyFootingDamage']:[])],['increaseFootingDamage'],[],m=>stat(m,'outgoingFootingDamage')*(settings.heavy?stat(m,'heavyFootingDamage'):1)*(1+.1*rank(m,'increaseFootingDamage'))),
    metric('ehp','Effective direct Health',['maxHealth','incomingHealthDamage'],['increaseHealth'],[],m=>stat(m,'maxHealth')*(1+.08*rank(m,'increaseHealth'))/stat(m,'incomingHealthDamage')),
    metric('efficiency','Attack Stamina efficiency',['attackStaminaCost',...(settings.heavy?['heavyAttackStaminaCost']:[])],['reduceStaminaUse'],[],m=>1/(stat(m,'attackStaminaCost')*(settings.heavy?stat(m,'heavyAttackStaminaCost'):1)*(1-Math.min(.6,.08*rank(m,'reduceStaminaUse'))))),
    metric('damageWithRanks','Direct Health incl. gear-granted damage ranks',healthKeys,['empowerRawDamage',...(settings.heavy?['empowerHeavyAttacks']:[]),...(settings.quick?['empowerQuickAttacks']:[]),...(settings.defensive?['empowerDefensiveAttacks']:[])],[],m=>health(m)*(1+.08*rank(m,'empowerRawDamage'))*(settings.heavy?1+.08*rank(m,'empowerHeavyAttacks'):1)*(settings.quick?1+.08*rank(m,'empowerQuickAttacks'):1)*(settings.defensive?1+.08*rank(m,'empowerDefensiveAttacks'):1)),
  ];
  const defs=Object.values(d.trinketDefinitions);
  for(const channel of ['stats','companion','perkRanks']){
    const keys=[...new Set(defs.flatMap(t=>Object.keys(t.effects?.[channel]||{})))].sort();
    for(const key of keys)rows.push(metric(channel+':'+key,channel+' · '+key,channel==='stats'?[key]:[],channel==='perkRanks'?[key]:[],channel==='companion'?[key]:[],m=>channel==='stats'?stat(m,key):channel==='companion'?pet(m,key):rank(m,key)));
  }
  return rows;
}
function searchTrinkets(d,settings,metric){
  const budget=settings.budget;if(!integer(budget,0,11))throw Error('Attunement must be an integer 0–11.');
  const choices=Object.values(d.trinketDefinitions).filter(t=>Object.entries(metric.keys).some(([channel,keys])=>keys.some(k=>own(t.effects?.[channel],k))));
  const items=choices.map(t=>{
    const cost=t.attunementCost;if(!integer(cost,1,11))throw Error('Invalid cost: '+t.id+' (1–11 required).');
    const limit=Math.min(settings.duplicates?11:1,settings.stock?.[t.id]??11);if(!integer(limit,0,11))throw Error('Invalid stock: '+t.id);
    const changes=[];for(const [channel,keys] of Object.entries(metric.keys))for(const k of keys){
      const v=t.effects?.[channel]?.[k];if(channel==='perkRanks'){if(own(t.effects?.[channel],k)&&!integer(v,0,99))throw Error('Invalid rank bonus: '+t.id);if(v>0)changes.push([channel,k,v]);}
      else if(own(t.effects?.[channel],k)){if(!positive(v))throw Error('Invalid multiplier: '+t.id+' / '+k);changes.push([channel,k,v-1]);}
    }
    return {id:t.id,name:t.displayName||t.id,cost,limit,changes};
  });
  let min=null,max=null,count=0;const state=blank(),picks=[];
  function visit(i,left){
    if(i===items.length){const value=metric.score(state);if(!Number.isFinite(value))throw Error('Nonfinite objective: '+metric.label);count++;
      const spent=budget-left;
      function record(){return {value:round(value),cost:spent,picks:[...picks.map(p=>({...p})),...(metric.detail?.(state)||[])]};}
      if(!min||value<min.raw-1e-9||(Math.abs(value-min.raw)<=1e-9&&spent<min.cost))min={...record(),raw:value};
      if(!max||value>max.raw+1e-9||(Math.abs(value-max.raw)<=1e-9&&spent<max.cost))max={...record(),raw:value};
      return;
    }
    const item=items[i],n=Math.min(item.limit,Math.floor(left/item.cost));
    const old=item.changes.map(([c,k])=>state[c][k]||0); // Restore precisely; no accumulated floating drift between branches.
    for(let j=0;j<=n;j++){
      if(j)picks.push({id:item.id,label:item.name,count:j});
      for(let x=0;x<item.changes.length;x++){const [c,k,v]=item.changes[x];state[c][k]=old[x]+j*v;}
      visit(i+1,left-j*item.cost);
      if(j)picks.pop();
    }
    for(let x=0;x<item.changes.length;x++){const [c,k]=item.changes[x];state[c][k]=old[x];}
  }
  visit(0,budget);delete min.raw;delete max.raw;
  return {id:metric.id,label:metric.label,min,max,count,scope:'Relevant accessory allocations; unused budget allowed. Unrelated gear omitted.'};
}
function masteryOption(d,group,rank,id,overrides={}){
  const option=d.masteryOptions[id];if(!option)throw Error('Missing mastery option '+id);
  const key=group.owner+'/'+group.attack+'/'+group.type+'/'+rank+'/'+id;
  const patch=overrides[key];if(!patch)return option;
  const value=JSON.parse(JSON.stringify(option));
  for(const [field,props] of Object.entries(patch))for(const [name,n] of Object.entries(props)){
    if(!own(option[field],name)||typeof option[field][name]!=='number'||!Number.isFinite(n))throw Error('Invalid mastery override '+key);
    value[field][name]=n;
  }
  return value;
}
function masteryRanges(d,group,settings,overrides={}){
  const level=settings.rank;if(!integer(level,0,5))throw Error('Mastery rank must be 0–5.');
  const rows=group.ranks.slice(0,level).map(r=>({rank:r.rank,options:(settings.lessons?r.options:r.options.slice(0,2)).map(id=>({id,o:masteryOption(d,group,r.rank,id,overrides)}))}));
  const keys=[...new Set(group.ranks.flatMap(r=>r.options.flatMap(id=>fields.flatMap(f=>Object.keys(masteryOption(d,group,r.rank,id,overrides)[f]||{}).map(k=>f+':'+k)))))].sort();
  const power=group.owner==='player'?Math.max(0,1-settings.immundanity*d.enchantments.tuning.MASTERY_POWER_LOSS_PER_IMMUNDANITY):1;
  const isFinisher=group.owner==='player'&&/Finisher$/.test(group.attack);
  const hasKnockdown=group.ranks.some(r=>r.options.some(id=>masteryOption(d,group,r.rank,id,overrides).quickBonusDebuff?.id==='knockdown'));
  if(hasKnockdown)keys.push('knockdown:secondsAdded');
  const floorKeys=new Set(['staminaCostMul','drainMul','absorbMul','cooldownMul','idleDrainMul','zipCostMul','zipCooldownMul']);
  return {count:rows.reduce((n,r)=>n*r.options.length,1),rows:keys.map(key=>{
    const [f,k]=key.split(':');const get=x=>f==='knockdown'?(x.o.quickBonusDebuff?.id==='knockdown'?Math.max(0,num(x.o.quickBonusDebuff.durationS)):0):num(x.o[f]?.[k]);
    function extreme(max){
      const picks=rows.map(r=>{const pick=r.options.reduce((a,b)=>(max?get(a)>=get(b):get(a)<=get(b))?a:b);return {rank:r.rank,id:pick.id,label:pick.o.label,value:get(pick)};});
      let value=picks.reduce((n,p)=>n+p.value,0)*power;
      if(f==='knockdown'&&group.owner==='player')value*= (isFinisher ? .5 : (settings.conditionStacks??2))*(settings.targetPronePower??1);
      if(f==='stat'&&floorKeys.has(k)&&group.owner==='player')value=Math.max(-1,value);
      return {value:round(value),picks};
    }
    return {id:key,label:f==='knockdown'?'Knockdown seconds added per qualifying proc':key,min:extreme(false),max:extreme(true)};
  }),nonAdditive:rows.flatMap(r=>r.options.filter(x=>x.o.quickBonusDebuff||x.o.quickBonusInstantEffect).map(x=>({rank:r.rank,id:x.id,label:x.o.label,debuff:x.o.quickBonusDebuff,instant:x.o.quickBonusInstantEffect}))),power};
}
function weaponRanges(d,pairs,settings){
  const result=[];const shapes=d.weaponShapes,metals=d.metalProfiles;
  const allowedMetals=settings.metal==='all'?Object.keys(metals):[settings.metal];
  const ranks=d.reforgeRanks.filter(r=>r.obtainable&&r.rank<=settings.reforge);if(!ranks.length)throw Error('No obtainable reforge rank at this limit.');
  const rankList=settings.allReforges?ranks:[ranks.at(-1)];
  const defaults={power:1,speed:1,range:1,efficiency:1,attackPower:12};
  const candidates=settings.modular?pairs.map(p=>{const shaft=shapes[p.shaftShape]||defaults,head=shapes[p.headShape]||defaults;const stats=Object.fromEntries(Object.keys(defaults).map(k=>[k,shaft[k]*(1+.5*(head[k]/defaults[k]-1))]));return {label:p.shaft+' + '+p.head,tag:p.tag,stats};}):Object.entries(shapes).flatMap(([shape,stats])=>['sharp','blunt'].map(tag=>({label:shape,tag,stats})));
  for(const c of candidates.filter(c=>!settings.weaponTag||c.tag===settings.weaponTag))for(const metal of allowedMetals)for(const r of rankList){
    if(!own(metals,metal))throw Error('Unknown metal');
    const s=c.stats,m=metals[metal],mf=k=>num(m[k],1);
    if(Object.keys(defaults).some(k=>!positive(s[k]))||Object.values(m).some(v=>!positive(v))||!positive(r.multiplier))throw Error('Weapon values must be positive.');
    const speed=s.speed*mf('attackSpeed'),eff=s.efficiency/mf('staminaCost'),health=s.power*mf('directDamage')*mf(c.tag+'Damage')*r.multiplier;
    result.push({label:c.label+' · '+metal+' · '+c.tag+' · R'+r.rank,health,speed,range:s.range,efficiency:eff,attackPower:s.attackPower,healthPerTempo:health*speed,healthPerStamina:health*eff,healthAfflictionPerTempo:s.attackPower*speed*mf('healthAffliction'),footingIndex:s.power*mf(c.tag+'Damage')*mf('footingDamage')*r.multiplier});
  }
  if(!result.length)throw Error('No weapon candidates.');
  return {count:result.length,rows:['health','speed','range','efficiency','attackPower','healthPerTempo','healthPerStamina','healthAfflictionPerTempo','footingIndex'].map(k=>{
    const extrema=max=>{const x=result.reduce((a,b)=>(max?a[k]>=b[k]:a[k]<=b[k])?a:b);return {value:round(x[k]),picks:[{label:x.label}]};};
    return {id:k,label:k,min:extrema(false),max:extrema(true)};
  })};
}
function companionRanges(d,s,settings){
  const kinds=d.companionTraining.trees.companion;
  const species=settings.species;
  const eligible=kinds.filter(p=>!p.speciesKind||p.speciesKind===species||(p.speciesKind==='*'&&!d.companionTraining.species[species]));
  const maxRank=id=>eligible.find(p=>p.id===id)?.maxRank||0;
  if(eligible.some(p=>!integer(p.maxRank,0,99)))throw Error('Invalid companion rank cap.');
  const budget=Math.round(settings.companionLevel/30*Math.ceil(eligible.reduce((n,p)=>n+p.maxRank,0)*.5));
  const t=d.enchantments.tuning,mark=settings.marked?1+t.SICCED_COMPANION_POWER_BONUS*(1+(settings.formulaRank-1)*t.AFFLICTION_FORMULA_LEVEL_STEP)*(1+settings.immundanity*t.ENCHANTMENT_POWER_PER_IMMUNDANITY):1;
  if(!positive(mark))throw Error('Invalid Sicced multiplier.');
  const allowed=settings.attack==='guardCharge'?['balanced','drive']:settings.attack==='grehlrStink'?['balanced','affliction']:settings.attack==='swarm'?['balanced','power','affliction']:settings.attack==='causticPellet'?['balanced','power','drive','affliction']:settings.attack==='rearKick'?['balanced','stagger','drive','power']:Object.keys(s.tactical.EFFECTS);
  const rows=[];
  for(const [channel,id,key] of [['damage','companionClaws','damage'],['footing','companionStagger','footingDamage'],['affliction','companionFester','affliction']]){
    const metric=trinketMetrics(d,settings).find(m=>m.id==='companion:'+channel);const gear=metric?searchTrinkets(d,settings,metric):{min:{value:1,picks:[]},max:{value:1,picks:[]},count:1};
    let min=null,max=null,count=0;
    for(const focus of allowed)for(let r=0;r<=Math.min(budget,maxRank(id));r++)for(let ls=0;ls<=Math.min(budget-r,settings.ownerDowned?maxRank('companionLastStand'):0);ls++){
      const focusMul=s.tactical.EFFECTS[focus]?.[channel],training=(1+r*d.companionTraining.resilience[key])*(1+ls*d.companionTraining.resilience.lastStandDamage);
      if(!positive(focusMul)||!positive(training))throw Error('Invalid focus/training multiplier.');
      for(const side of ['min','max']){
        const g=gear[side],value=g.value*mark*focusMul*training;count++;
        const record={value:round(value),raw:value,cost:g.cost,picks:[...g.picks,{label:'Focus: '+focus},{label:id+' '+r},{label:'Guardian Fury '+ls},{label:'Sicced '+round(mark)+'×'}]};
        if(!min||value<min.raw)min=record;if(!max||value>max.raw)max=record;
      }
    }
    delete min.raw;delete max.raw;rows.push({id:channel,label:'Companion '+channel,min,max,count:gear.count,trainingBudget:budget});
  }
  return {rows,budget,mark,scope:'Exact channel extremes over relevant trinkets, eligible focus and relevant general training ranks. Fixed mark scenario; excludes species base attack, species-specific training, timing and attack mastery. Zero-damage moves do not gain damage from a multiplier.'};
}
function perkRanges(d,settings){
  const perks=d.combatPerks,budget=settings.perkBudget;
  if(!integer(budget,0,100)||perks.some(p=>!integer(p.maxRank,0,99)||!integer(p.tier,1,4)))throw Error('Invalid perk budget or rank cap.');
  const thresholds=[0,10,20,30]; // Live tier gates, not bonus ranks.
  function buildFor(target,n){
    const chosen={},ordered=perks.slice().sort((a,b)=>a.tier-b.tier),cost=n;let spent=0;
    if(n===0)return {};
    for(let tier=1;tier<target.tier;tier++){
      const need=thresholds[tier];
      for(const p of ordered.filter(p=>p.tier<=tier&&p.id!==target.id)){
        const add=Math.min(p.maxRank-(chosen[p.id]||0),Math.max(0,need-spent));if(add){chosen[p.id]=(chosen[p.id]||0)+add;spent+=add;}
      }
      if(spent<need)return null;
    }
    if(spent+cost>budget)return null;chosen[target.id]=n;return chosen;
  }
  return perks.map(p=>{
    let max=0,build={};for(let n=1;n<=p.maxRank;n++){const candidate=buildFor(p,n);if(candidate){max=n;build=candidate;}}
    return {id:p.id,label:p.name,min:{value:0,picks:[]},max:{value:max,picks:Object.entries(build).map(([id,count])=>({label:perks.find(p=>p.id===id).name,count}))}};
  });
}
// Exact relevant purchased-rank tuples. Unrelated ranks are legal prerequisite fillers.
// Fill earlier tiers before entering the next; no purchase can use a bonus rank to unlock a tier.
function relevantPerkBuilds(d,budget,ids){
  if(!integer(budget,0,100)||d.combatPerks.some(p=>!integer(p.maxRank,0,99)||!integer(p.tier,1,4)))throw Error('Invalid perk constraints.');
  const perks=d.combatPerks,targets=ids.map(id=>perks.find(p=>p.id===id)).filter(Boolean),out=[];
  const caps=[0,10,20,30];
  function realize(wanted){
    const chosen={},used=new Set(ids);let spent=0;
    const highest=Math.max(1,...targets.filter(p=>wanted[p.id]>0).map(p=>p.tier));
    for(let tier=1;tier<=highest;tier++){
      if(spent<caps[tier-1])return null;
      for(const p of targets.filter(p=>p.tier===tier)){const count=wanted[p.id];if(count){chosen[p.id]=count;spent+=count;}}
      if(tier<highest){
        const need=caps[tier];
        for(const p of perks.filter(p=>p.tier<=tier&&!used.has(p.id))){
          const add=Math.min(p.maxRank-(chosen[p.id]||0),Math.max(0,need-spent));if(add){chosen[p.id]=(chosen[p.id]||0)+add;spent+=add;}
        }
        if(spent<need)return null;
      }
    }
    return spent<=budget?{ranks:{...wanted},chosen,spent}:null;
  }
  function visit(i,wanted){
    if(i===targets.length){const b=realize(wanted);if(b)out.push(b);return;}
    const p=targets[i];for(let n=0;n<=Math.min(p.maxRank,budget);n++){wanted[p.id]=n;visit(i+1,wanted);}
  }
  visit(0,{});return out;
}
function combinedHealth(d,pairs,group,settings,overrides={}){
  if(group.owner!=='player'||group.attack==='blinkDodge')throw Error('Choose a player melee attack for the combined direct-hit index.');
  const quick=/^(balanceBreaker|crossStrike|groundingStrike|momentumBreaker|retaliator|reelingStrike|crushingCorner|bloodiedResolve|opportunistJab|exhaustCutter|backstabFlick|mercySpike)$/.test(group.attack);
  const heavy=group.attack==='chargedBreaker'||group.attack==='acceleratingFlurry'||/Finisher$/.test(group.attack);
  const defensive=group.attack==='counterShield';
  const scenario={...settings,ranged:false,quick,heavy,defensive,weaponTag:group.type};
  const base=trinketMetrics(d,scenario).find(m=>m.id==='damageWithRanks');
  const ids=base.keys.perkRanks,builds=relevantPerkBuilds(d,settings.perkBudget,ids);
  const healthKeys=base.keys.stats;
  function best(m,side){
    let answer=null;
    for(const b of builds){
      const value=healthKeys.reduce((v,k)=>v*stat(m,k),1)*ids.reduce((v,k)=>v*(1+.08*(rank(m,k)+num(b.ranks[k]))),1);
      if(!answer||(side==='max'?value>answer.value:value<answer.value))answer={value,b};
    }return answer;
  }
  const gear={};
  for(const side of ['min','max']){
    const metric={...base,score:m=>best(m,side).value,detail:m=>Object.entries(best(m,side).b.chosen).map(([id,count])=>({label:'Purchased '+(d.combatPerks.find(p=>p.id===id)?.name||id),count}))};
    gear[side]=searchTrinkets(d,scenario,metric)[side];
  }
  const mastery=masteryRanges(d,group,scenario,overrides).rows.find(r=>r.id==='stat:damageMul');
  const weapon=weaponRanges(d,pairs,scenario).rows.find(r=>r.id==='health');
  const row={id:'combinedHealth',label:'Normalized direct-hit Health index'};
  for(const side of ['min','max']){
    const g=gear[side],m=mastery?.[side]||{value:0,picks:[]},w=weapon[side];
    row[side]={value:round(g.value*Math.max(0,1+m.value*(/Finisher$/.test(group.attack) ? .5 : 1))*w.value),picks:[...w.picks,...g.picks,...m.picks.map(p=>({...p,label:'Mastery '+p.label}))],cost:g.cost};
  }
  return {rows:[row],scope:'Combined weapon + gear + legal purchased combat ranks + chosen melee mastery tree. Conditional hit index only: no base attack amount, target resistance/prone damage rule, hit rate, alchemy, enchantment hit effects or other runtime systems. For combo finishers, this uses the selected finisher tree alone, not both combo trees.'};
}
const api={trinketMetrics,searchTrinkets,masteryRanges,masteryOption,weaponRanges,companionRanges,perkRanges,relevantPerkBuilds,combinedHealth};
if(typeof module==='object'&&module.exports)module.exports=api;else root.BalanceMath=api;
})(typeof window!=='undefined'?window:globalThis);
