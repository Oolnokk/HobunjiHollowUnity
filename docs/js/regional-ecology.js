// Scene-free regional wildlife cohorts. One decision per civil game day, not
// simulated attacks, individual juveniles, vegetation tiles or historical replay.
// WildlifeSpawn provides authored slots and actual living actors; only the
// unmaterialized reserve belongs here. Named/quest/den-mother actors stay native.
(() => {
  'use strict';
  const MAX_GROUPS = 512; // Corrupt-save guard; generated regions contain far fewer cohorts.
  const MAX_ADULTS = 32; // Existing authored packs are at most five adults.
  const MATURITY_DAYS = 3; // Illustrative wild juvenile cohort, not the ranch growth mechanic.
  const bounded = (n, lo, hi, fallback = lo) => Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : fallback;
  function roll(seed) {
    let h=2166136261; // Independent deterministic stream, never perturb combat or authored terrain RNG.
    for (const ch of seed) h=Math.imul(h^ch.charCodeAt(0),16777619);
    h=Math.imul(h^(h>>>16),0x85ebca6b);h=Math.imul(h^(h>>>13),0xc2b2ae35);
    return ((h^(h>>>16))>>>0)/4294967296;
  }

  function validDisruption(value,day){
    return value?.day===day&&['porakaneki','omgurku'].includes(value.tribe)&&Number.isInteger(value.slot)&&value.slot>=0&&value.slot<4
      ? {day,tribe:value.tribe,slot:value.slot}:null;
  }
  function create() {
    let identity=null, cycle=null; // Save scope; no scene/grid references.
    const regions=new Map(); // Only generated regions and their authored cohort slots.
    const imported=new Map(); // Validated against actual layout/specs when the region is first registered.
    function reset() { identity=null;cycle=null;regions.clear();imported.clear(); }
    function sync(key, year, saved) {
      if (identity===key) return;
      reset();identity=key;cycle=year;
      if(saved?.version!==1||saved.cycle!==year||!Array.isArray(saved.regions))return;
      for(const region of saved.regions.slice(0,32)) {
        if(typeof region?.zone!=='string'||region.zone.length>160||!Array.isArray(region.groups))continue;
        imported.set(region.zone,{...region,groups:region.groups.slice(0,MAX_GROUPS)});
      }
    }
    function register(zone, specs, day, live) {
      let r=regions.get(zone); // Restored scalar state is independent of scene construction.
      const saved=imported.get(zone);
      if(!r) {
        r={zone,day:Math.min(day,bounded(saved?.day,1,Number.MAX_SAFE_INTEGER,day)),food:bounded(saved?.food,0,100,100),
          pressure:bounded(saved?.pressure,0,8),rivalry:bounded(saved?.rivalry,0,4),
          losses:bounded(saved?.losses,0,Number.MAX_SAFE_INTEGER),births:bounded(saved?.births,0,Number.MAX_SAFE_INTEGER),
          grown:bounded(saved?.grown,0,Number.MAX_SAFE_INTEGER),groups:new Map()};
        r.disruption=validDisruption(saved?.disruption,r.day);
        regions.set(zone,r);
      }
      const prior=new Map((saved?.groups||[]).filter(g=>typeof g?.key==='string').map(g=>[g.key,g]));
      const keep=new Set(); // Removed/collapsed/repurposed dens cannot hold latent populations.
      for(const s of specs.slice(0,MAX_GROUPS)) {
        if(!s?.key||!s.kind||!Number.isInteger(s.min)||!Number.isInteger(s.max)||s.min<1||s.max<s.min||s.max>MAX_ADULTS)continue;
        keep.add(s.key);
        const existing=r.groups.get(s.key);
        if(existing?.kind===s.kind){existing.lastLive=live(s.key);continue;}
        const old=prior.get(s.key),n=live(s.key);
        const usable=old?.kind===s.kind;
        const initial=s.min+Math.floor(roll(identity+'|'+s.key+'|capacity')*(s.max-s.min+1));
        // On reload the saved total is latent. Already-live actors are not counted again.
        const reserve=usable?Math.max(0,bounded(old.adults,0,MAX_ADULTS)-n):n>0||s.previouslySeeded?0:initial;
        r.groups.set(s.key,{key:s.key,kind:s.kind,prey:!!s.prey,min:s.min,max:s.max,capacity:bounded(old?.capacity,s.min,s.max,s.max),
          reserve,lastLive:n,young:usable?bounded(old.young,0,1):0,maturity:usable?bounded(old.maturity,0,MATURITY_DAYS):0});
      }
      for(const key of r.groups.keys())if(!keep.has(key))r.groups.delete(key);
      imported.delete(zone);return r;
    }
    function refreshLive(zone,live){for(const g of regions.get(zone)?.groups.values()||[])g.lastLive=live(g.key);}
    function group(zone,key){return regions.get(zone)?.groups.get(key)||null;}
    function reserve(zone,key){return group(zone,key)?.reserve??null;}
    function consume(zone,key,amount) {
      const g=group(zone,key);
      if(g&&Number.isFinite(amount)&&amount>0){const consumed=Math.min(g.reserve,Math.floor(amount));g.reserve-=consumed;g.lastLive+=consumed;} // Consume only actual successful factory outputs.
    }
    function forgetGroup(zone,key){regions.get(zone)?.groups.delete(key);const old=imported.get(zone);if(old)old.groups=old.groups.filter(g=>g.key!==key);}
    function rebase(day) {
      for(const r of [...regions.values(),...imported.values()]){
        if(validDisruption(r.disruption,r.day))r.disruption.day=day;else r.disruption=null;
        r.day=day; // Debug/restore changes the epoch, not the represented juvenile age or duration of a withdrawal.
      }
    }
    function advance(zone,day,context) {
      const r=regions.get(zone);
      if(!r||!Number.isInteger(day)||day<=r.day)return false;
      r.day=day;r.disruption=null; // At most one coarse decision if a region was unavailable across a jump.
      if(context.sheltered)return true;
      const live=context.live,adultCount=g=>g.reserve+live(g.key); // Runtime roster + latent adults, never two copies of a cohort.
      let prey=Math.max(0,context.herdAdults||0),predators=0;
      for(const g of r.groups.values())if(g.prey)prey+=adultCount(g);else predators+=adultCount(g);
      const capacity=Math.max(8,context.browseCapacity||8);
      r.food=bounded(r.food+(context.rain?22:16)-Math.ceil(prey*30/capacity),0,100); // Representative browse biomass, not trees/berries/loot.
      r.pressure=bounded(context.huntWindows,0,8);
      r.rivalry=bounded(context.rivalWindows,0,4);
      const seed=identity+'|'+zone+'|'+day;
      // A contested day can make one existing ordinary expedition stay home
      // tomorrow. This is a real dispatch rule, not invented named casualties,
      // loot, reputation or a new faction AI. Only actual scheduled windows qualify.
      if(!context.observed&&(r.rivalry>0||context.banditCamps>0)){
        const possible=(context.nextWindows||[]).filter(v=>validDisruption({...v,day},day));
        if(possible.length&&roll(seed+'|retreat')<(r.rivalry>0?.65:.25)){
          const chosen=possible[Math.floor(roll(seed+'|withdrawal')*possible.length)];
          r.disruption={day,tribe:chosen.tribe,slot:chosen.slot};
        }
      }
      // An actual authored expedition opportunity can account for at most one
      // offscreen ordinary animal. Rival parties and intact bandit camps make
      // hunting less successful. No fabricated loot, player credit or boss death.
      if(!context.observed&&r.pressure>0&&roll(seed+'|hunt')<Math.min(.65,r.pressure*.13)/(1+r.rivalry*.35+(context.banditCamps||0)*.25)){
        const candidates=[...r.groups.values()].filter(g=>g.prey&&adultCount(g)>1);
        if(candidates.length){
          const g=candidates[Math.floor(roll(seed+'|quarry')*candidates.length)];
          if(g.reserve>0){g.reserve--;r.losses++;}
          else if(context.removeOrdinary?.(g.key)){r.losses++;g.lastLive=Math.max(0,g.lastLive-1);}
        }
      }
      for(const g of r.groups.values()){
        const adults=adultCount(g);
        if(adults===0){ // Retain the existing next-day recolonization rule for wiped ambient packs.
          g.young=0;g.maturity=0;g.reserve=Math.max(1,g.min);continue;
        }
        if(context.observed)continue; // Never age/recruit a partial visible pack or invent an offscreen encounter near a player.
        if(g.young){
          g.maturity=Math.max(0,g.maturity-1);
          if(g.maturity===0){if(adults<g.capacity){g.reserve++;r.grown++;}g.young=0;}
        }
        const resources=g.prey?r.food:Math.min(100,30+prey*3); // Predators depend on available prey, never kill ordinary animals via a nonlethal wildlife skirmish.
        const stress=g.prey?Math.min(.35,predators*.015+r.pressure*.025):0;
        if(!g.young&&adultCount(g)<g.capacity&&resources>=35&&roll(seed+'|birth|'+g.key)<Math.max(.1,.65-stress)){
          g.young=1;g.maturity=MATURITY_DAYS;r.births++;
        }
      }
      return true;
    }
    function snapshot(live) {
      const rows=[]; // Save detached scalar data only; restored adults materialize from the original factories.
      for(const r of regions.values())rows.push({zone:r.zone,day:r.day,food:r.food,pressure:r.pressure,rivalry:r.rivalry,
        losses:r.losses,births:r.births,grown:r.grown,disruption:r.disruption?{...r.disruption}:null,groups:[...r.groups.values()].map(g=>({key:g.key,kind:g.kind,capacity:g.capacity,
          adults:Math.min(MAX_ADULTS,g.reserve+live(g.key)),young:g.young,maturity:g.maturity}))});
      for(const r of imported.values())rows.push({...r,disruption:r.disruption?{...r.disruption}:null,groups:r.groups.map(g=>({...g}))}); // Preserve regions that have not loaded their layouts yet.
      return {version:1,cycle,regions:rows};
    }
    function census(live) {
      return [...regions.values()].map(r=>({zone:r.zone,day:r.day,food:r.food,huntWindows:r.pressure,rivalWindows:r.rivalry,
        losses:r.losses,births:r.births,grown:r.grown,disruption:r.disruption?{...r.disruption}:null,groups:r.groups.size,
        adults:[...r.groups.values()].reduce((n,g)=>n+g.reserve+live(g.key),0),
        latent:[...r.groups.values()].reduce((n,g)=>n+g.reserve,0),
        young:[...r.groups.values()].reduce((n,g)=>n+g.young,0)}));
    }
    return {reset,sync,register,refreshLive,reserve,consume,forgetGroup,rebase,advance,snapshot,census,group,food:zone=>regions.get(zone)?.food??null,expeditionBlocked(zone,tribe,day,slot){const d=regions.get(zone)?.disruption;return !!d&&d.day===day&&d.tribe===tribe&&d.slot===slot;}};
  }
  window.RegionalEcology=Object.freeze({create});
})();
