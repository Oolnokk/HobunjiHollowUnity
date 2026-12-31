// Shared, deterministic weekend leisure plans; existing schedules own the rest of each day.
(() => {
  'use strict';
  const OWNER = 'weekend-cliques';
  const DAYS = new Set(['Tothu','Uung','Anan']);
  const GROUPS = [
    { id:'smithy-friends', members:['sloomi','namui_u_hakaru','nashka_khibu'] },
    { id:'ginju-friends', members:['aliri_ginju','tooth_hatayap','foroji_funji'] },
    { id:'quiet-friends', members:['takua_ao_hakaru','oddclaw_unumanuk','spearhead_unumanuk'], quiet:true },
  ]; // Spearhead joins the quieter fishing/inn group while retaining the named Taku'a/Oddclaw pair.
  const MEMBERS = new Map(GROUPS.flatMap((group,g) => group.members.map((id,i) => [id,{group,g,i}])));
  const INN = 'map_i_inn';
  // Actual authored round tables and their physical stool instance IDs.
  const TABLES = [
    { id:'fmqnw2up79w9r', c:3,r:9, seats:[[3,11,'fmqj09nuf46cg'],[5,10,'fmqj09s9gcu2r'],[2,9,'fmqj09t02hklm'],[4,8,'fmqj09tmmlrts']] },
    { id:'fmqj05hcf9qyj', c:15,r:9, seats:[[17,10,'fmqj09loev97n'],[14,9,'fmqj09mimuxmp'],[16,8,'fmqj09n8jvodq'],[15,11,'fmqj09r8s0x0a']] },
  ];
  const ROOMS = {
    sloomi:['map_i_smithy_F2_sloomi',[[7,8],[9,8],[11,8]]],
    namui_u_hakaru:['map_i_temple_basement_twins',[[7,8],[9,8],[10,8]]],
    nashka_khibu:['map_i_carpenters_F2_nashka',[[7,8],[9,8],[11,8]]],
    aliri_ginju:['map_i_ginju_farmstead_F2_R2',[[7,8],[9,8],[11,8]]],
    tooth_hatayap:['map_i_unumanuk_household_bedroom',[[7,8],[9,8],[11,8]]],
    foroji_funji:['map_i_general_store_F2_R1',[[7,8],[9,8],[10,7]]],
  };
  const SHOPS = {
    general:['map_i_general_store',[[1,8,270],[2,10,0],[3,10,0],[8,10,0],[11,9,90],[11,8,90]]],
    potions:['map_i_kunjis_potions_F1',[[1,8,270],[1,9,270],[2,10,0],[8,10,0],[9,9,90],[9,8,90]]],
  };
  const RIVER = [[[34,17],[35,17],[36,17]],[[37,18],[38,18],[39,18]]];
  const FISH = [[53,25],[55,25],[57,25]];
  let planDay = null; // One day's plans retained; date seed reconstructs them after a reload.
  let plans = [];
  const assignedSeats = new Map(); // Stable per-slot reservations; occupancy can still evict a stale seat.
  const lastTargets = new Map(); // Mobile diagnostics for the current outing.
  function choose(list,id,day,salt) { return list[Math.floor(window.NpcAgenda.dailySeed(id,day,salt)*list.length)]; }
  function buildPlans(day) {
    if (planDay===day) return plans;
    planDay=day; assignedSeats.clear(); lastTargets.clear();
    plans=GROUPS.map(group=>{
      const options=group.quiet?['fish','fish','inn']:['river','inn','general','potions',...group.members.map(id=>'home:'+id)];
      const first=choose(options,group.id,day,'weekend-first');
      return [first,group.quiet?first:choose(options.filter(x=>x!==first),group.id,day,'weekend-second')];
    });
    return plans;
  }
  function currentSlot() {
    const clock=window.CalendarSystem;
    const day=Number(clock?.getRawDay?.()), hour=Number(clock?.getHour?.());
    if (!Number.isFinite(day)||!Number.isFinite(hour)||hour<13||hour>=17||!DAYS.has(clock?.weekdayNameForDay?.(day))) return null;
    return {day,slot:hour<15?0:1};
  }
  function baseTarget(area,c,r,activity,extra={}) { return {area,c,r,activity,pose:'stand',...extra}; }
  function face(c,r,x,z) { return Math.atan2(x-c,z-r)*180/Math.PI; }
  function floor(area,point,activity,center) {
    const [c,r]=point;
    return baseTarget(area,c,r,activity,{pose:'sit',floorSeat:true,rotY:face(c,r,center[0],center[1])});
  }
  function seatTarget(table,seat) {
    const [c,r,furnitureId]=seat;
    return baseTarget(INN,c,r,'drinking at the inn with friends',{pose:'sit',furnitureKey:'stoolFurniture',furnitureId,tableId:table.id,seatIndex:0,stationId:'furniture_chair_'+INN+'_'+furnitureId,rotY:face(c,r,table.c,table.r)});
  }
  function seatAvailable(target,id) {
    const f=window.FurnitureTableSystem;
    if (f?.requiresLiveSeat?.(INN)&&!f.findSeat?.(INN,target)) return false;
    return !f?.isSeatTaken?.(INN,target,id);
  }
  function innTarget(member,day,slot,id) {
    const key=day+':'+slot+':'+id;
    const prior=assignedSeats.get(key);
    if (prior&&seatAvailable(prior,id)) return prior;
    const order=member.g===0?[0,1]:member.g===1?[1,0]:[day%2,1-day%2];
    const candidates=order.flatMap(t=>TABLES[t].seats.map(seat=>seatTarget(TABLES[t],seat)));
    const reserved=new Set();
    for(const [other,target] of assignedSeats) if(other!==key&&other.startsWith(day+':'+slot+':')) reserved.add(target.furnitureId);
    // Find the table that can hold the greatest number of friends before claiming its first chair.
    const ownTable=member.group.members.filter(other=>other!==id).map(other=>assignedSeats.get(day+':'+slot+':'+other)).find(Boolean)?.tableId;
    if(ownTable) candidates.sort((a,b)=>Number(b.tableId===ownTable)-Number(a.tableId===ownTable));
    else {
      const freeCount=tableId=>candidates.filter(seat=>seat.tableId===tableId&&!reserved.has(seat.furnitureId)&&seatAvailable(seat,id)).length;
      const preferred=[...order].sort((a,b)=>freeCount(TABLES[b].id)-freeCount(TABLES[a].id))[0];
      candidates.sort((a,b)=>Number(b.tableId===TABLES[preferred].id)-Number(a.tableId===TABLES[preferred].id));
    }
    const previous=slot===1&&member.group.quiet?assignedSeats.get(day+':0:'+id):null; // Quiet outings keep their afternoon seat where possible.
    if(previous&&!reserved.has(previous.furnitureId)&&seatAvailable(previous,id)){assignedSeats.set(key,previous);return previous;}
    const target=candidates.find(seat=>!reserved.has(seat.furnitureId)&&seatAvailable(seat,id));
    if(target){assignedSeats.set(key,target);return target;}
    assignedSeats.delete(key);
    // A full inn keeps the group nearby without stealing the player's chair.
    const table=TABLES[order[0]], spots=[[[6,8],[6,9],[6,10]],[[12,8],[12,9],[12,10]],[[9,8],[10,8],[11,8]]][member.g]; // Distinct waiting tiles for each clique.
    const [c,r]=spots[member.i];
    return baseTarget(INN,c,r,'waiting for a seat with friends',{rotY:face(c,r,table.c,table.r)});
  }
  // Friends who are near each other walk as a temporary group behind one leader
  // (js/social-groups.js); at the venue everyone takes their own place.
  // Married residents spend weekends with their own household, whichever local character is playing.
  const isMarried = id => { const other = window.FarmAccess?.otherHouseholdNpc?.(id); return window.RomanceSystem?.getSpouse?.()?.npcId === id || !!(other && !other.child); };
  const walkerOf = id => window.NpcActivityPlanner?.walkerFor?.(id);
  const social = window.SocialGroups?.create({
    kind: 'weekend-friends',
    walker: walkerOf,
    available: id => !isMarried(id) && !window.NpcFollowing?.isCompanion?.(id),
    leaderOf: ids => { const day=window.CalendarSystem.getRawDay(); return ids.reduce((best,id) => window.NpcAgenda.dailySeed(id,day,'clique-leader')<window.NpcAgenda.dailySeed(best,day,'clique-leader')?id:best); },
    gameHour: () => window.CalendarSystem.getRawDay()*24+window.CalendarSystem.getHour(),
    hash: text => Math.floor(window.NpcAgenda.dailySeed(text,0,'clique-group')*1000),
  });
  function followTarget(rec,member,day,slot) {
    const found=social?.groupOf(rec.id,member.group.members);
    if(!found||found.leaderId===rec.id) return null;
    const leaderId=found.leaderId,walker=walkerOf(leaderId),position=walker?.root?.position;
    const goal=venueTarget({id:leaderId},MEMBERS.get(leaderId),day,slot);
    if(!position||!goal) return null;
    if(walker.area===goal.area&&Math.hypot(position.x-goal.c-.5,position.z-goal.r-.5)<=2) return null; // Arrived: spread out to own seats.
    const [dc,dr]=[[1,0],[-1,0],[0,1]][member.i];
    const c=Math.floor(position.x)+dc,r=Math.floor(position.z)+dr;
    const open=window.NpcPathfinding?.isNpcTileWalkable?.(walker.area,c,r)!==false;
    return baseTarget(walker.area,open?c:Math.floor(position.x),open?r:Math.floor(position.z),'walking with friends',
      {stationId:OWNER+':follow:'+rec.id,weekendClique:member.group.id,weekendVenue:goal.weekendVenue,weekendDay:day,weekendSlot:slot,groupLeaderId:leaderId});
  }
  function targetFor(rec) {
    const member=MEMBERS.get(rec?.id);
    if(!member||rec.dead||rec.deceased||rec.visitorPresence||isMarried(rec.id)) return null;
    const time=currentSlot();
    if(!time||window.WaterSystem?.isTownFloodEmergency?.()||(window.TothalBlizzard?.currentState?.()?.storm||0)>.01) return null;
    const {day,slot}=time;
    const result=followTarget(rec,member,day,slot)||venueTarget(rec,member,day,slot);
    if(result) lastTargets.set(rec.id,result);
    return result;
  }
  function venueTarget(rec,member,day,slot) {
    const {group,g,i}=member;
    let venue=buildPlans(day)[g][slot]; // A married host's old room is replaced with an inn outing for the remaining friends.
    let target;
    if(venue.startsWith('home:')&&isMarried(venue.slice(5))) venue='inn';
    if(venue==='inn') target=innTarget(member,day,slot,rec.id);
    else if(venue==='river') target=floor('town',RIVER[g][i],'sitting by the river with friends',[RIVER[g][1][0],RIVER[g][1][1]+1]);
    else if(venue==='fish') {
      const [c,r]=FISH[i];
      target=baseTarget('town',c,r,'fishing with friends',{rotY:180,toolKey:'fishing_spear',toolIntervalSec:5,toolAnimStyle:'thrust'});
    } else if(SHOPS[venue]) {
      const [area,spots]=SHOPS[venue];
      const offset=(day+slot)%3,[c,r,rotY]=spots[g*3+(i+offset)%3];
      const radians=rotY*Math.PI/180; // The neck and body both face the future storefront shelf.
      target=baseTarget(area,c,r,'browsing the storefront with friends',{rotY,lookAt:{col:c+Math.round(Math.sin(radians)),row:r+Math.round(Math.cos(radians)),height:0.65}});
    } else if(venue.startsWith('home:')) {
      const host=venue.slice(5),room=ROOMS[host];
      if(room) target=floor(room[0],room[1][i],'visiting friends in their room',room[1][1]);
    }
    if(!target) return null;
    return {...target,stationId:target.stationId||OWNER+':'+group.id+':'+venue+':'+i,weekendClique:group.id,weekendVenue:venue,weekendDay:day,weekendSlot:slot};
  }

  function syncPresentation(walker,currentArea) {
    const target=walker?.currentScheduleTarget;
    if(!walker?.rec?.id) return;
    const drinks=window.NpcDrinkInteraction;
    const now=performance.now(); // Expired animations must not cancel another feature's later cup interaction.
    if(walker._weekendSipActive&&now>=walker._weekendSipUntil) walker._weekendSipActive=false;
    const active=walker.area===currentArea&&target?.overrideOwner===OWNER&&target.weekendVenue==='inn'
      &&target.pose==='sit'&&walker._seatedStationKey===target.stationId&&walker.state==='idle'
      &&walker.pause!==Infinity&&!window.HobunjiDrunkGameplayBridge?.isNpcBlackedOut?.(walker.rec.id);
    if(!active) {
      if(walker._weekendSipActive) { drinks?.stopAutonomous?.(walker,'festival_cup'); walker._weekendSipActive=false; }
      return;
    }
    const minute=Math.floor(window.CalendarSystem.getHour()*60), bucket=Math.floor(minute/40);
    const key=target.weekendDay+':'+bucket; // One occasional visible swig per game-time bucket, never per frame.
    if(walker._weekendSipKey===key) return;
    if(now<(walker._weekendSipRetryAt||0)) return;
    walker._weekendSipRetryAt=now+1000;
    if((window.HobunjiDrunkGameplayBridge?.npcDrunkFraction?.(walker.rec.id)||0)>.5) return;
    const ms=drinks?.playAutonomous?.(walker,'festival_cup',
      ()=>window.HobunjiDrunkGameplayBridge?.addNpcDrunkenness?.(walker.rec.id,8,'festival_cup'),
      {reason:'drinking with friends',allowWalking:true,preserveFacing:true});
    if(ms>0){walker._weekendSipKey=key;walker._weekendSipActive=true;walker._weekendSipUntil=now+ms;}
  }

  window.NpcScheduling?.registerTargetOverride?.(OWNER,targetFor,-100); // Higher-priority dates, festivals, following and authored scenes win.
  window.WeekendNpcCliques={targetFor,buildPlans,syncPresentation,groups:GROUPS,diagnostics:()=>({walking:social?.snapshot()||[],day:planDay,plans:plans.map(x=>[...x]),targets:Object.fromEntries(lastTargets)})};
  (window.__farmDebugTools||={}).weekendCliques=window.WeekendNpcCliques.diagnostics;
})();
