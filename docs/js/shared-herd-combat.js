// Shared combat decisions for real roaming herds. The hostile loop owns movement and damage.
(() => {
  'use strict';
  const STEP_S = .25; // Group perception cadence, independent of render frame rate.
  const RETREAT_FRACTION = .35; // Living adults relative to the original group size.
  const GRAZE_S = 90; // Shared route dwell time, measured in simulation seconds.
  const RETREAT_S = 20; // Prevent immediate re-engagement on the same grazing footprint.
  const SPECIES = new Set(['moot','voorg-ass','puktuk','uumkaoii-wild','uumkaoii']);
  const groups = new Map(); // Area-local records, rebuilt from the authoritative live roster.
  const clocks = new Map(); // Per-area accumulator for scoped multiplayer ticks.
  let identity = null, revision=0;
  let targetCache=new WeakMap(); // One nearest-rival selection per perception tick; death and retreat invalidate immediately. // World/cycle boundary invalidates all cached group decisions.
  function kind(c) { return String(c?.creatureKey || '').replace(/-(?:herd|den)-mother$/, ''); }
  function eligible(c) { return !!c?.herdKey && !c.veteran && !c.isCompanion && !c.banditCompanion && SPECIES.has(kind(c)); }
  function live(c,area) { return c?.health > 0 && !c._downed && !c._denHidden && !c._deathTransitionStarted && (!c.areaId || c.areaId === area); }
  function distance2(a,b) { return (a.x-b.x)**2+(a.y-b.y)**2; }
  function reset(key) { if(identity!==key){groups.clear();clocks.clear();targetCache=new WeakMap();identity=key;} }
  function state(c) { const g=c?._sharedHerd; return g && g.area===c.areaId && groups.get(g.key)===g ? g : null; }
  function fighting(c) { return state(c)?.mode==='fight'; }
  function controlled(c) { const mode=state(c)?.mode; return mode==='fight'||mode==='retreat'; }
  function opposing(a,b) { return eligible(a)&&eligible(b)&&a.herdKey!==b.herdKey&&a.areaId===b.areaId; }
  function clearCombat(c) {
    c.targetCreature=null;c.targetPlayer=null;c._voorgRearKickThreat=null;
    window.Combat?.telegraph?.cancel?.(c);window.Combat?.animalAttacks?.cancel?.(c);
  }
  function markCombatants(g) {
    const mark = window.PlayerDowned?.noteHerdCombatant; // Shared lifetime eligibility, independent of the herd's later retreat or despawn.
    if (mark) for (const c of g.members) if (live(c,g.area)) mark(c); // Dead, hidden or departed members cannot newly qualify.
  }
  function begin(g,target,reason) {
    if(!g||g.mode==='retreat'||!live(target,g.area)||target.herdKey===g.herdKey)return false;
    g.mode='fight';g.target=target;g.opponent=eligible(target)?target.herdKey:null;g.reason=reason;
    return true;
  }
  function onHit(c,attacker) {
    const g=state(c);
    if(!g||!live(attacker,g.area)||attacker===c||attacker.herdKey===c.herdKey)return false;
    if(g.mode==='retreat')return true;
    if(!fighting(c)&&(c.isHerdMother||kind(c)==='moot'||opposing(c,attacker))){
      if(begin(g,attacker,'attacked'))markCombatants(g); // Live damage dispatch can start a fight between perception ticks.
    } else if(fighting(c)&&live(c,g.area))window.PlayerDowned?.noteHerdCombatant?.(c); // Only this accepted hit needs immediate reconciliation; the next observed tick handles the roster.
    return fighting(c);
  }
  function choose(c,candidates,area) {
    let best=null,d=Infinity;
    for(const other of candidates||[])if(live(other,area)&&other!==c&&other.herdKey!==c.herdKey){const n=distance2(c,other);if(n<d){d=n;best=other;}}
    return best;
  }
  function retreat(g,tile,layout) {
    g.mode='retreat';g.remaining=RETREAT_S;g.target=null;g.opponent=null;
    const lead=g.members[0]; // Choose a different real grazing footprint, farthest from the encounter.
    const patches=(layout?.foliagePatches||[]).filter(p=>p.id!=null&&p.id!==g.patchId&&p.tiles?.length&&p.centroid);
    let best=null,d=0;
    for(const p of patches){const n=distance2(lead,{x:(p.centroid.x+.5)*tile,y:(p.centroid.y+.5)*tile});if(n>d){best=p;d=n;}}
    g.destination=best?{x:(best.centroid.x+.5)*tile,y:(best.centroid.y+.5)*tile}:null;
    if(best)assignPatch(g,best,tile);
    for(const c of g.members){clearCombat(c);c._animalSleeping=false;c.scaleY=1;c.state='return';}
    window.__farmLog?.('[herd] '+g.herdKey+' retreated with '+g.livingCount+'/'+g.initial,'wildlife');
  }
  function assignPatch(g,patch,tile) {
    g.patchId=patch.id;g.dwell=GRAZE_S;
    for(let i=0;i<g.members.length;i++){
      const c=g.members[i],p=patch.tiles[Math.floor(i*patch.tiles.length/g.members.length)];
      c.grazingPatchId=patch.id;c.grazingTile={x:p.x,y:p.y};
      c.herdHomeX=(patch.centroid.x+.5)*tile;c.herdHomeY=(patch.centroid.y+.5)*tile;
      c.homeX=(p.x+.5)*tile;c.homeY=(p.y+.5)*tile;c.herdSleepX=c.herdHomeX;c.herdSleepY=c.herdHomeY;
      c.wanderTarget=null;c._travelPath=null;
    }
  }
  function planGrazing(g,layout,tile,elapsed) {
    if(g.members.some(c=>c._herdMigrationGoal))return; // The civil-day route owns travel while leaving a zone.
    const raw=layout?.foliagePatches;
    if(!raw?.length)return;
    if(g.patchId!=null){
      if(!g.members.some(c=>c.state==='at-station-grazing'||c.state==='foraging-dig'||c.state==='foraging-chew'))return;
      g.dwell-=elapsed;
      if(g.dwell>0)return; // No foliage-list scan or allocation during normal grazing.
    }
    const patches=raw.filter(p=>p.id!=null&&p.tiles?.length&&p.centroid);
    if(!patches.length)return;
    if(g.patchId==null){
      const current=patches.find(p=>p.id===g.members[0].grazingPatchId)||patches.reduce((best,p)=>distance2(g.members[0],{x:(p.centroid.x+.5)*tile,y:(p.centroid.y+.5)*tile})<distance2(g.members[0],{x:(best.centroid.x+.5)*tile,y:(best.centroid.y+.5)*tile})?p:best);
      assignPatch(g,current,tile);return;
    }
    if(patches.length<2){g.dwell=GRAZE_S;return;} // Don't repeatedly scan a single-station layout after dwell expiry.
    const index=patches.findIndex(p=>p.id===g.patchId);
    assignPatch(g,patches[(index+1)%patches.length],tile);
    for(const c of g.members)if(!c._animalSleeping&&!c.prone&&!(c.knockbackT>0)&&!['herd-panic','chase','patrol-chase','fleeing-low-health'].includes(c.state)){c.state='return';window.WildlifeFoodWeb?.cancelForage?.(c);}
  }
  function end(g) {
    g.mode='idle';g.target=null;g.opponent=null;g.reason=null;
    for(const c of g.members){clearCombat(c);if(c.state==='chase'||c.state==='patrol-chase'||c.state==='herd-panic')c.state='return';}
  }
  function tick(dt,actors,players,companions,area,tile,layout,worldKey,unobserved=false,livingCounts=null,night=false) {
    reset(worldKey);
    const elapsed=(clocks.get(area)||0)+Math.max(0,dt||0);
    if(elapsed+1e-9<STEP_S){clocks.set(area,elapsed);return;} // Bank ordinary frame deltas; a 60 FPS player must see the same group decisions as an absent region.
    clocks.set(area,0);
    revision++; // Advance only on a perception pass, not every rendered frame.
    const active=new Map(); // One roster pass; pairwise checks are on groups, not every world actor.
    for(const c of actors||[])if(eligible(c)&&live(c,area)){
      const key=area+'|'+c.herdKey;let g=active.get(key);
      if(!g){g=groups.get(key)||{key,area,herdKey:c.herdKey,mode:'idle',initial:0};g.previous=g.members;g.members=[];active.set(key,g);groups.set(key,g);}
      g.members.push(c);c._sharedHerd=g;
    }
    for(const [key,g] of groups)if(g.area===area&&!active.has(key))groups.delete(key);
    const herdList=[...active.values()];
    for(const g of herdList){
      if(g.previous?.length&&!g.members.some(c=>g.previous.includes(c))){g.mode='idle';g.initial=0;g.target=null;g.opponent=null;g.patchId=null;g.reason=null;} // A legacy midnight replacement reusing a slot is not the previous herd.
      g.previous=null;
      g.livingCount=Math.max(g.members.length,livingCounts?.get(g.herdKey)||0); // Unobserved immobile adults still count as survivors, but do not move or attack.
      g.initial=Math.max(g.initial,g.livingCount,...g.members.map(c=>Number(c._herdInitialSize)||0)); // Retain original headcount across area handoff.
      if(unobserved&&g.mode==='fight'&&!g.opponent)end(g); // A departed player/NPC cannot remain the target of abstract off-area combat.
      if(g.mode==='retreat'){g.remaining-=elapsed;if(g.remaining<=0&&g.members.every(c=>distance2(c,{x:c.homeX,y:c.homeY})<=(tile*2)**2))end(g);continue;}
      if(g.mode==='fight'&&g.livingCount<=Math.max(1,Math.floor(g.initial*RETREAT_FRACTION))){retreat(g,tile,layout);continue;}
      if(g.mode==='fight'&&g.opponent){
        const other=active.get(area+'|'+g.opponent);
        if(!other||other.mode==='retreat'){end(g);continue;}
        g.target=choose(g.members[0],other.members,area);
      }
      if(g.mode==='fight'&&(!live(g.target,area)||(!g.opponent&&g.members.every(c=>distance2(c,g.target)>(tile*16)**2))))end(g);
      if(g.mode==='idle'){
        if(!night)planGrazing(g,layout,tile,elapsed);
        const mother=g.members.find(c=>c.isHerdMother);
        if(mother){
          const near=other=>live(other,area)&&other!==mother&&other.herdKey!==mother.herdKey&&distance2(mother,other)<=(tile*1.75)**2;
          let threat=null;
          for(const p of players||[])if(near(p)){threat=p;break;}
          if(!threat)for(const p of companions||[])if(near(p)){threat=p;break;}
          if(!threat)for(const p of actors||[])if((p.isBandit||p.isTribeHunter||p.veteran||opposing(mother,p))&&near(p)){threat=p;break;}
          if(threat)begin(g,threat,'mother approached');
        }
      }
    }
    // Same footprint AND local contact; a passing herd elsewhere does not magically join the battle.
    for(let i=0;i<herdList.length;i++)for(let j=i+1;j<herdList.length;j++){
      const a=herdList[i],b=herdList[j];if(a.mode!=='idle'||b.mode!=='idle')continue;
      if(a.members.some(c=>c._herdMigrationGoal)||b.members.some(c=>c._herdMigrationGoal))continue;
      const pa=a.members[0].grazingPatchId,pb=b.members[0].grazingPatchId;
      if(pa==null||pa!==pb)continue;
      const contact=a.members.some(c=>b.members.some(d=>distance2(c,d)<=(tile*3)**2));
      if(contact){begin(a,b.members[0],'shared grazing footprint');begin(b,a.members[0],'shared grazing footprint');
        window.__farmLog?.('[herd] '+a.herdKey+' vs '+b.herdKey,'wildlife');}
    }
    for(const g of herdList)if(g.mode==='fight'&&g.opponent){
      const other=active.get(area+'|'+g.opponent);
      if(!other||other.mode==='retreat')end(g);
      else if(other.mode==='idle')begin(other,g.members[0],'herd defense');
    }
    // Only finalized, observed encounters establish Second Wind eligibility.
    // Abstract off-area ecology and stale fights ending this tick must not turn passive wildlife into revival targets.
    if(!unobserved)for(const g of herdList)if(g.mode==='fight')markCombatants(g);
  }
  function onUnobservedDeath(victim,tile,layout){
    const g=state(victim);if(!g||g.mode!=='fight')return;
    const previousCount=g.members.length; // Only newly killed participating adults reduce the full survivor count.
    g.members=g.members.filter(c=>live(c,g.area)); // Reconcile the roster immediately within a coarse combat round.
    g.livingCount=Math.max(g.members.length,g.livingCount-(previousCount-g.members.length));
    if(g.livingCount>Math.max(1,Math.floor(g.initial*RETREAT_FRACTION)))return;
    const opponent=g.opponent&&groups.get(g.area+'|'+g.opponent); // Cancel remaining enemy strikes against this retreating herd.
    if(g.members.length)retreat(g,tile,layout);else end(g);
    if(opponent?.mode==='fight'&&opponent.opponent===g.herdKey)end(opponent);
  }
  function apply(c,players) {
    const g=state(c);if(!g||g.mode==='idle')return false;
    window.HobunjiTerritorialWildlife?.yieldToHerd?.(c); // Remove any warning-only zero-speed and infinite-cost overrides before shared combat.
    if(g.mode==='retreat'){if(c.state!=='return'){clearCombat(c);c.state='return';}return true;}
    if(!live(g.target,g.area)&&!g.opponent)return false;
    if(window.Combat?.animalAttacks?.isBusy?.(c)||window.Combat?.telegraph?.isBusy?.(c))return true;
    const other=g.opponent?groups.get(g.area+'|'+g.opponent):null;
    let target=g.target;
    if(g.opponent){
      if(!other||other.mode==='retreat')return false;
      let cached=targetCache.get(c); // Reuse the nearest rival for the 250 ms decision window.
      if(!cached||cached.revision!==revision||cached.other!==other||!live(cached.target,g.area)){
        cached={revision,other,target:choose(c,other.members,g.area)};targetCache.set(c,cached);
      }
      target=cached.target;
    }
    if(!live(target,g.area))return false;
    c._animalSleeping=false;c.scaleY=1;c._voorgRearKickThreat=null;
    const playerSide=target.isPlayer||(target.isCompanion&&!target.banditCompanion)||(players||[]).includes(target);
    c.state=playerSide?'chase':'patrol-chase';c.targetPlayer=playerSide?target:null;c.targetCreature=playerSide?null:target;
    return true;
  }
  window.SharedHerdCombat=Object.freeze({tick,apply,onHit,onUnobservedDeath,controlled,fighting,opposing,eligible,snapshot:()=>[...groups.values()].map(g=>({key:g.key,mode:g.mode,initial:g.initial,living:g.livingCount??g.members.length,reason:g.reason,opponent:g.opponent,patchId:g.patchId,dwell:g.dwell}))});
})();
