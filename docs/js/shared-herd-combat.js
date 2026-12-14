// Shared combat decisions for real roaming herds. The hostile loop owns movement and damage.
(() => {
  'use strict';
  const STEP_S = .25; // Group perception cadence, independent of render frame rate.
  const RETREAT_FRACTION = .35; // Living adults relative to the original group size.
  const RETREAT_S = 20; // Prevent immediate re-engagement on the same grazing footprint.
  const SPECIES = new Set(['moot','voorg-ass','puktuk','uumkaoii-wild','uumkaoii']);
  const groups = new Map(); // Area-local records, rebuilt from the authoritative live roster.
  const clocks = new Map(); // Per-area accumulator for scoped multiplayer ticks.
  let identity = null; // World/cycle boundary invalidates all cached group decisions.
  function kind(c) { return String(c?.creatureKey || '').replace(/-herd-mother$/, ''); }
  function eligible(c) { return !!c?.herdKey && !c.veteran && !c.isCompanion && !c.banditCompanion && SPECIES.has(kind(c)); }
  function live(c,area) { return c?.health > 0 && !c._downed && !c._denHidden && !c._deathTransitionStarted && (!c.areaId || c.areaId === area); }
  function distance2(a,b) { return (a.x-b.x)**2+(a.y-b.y)**2; }
  function reset(key) { if(identity!==key){groups.clear();clocks.clear();identity=key;} }
  function state(c) { const g=c?._sharedHerd; return g && groups.get(g.key)===g ? g : null; }
  function fighting(c) { return state(c)?.mode==='fight'; }
  function controlled(c) { const mode=state(c)?.mode; return mode==='fight'||mode==='retreat'; }
  function opposing(a,b) { return eligible(a)&&eligible(b)&&a.herdKey!==b.herdKey&&a.areaId===b.areaId; }
  function clearCombat(c) {
    c.targetCreature=null;c.targetPlayer=null;c._voorgRearKickThreat=null;
    window.Combat?.telegraph?.cancel?.(c);window.Combat?.animalAttacks?.cancel?.(c);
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
    if(c.isHerdMother||kind(c)==='moot'||fighting(c)||opposing(c,attacker))begin(g,attacker,'attacked');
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
    const patches=(layout?.foliagePatches||[]).filter(p=>p.tiles?.length&&p.centroid);
    let best=null,d=0;
    for(const p of patches){const n=distance2(lead,{x:(p.centroid.x+.5)*tile,y:(p.centroid.y+.5)*tile});if(n>d){best=p;d=n;}}
    g.destination=best?{x:(best.centroid.x+.5)*tile,y:(best.centroid.y+.5)*tile}:null;
    for(const c of g.members){clearCombat(c);c._animalSleeping=false;c.scaleY=1;c.state='return';
      if(g.destination){c.homeX=g.destination.x;c.homeY=g.destination.y;c.herdHomeX=c.homeX;c.herdHomeY=c.homeY;c.herdSleepX=c.homeX;c.herdSleepY=c.homeY;}
    }
    window.__farmLog?.('[herd] '+g.herdKey+' retreated with '+g.members.length+'/'+g.initial,'wildlife');
  }
  function end(g) {
    g.mode='idle';g.target=null;g.opponent=null;g.reason=null;
    for(const c of g.members){clearCombat(c);if(c.state==='chase'||c.state==='patrol-chase'||c.state==='herd-panic')c.state='return';}
  }
  function tick(dt,actors,players,companions,area,tile,layout,worldKey) {
    reset(worldKey);
    const elapsed=(clocks.get(area)||0)+Math.max(0,dt||0);
    if(elapsed<STEP_S)return;
    clocks.set(area,0);
    const active=new Map(); // One roster pass; pairwise checks are on groups, not every world actor.
    for(const c of actors||[])if(eligible(c)&&live(c,area)){
      const key=area+'|'+c.herdKey;let g=active.get(key);
      if(!g){g=groups.get(key)||{key,area,herdKey:c.herdKey,mode:'idle',initial:0};g.members=[];active.set(key,g);groups.set(key,g);}
      g.members.push(c);c._sharedHerd=g;
    }
    for(const [key,g] of groups)if(g.area===area&&!active.has(key))groups.delete(key);
    const herdList=[...active.values()];
    for(const g of herdList){
      g.initial=Math.max(g.initial,g.members.length);
      if(g.mode==='retreat'){g.remaining-=elapsed;if(g.remaining<=0)end(g);continue;}
      if(g.mode==='fight'&&g.members.length<=Math.max(1,Math.floor(g.initial*RETREAT_FRACTION))){retreat(g,tile,layout);continue;}
      if(g.mode==='fight'&&g.opponent){
        const other=active.get(area+'|'+g.opponent);
        if(!other||other.mode==='retreat'){end(g);continue;}
        g.target=choose(g.members[0],other.members,area);
      }
      if(g.mode==='fight'&&(!live(g.target,area)||distance2(g.members[0],g.target)>(tile*16)**2))end(g);
      if(g.mode==='idle'){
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
      const pa=a.members[0].grazingPatchId,pb=b.members[0].grazingPatchId;
      if(pa==null||pa!==pb)continue;
      const contact=a.members.some(c=>b.members.some(d=>distance2(c,d)<=(tile*3)**2));
      if(contact){begin(a,b.members[0],'shared grazing footprint');begin(b,a.members[0],'shared grazing footprint');
        window.__farmLog?.('[herd] '+a.herdKey+' vs '+b.herdKey,'wildlife');}
    }
    for(const g of herdList)if(g.mode==='fight'&&g.opponent){
      const other=active.get(area+'|'+g.opponent);
      if(other?.mode==='idle')begin(other,g.members[0],'herd defense');
    }
  }
  function apply(c,players) {
    const g=state(c);if(!g||g.mode==='idle')return false;
    if(g.mode==='retreat'){if(c.state!=='return'&&c.state!=='idle'){clearCombat(c);c.state='return';}return true;}
    if(!live(g.target,g.area))return false;
    if(c.prone||c.knockbackT>0||window.Combat?.animalAttacks?.isBusy?.(c)||window.Combat?.telegraph?.isBusy?.(c))return true;
    const other=g.opponent?groups.get(g.area+'|'+g.opponent):null;
    const target=other?choose(c,other.members,g.area):g.target;if(!target)return false;
    c._animalSleeping=false;c.scaleY=1;c._voorgRearKickThreat=null;
    const playerSide=target.isPlayer||target.isCompanion||(players||[]).includes(target);
    c.state=playerSide?'chase':'patrol-chase';c.targetPlayer=playerSide?target:null;c.targetCreature=playerSide?null:target;
    return true;
  }
  window.SharedHerdCombat=Object.freeze({tick,apply,onHit,controlled,fighting,opposing,eligible,snapshot:()=>[...groups.values()].map(g=>({key:g.key,mode:g.mode,initial:g.initial,living:g.members.length,reason:g.reason,opponent:g.opponent}))});
})();
