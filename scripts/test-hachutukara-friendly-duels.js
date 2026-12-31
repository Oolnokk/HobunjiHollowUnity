#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const map=JSON.parse(fs.readFileSync('docs/config/maps/hobunji_hollow_town.map.json','utf8')).layouts.find(x=>x.id==='festival_hachutukara');
const ids=['oddclaw_unumanuk','takua_ao_hakaru','namui_u_hakaru','furunji_funji','sloomi','nashka_khibu','spearhead_unumanuk'];
const walkers=ids.map(id=>({rec:{id,name:id},area:'town',root:{parent:{},position:{x:34.5,z:45.5}}}));
const player={x:34.5*32,y:45.5*32,health:100,maxHealth:100};
let now=0,area='town',active=true,restores=0,loan=false,blocked=false,paused=false,canStartPlayer=true,hour=15,date=1,seedCreations=0;
const toasts=[];
let saveFails=false, delayedSpawn=null; // Exercise storage rejection and travel between asynchronous combat loads.
let weekday='Anan'; // Drive the same calendar weekday adapter as the recurring club.
let signupSaves=0; // Observe the real persistence callback only on reservation transitions.
let onHour; // Drive the same midnight boundary callback the live calendar calls.
const spawned=new Set();
const win={
  __hobunjiPlayerProfile:{worldId:'duel-test'},
  CalendarSystem:{registerClockHandlers(h){onHour=h.onHour;return ()=>{onHour=null;};}},
  NpcCombatProfiles:{async spawn(id,p){if(delayedSpawn)await delayedSpawn;const actor={npcId:id,x:p.c*32,y:p.r*32,health:10000,maxHealth:10000,maxStamina:100,maxFooting:100};spawned.add(actor);return actor;},activate(a,on){a.combatTutorialHostile=on;return true;},release(a){spawned.delete(a);return true;}}};
const context={window:win,Math,performance:{now:()=>now}};
win.VegetationCropRendering={mbRng(seed){seedCreations++;return ()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);}};
vm.runInNewContext(fs.readFileSync('docs/js/npc-interaction-policy.js','utf8'),context); // Real sleep predicate.
vm.runInNewContext(fs.readFileSync('docs/js/festival-duels.js','utf8'),context);
const api=win.FestivalDuels;
const cfg={tile:32,now:()=>now,hour:()=>hour%24,representedHour:()=>hour,weekday:()=>weekday,isFestivalDay:()=>active,getArea:()=>area,open:()=>active,blocked:()=>blocked,paused:()=>paused,canStartPlayer:()=>canStartPlayer,getLayout:()=>map,getWalkers:()=>walkers,getPlayer:()=>player,getPlayerTile:()=>({c:player.x/32,r:player.y/32}),day:()=>date,save:()=>{signupSaves++;return !saveFails;},toast:x=>toasts.push(x),canStandAt:()=>true,capturePlayer:()=>({equipmentSlots:{},health:player.health}),preparePlayer(){loan=true;},restorePlayer(original){loan=false;player.health=original.health;restores++;}};
function follow(){for(const w of walkers){const t=api.targetFor(w.rec);if(t){w.area=t.area;w.root.position.x=t.c+.5;w.root.position.z=t.r+.5;}}}
async function flush(){for(let i=0;i<6;i++)await Promise.resolve();}
// Keep at least one suite on the production clock and adapter: the raw weekday
// does not advance at midnight, even though the displayed clock wraps to 00:00.
const clubArea='map_i_watchhouse_arena';
function testRealClubClock(){
  let currentArea=clubArea,stamp=0;
  const clockState={day:1,time01:0};
  const browser={
    __farmLog(){},
    VegetationCropRendering:{mbRng(seed){return ()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);}},
  };
  const sandbox=vm.createContext({
    window:browser,performance:{now:()=>stamp},
    THREE:{Color:class {setHSL(){return this;}}},
    document:{getElementById(){return null;},documentElement:{dataset:{timePassageInterceptors:'1'}}},
  });
  for(const module of ['calendar-system','festival-calendar','festival-duels','festival-system']){
    const path='docs/js/'+module+'.js';
    vm.runInContext(fs.readFileSync(path,'utf8'),sandbox,{filename:path});
  }
  const {CalendarSystem:clock,FestivalSystem:festival,FestivalDuels:duels}=browser;
  clock.init({calendar:clockState,MORNING_HOUR:6});
  festival.init({
    duel:{tile:32,now:()=>stamp},getArea:()=>currentArea,getPlayerTile:()=>({c:6.5,r:16.5}),
    getWalkers:()=>walkers,save:()=>true,
  });
  duels.setClubBoard({x:6.5,z:16.5});
  const advance=minutes=>{
    stamp+=5000;
    assert(clock.advanceClock({minutes,source:'watch-house-regression'}).applied);
    duels.update();
  };
  const attendee=()=>duels.clubAttendance(walkers[0].rec);
  for(const [day,weekday] of [[2,'Hronu'],[5,'Naru']]){
    duels.clear();currentArea=clubArea;
    clock.restoreClock({day,time01:15/24}); // 21:00 on the raw meeting day.
    assert.equal(clock.currentWeekdayName(),weekday);
    const originalRows=JSON.stringify(duels.boardData().rows.map(row=>row.fighters));
    assert(duels.signUp(4).ok);
    const original=duels.serializeClub().signup;
    assert.equal(original.dueMinute,1485);
    assert(attendee());
    currentArea='farm';advance(179);
    assert.equal(Math.floor(clock.getHour()*60+1e-7),1439);
    advance(1);
    assert.equal(clock.getHour(),0);assert.equal(clock.getRawDay(),day);
    assert.equal(clock.currentWeekdayName(),weekday);
    currentArea=clubArea;
    assert(!duels.boardData().closed,weekday+' club remains open at midnight');
    assert.equal(JSON.stringify(duels.boardData().rows.map(row=>row.fighters)),originalRows);
    assert(attendee(),weekday+' attendance continues at midnight');
    const save=JSON.parse(JSON.stringify({clock:{...clockState},festival:festival.serialize()}));
    assert.deepEqual(save.festival.fightClub.signup,JSON.parse(JSON.stringify(original)));
    // Simulate loading the whole festival save, with the clock restored first.
    clock.restoreClock(save.clock);festival.restore(save.festival);
    assert.deepEqual(JSON.parse(JSON.stringify(duels.serializeClub().signup)),{...save.festival.fightClub.signup,readyReason:null});
    currentArea='farm';advance(44);assert(!duels.serializeClub().signup.ready);
    advance(1);assert(duels.serializeClub().signup.ready);
    assert.equal(duels.serializeClub().signup.opponent,original.opponent);
    advance(74);assert(attendee(),'attendance continues through 01:59');
    advance(1);currentArea=clubArea;
    const closed=duels.boardData();
    assert(closed.closed&&!closed.canSign&&closed.signup.expired&&!attendee(),'02:00 closes attendance and leaves an expired signup');
    currentArea='farm';advance(240);
    assert.equal(clock.getRawDay(),day+1);assert.equal(duels.serializeClub().signup,null,'06:00 clears the previous meeting');
    advance(18*60);currentArea=clubArea;
    assert(duels.boardData().closed&&!attendee(),'following off-night stays closed at midnight');
  }
}
(async()=>{
api.init(cfg);assert(!api.canInvite(walkers[6]),'Spearhead is an exhibition-only fighter');
assert(!api.canInvite(walkers[3]),'Furunji is an exhibition-only fighter');
assert.equal(api.diagnostics().roster.length,5);
onHour({hour:1});assert.equal(seedCreations,0,'only midnight prepares the program');
onHour({hour:0});onHour({hour:0});assert.equal(seedCreations,1,'prepare once per civil date at midnight');
const program = JSON.stringify(api.diagnostics().schedule);
assert.equal(api.diagnostics().schedule.length,9);
assert.equal(new Set(api.diagnostics().schedule.filter(s=>!s.exhibition).map(s=>[...s.fighters].sort().join('|'))).size,7);
assert.deepEqual(Array.from(api.diagnostics().schedule.filter(s=>s.exhibition),s=>s.minute),[17*60+30,20*60+30]);
for (const s of api.diagnostics().schedule.filter(s=>s.exhibition)) assert.deepEqual(Array.from(s.fighters).sort(),['furunji_funji','spearhead_unumanuk']);
api.clear();api.prepareSchedule();assert.equal(JSON.stringify(api.diagnostics().schedule),program,'reload retains same seeded program');
date++;api.prepareSchedule();assert.notEqual(JSON.stringify(api.diagnostics().schedule),program,'new date reshuffles');date--;
api.prepareSchedule();
api.update();assert.equal(api.diagnostics().phase,'idle','arena waits until the scheduled civil time');
hour=15.25;blocked=true;api.update();assert.equal(api.diagnostics().phase,'idle','arena waits while combat blocks the slot');
blocked=false;
const scheduledIds=JSON.parse(program)[0].fighters;
const traveling=walkers.find(w=>w.rec.id===scheduledIds[0]);
traveling.area='map_i_watchhouse';
api.update();assert.equal(api.diagnostics().phase,'approach');
assert.equal(api.targetFor(traveling.rec).area,'town','scheduled fighters can be called from interiors');
api.update();assert.equal(api.diagnostics().phase,'approach','travel between areas keeps the reservation alive');
follow();api.update();await flush();
assert.equal(api.diagnostics().phase,'fighting');assert.equal(spawned.size,2);
let [a,b]=spawned;assert.equal(a._festivalDuelOpponent,b);assert.equal(b._festivalDuelOpponent,a);
assert(!api.canHit(a,player));assert(!api.canHit(player,a));assert(api.canHit(a,b));
assert(api.diagnostics().schedule[0].started);
assert(!api.challenge(walkers[2]).ok && toasts.at(-1).includes('busy'),'an active fight rejects an invitation with feedback');
for(let i=0;i<3;i++)assert(api.recordHit(a,b,5,{}));assert(!api.recordHit(b,a,5,{}));api.update();assert.equal(spawned.size,0);assert.equal(api.diagnostics().lastResult.winner,a.npcId);
assert(api.challenge(walkers[0]).ok);follow();api.update();await flush();
assert.equal(api.diagnostics().phase,'fighting');assert(loan);assert(api.originalEquipment());[a]=spawned;
assert(api.canHit(a,player));assert(api.canHit(player,a));assert(!api.canHit(a,{health:100}));
assert(!api.canHit({health:100},player),'outsider cannot hit player in duel');
assert(!api.canHit(player,{health:100}),'player cannot attack outsiders');
assert(api.canHit(null,player,{environmentalImpact:true}),'rail collision is permitted');
assert(api.canHit(null,a,{environmentalImpact:true}),'NPC rail collision is permitted');
assert(!api.canHit(null,player),'anonymous outside attack rejected');
paused=true;api.update();now+=120000;api.update();assert.equal(api.diagnostics().phase,'fighting');paused=false;api.update();assert.equal(api.diagnostics().phase,'fighting');
assert(api.recordHit(player,a,5,{}));assert(api.defeat(player));api.update();assert.equal(restores,1);assert(!loan);assert.equal(spawned.size,0);
assert(api.challenge(walkers[1]).ok);follow();api.update();await flush();area='farm';api.update();assert.equal(restores,2);assert.equal(spawned.size,0);
area='town';canStartPlayer=false;assert(!api.challenge(walkers[0]).ok,'incapacitated player cannot start a match');canStartPlayer=true;active=false;assert(!api.canInvite(walkers[0]));api.update();
// An invitation takes precedence over an approaching scheduled pair and does not consume its slot.
active=true;area='town';now=0;hour=15.25;
api.init(cfg);api.update();assert.equal(api.diagnostics().phase,'approach');
assert(api.challenge(walkers[0]).ok);
assert(api.diagnostics().playerBout);
assert(!api.diagnostics().schedule[0].started);
follow();api.update();await flush();
assert.equal(api.diagnostics().phase,'fighting');
hour=16;now+=5000;api.update();
assert(api.diagnostics().playerBout,'the next scheduled slot cannot interrupt an invitation in combat');
assert(!api.diagnostics().schedule[1].started);
api.cancel();now+=5000;api.update();
assert.equal(api.diagnostics().phase,'approach');
assert.deepEqual(Array.from(api.diagnostics().fighters),Array.from(api.diagnostics().schedule[1].fighters));
follow();api.update();await flush();
assert.equal(api.diagnostics().phase,'fighting');
api.cancel();now+=5000;api.update();assert.equal(api.diagnostics().phase,'idle','a slot starts only once');
hour=16.75;api.update();assert.equal(api.diagnostics().phase,'approach');
hour=17.5;now+=61000;api.update();assert.equal(api.diagnostics().phase,'approach','an NPC called from an interior has time to reach the ring');
assert(!api.diagnostics().schedule[2].started,'approaches do not consume their slot');
hour=18.25;api.update();assert.equal(api.diagnostics().lastResult.reason,'approach-timeout');
hour=20.5;now+=5000;walkers[6].rec.dead=true;
api.update();assert.equal(api.diagnostics().phase,'idle','unavailable veteran does not trigger a substitute');
hour=21.25;now+=5000;api.update();
assert.equal(api.diagnostics().phase,'approach','unavailable veteran does not stall the next scheduled matchup');
assert(!api.diagnostics().exhibition);
// Physical board, deterministic opponent, observed completion, and a real scheduled player bout.
const placement=map.decor.find(p=>p.key==='festivalDuelArena');
function atBoard(){player.x=(placement.col+3-2.9)*32;player.y=(placement.row+2.5+2.4)*32;}
function atWest(){const t=api.diagnostics().starts.west;player.x=(t.c+.5)*32;player.y=(t.r+.5)*32;}
function resetDay(){api.clear();date++;now=0;hour=15.25;area='town';active=true;walkers[6].rec.dead=false;atBoard();}
resetDay();
assert(api.nearBoard());assert(api.boardData().canSign);
assert.equal(api.signUp(-1).ok,false,'invalid predecessor is rejected');
assert(api.signUp(0).ok);
const reserved=api.serializeSignup();
assert.equal(reserved.after,0);assert.equal(reserved.dueMinute,16*60);
assert(!api.diagnostics().schedule[0].fighters.includes(reserved.opponent));
assert(api.diagnostics().roster.includes(reserved.opponent));
assert(!api.signUp(0).ok,'duplicate signup rejected');
api.update();follow();api.update();await flush();
assert.equal(api.diagnostics().phase,'fighting');[a,b]=spawned;
for(let i=0;i<3;i++)api.recordHit(a,b,5,{});
api.update();assert(api.serializeSignup().ready,'observed bout finish advances before 16:00');
now+=5000;api.update();assert(api.diagnostics().playerBout);assert.equal(api.diagnostics().fighters[0],reserved.opponent);
follow();atWest();api.update();await flush();assert.equal(api.diagnostics().phase,'fighting');
[a]=spawned;for(let i=0;i<3;i++)api.recordHit(player,a,5,{});
api.update();assert(api.serializeSignup().done);assert(!api.boardData().canSign);assert(!loan);assert.equal(spawned.size,0);
// Select a later bout, withdraw and reselect, reload, then let the civil clock advance while away.
resetDay();assert(api.signUp(2).ok);assert(api.cancelSignup().ok);assert(api.signUp(2).ok);
const savedSignup=JSON.parse(JSON.stringify(api.serializeSignup()));
api.clear();api.restoreSignup(savedSignup);area='farm';hour=17.49;api.update();
assert.equal(api.serializeSignup().opponent,savedSignup.opponent);
assert(!api.serializeSignup().ready,'no early advancement offscreen');
hour=17.5;api.update();assert(api.serializeSignup().ready,'three 45-minute slot boundaries advance the chosen predecessor');
assert.equal(api.diagnostics().phase,'idle');assert.equal(spawned.size,0);
area='town';atBoard();now+=5000;api.update();assert(api.diagnostics().playerBout);
area='farm';api.update();assert(api.serializeSignup().ready&&!api.serializeSignup().done,'leaving before combat preserves your place');
date++;hour=0;api.update();assert.equal(api.serializeSignup(),null,'civil day rollover expires stale reservations');
// Leaving during a preceding fight must not turn a cancelled bout into an observed completion.
resetDay();assert(api.signUp(0).ok);api.update();follow();api.update();await flush();
area='farm';api.update();assert(!api.serializeSignup().ready);
hour=15.99;now+=5000;api.update();assert(!api.serializeSignup().ready);
hour=16;api.update();assert(api.serializeSignup().ready);
assert(signupSaves>=7,'persistent transitions use the existing world save callback');
// Restore actual completed/started slots separately, never relaunch a consumed slot after loading.
resetDay();assert(api.signUp(0).ok);api.update();follow();api.update();await flush();
[a,b]=spawned;for(let i=0;i<3;i++)api.recordHit(a,b,5,{});api.update();
const programmeSave=JSON.parse(JSON.stringify(api.serializeProgram()));
const signupSave=JSON.parse(JSON.stringify(api.serializeSignup()));
assert.deepEqual(Array.from(programmeSave.completed),[0]);assert.equal(signupSave.readyReason,'observed');
api.clear();api.restoreProgram(programmeSave);api.restoreSignup(signupSave);
assert.equal(api.boardData().rows[0].status,'Played');assert.equal(api.boardData().rows[0].signable,false);
api.update();assert(api.diagnostics().playerBout);follow();atWest();api.update();await flush();
assert(api.serializeSignup().done,'a save during combat may not replay the player bout');
const saveCount=signupSaves;api.clear();assert.equal(signupSaves,saveCount,'world reset must not save the outgoing reservation');
// Offscreen in town is also absence; cancel active actors but do not claim the predecessor finished.
resetDay();assert(api.signUp(0).ok);api.update();follow();api.update();await flush();
player.x=2*32;player.y=2*32;api.update();
assert.equal(spawned.size,0);assert.equal(api.boardData().rows[0].status,'Interrupted');
assert(!api.serializeSignup().ready);hour=16;now+=5000;api.update();
assert(api.serializeSignup().ready);assert.equal(api.serializeSignup().readyReason,'elapsed');
assert.equal(api.diagnostics().phase,'idle');assert.equal(spawned.size,0);
atBoard();now+=5000;api.update();assert(api.diagnostics().playerBout);
// A permanently invalid assigned NPC is replaced by another eligible younger fighter.
resetDay();assert(api.signUp(0).ok);const originalOpponent=api.serializeSignup().opponent;
const lost=walkers.find(w=>w.rec.id===originalOpponent);lost.rec.dead=true;
area='farm';hour=16;api.update();area='town';atBoard();now+=5000;api.update();
assert(api.diagnostics().playerBout);assert.notEqual(api.serializeSignup().opponent,originalOpponent);
assert(api.diagnostics().roster.includes(api.serializeSignup().opponent));lost.rec.dead=false;
// Last slot is only playable if it actually finishes before closing. No post-festival reservation.
resetDay();hour=21.25;assert(api.signUp(8).ok);area='farm';hour=22;api.update();area='town';atBoard();
assert(api.boardData().closed);assert(api.boardData().signup.expired);assert(!api.serializeSignup().ready);
assert(!api.signUp(8).ok);assert(!api.cancelSignup().ok);
// Interaction anchor follows the actual authored paper and disappears when removed.
resetDay();blocked=true;assert(api.nearBoard());assert(!api.canOpenBoard());blocked=false;assert(api.canOpenBoard());
let recipe={parts:[{id:'duel-schedule-paper',transform:{x:2.9,z:-2.4}}]};
win.AuthoredFurniture={peek:()=>recipe};assert(!api.nearBoard(),'old corner no longer opens the moved paper');
player.x=(placement.col+3+2.9)*32;player.y=(placement.row+2.5-2.4)*32;assert(api.nearBoard());
recipe={parts:[]};assert(!api.nearBoard(),'removed paper cannot leave a ghost prompt');
recipe=null;assert(!api.nearBoard(),'unloaded or unavailable authored recipe cannot offer a ghost prompt');delete win.AuthoredFurniture;
// Storage rejection cannot falsely report that a reservation was created or withdrawn.
resetDay();saveFails=true;assert(!api.signUp(0).ok);assert.equal(api.serializeSignup(),null);
saveFails=false;assert(api.signUp(0).ok);const beforeFailedCancel=api.serializeSignup();
saveFails=true;assert(!api.cancelSignup().ok);assert.deepEqual(api.serializeSignup(),beforeFailedCancel);
saveFails=false;assert(api.cancelSignup().ok);
// Real festival calendar reports false on the next day, not another Hachutukara.
assert(api.signUp(0).ok);active=false;date++;hour=0;api.update();
assert.equal(api.serializeSignup(),null);assert.equal(api.serializeProgram(),null);
// A rig may resolve between scheduler ticks after the player has left the observation radius.
resetDay();assert(api.signUp(0).ok);api.update();follow();
let finishLoad;delayedSpawn=new Promise(resolve=>{finishLoad=resolve;});
api.update();assert.equal(api.diagnostics().phase,'loading');
player.x=2*32;player.y=2*32;finishLoad();await flush();delayedSpawn=null;
assert.equal(api.diagnostics().phase,'idle');assert.equal(spawned.size,0);assert(!api.serializeSignup().ready);
assert(!api.serializeProgram().started.includes(0),'abandoned loading must not consume a bout');
// Likewise, an open modal may not be interrupted by an NPC rig finishing its load.
resetDay();api.update();follow();delayedSpawn=new Promise(resolve=>{finishLoad=resolve;});
api.update();paused=true;blocked=true;finishLoad();await flush();delayedSpawn=null;paused=false;blocked=false;
assert.equal(spawned.size,0);assert.equal(api.diagnostics().phase,'idle');
// The same lifecycle runs in an independent overnight venue and preserves both reservations.
function atClubBoard(){player.x=6.5*32;player.y=16.5*32;}
function resetClub(dayName='Naru'){api.clear();date++;weekday=dayName;hour=21;now=0;area=clubArea;active=false;atClubBoard();api.setClubBoard({x:6.5,z:16.5});}
resetClub();assert(api.canOpenBoard());assert.equal(api.boardData().venueId,'watchhouse');assert.equal(api.boardData().rows[0].time,'21:00');assert.equal(api.boardData().rows.at(-1).time,'01:30');
assert.equal(api.boardData().rows.length,7);
assert.equal(api.clubAttendance(walkers[0].rec).area,clubArea);
assert(api.signUp(4).ok);const clubReservation=api.serializeClub().signup;
assert.equal(clubReservation.dueMinute,1485);assert.equal(api.serializeSignup(),null,'club must not populate festival reservation');
// Both sessions can be signed up separately on a festival evening that also hosts the club.
active=true;area='town';hour=15.25;atBoard();assert(api.signUp(0).ok);const festivalReservation=api.serializeSignup();
active=false;area='farm';hour=23.99;api.update();
assert(!api.serializeClub().signup.ready);
hour=24.74;now+=5000;api.update();assert(!api.serializeClub().signup.ready);
assert.equal(api.serializeClub().signup.day,clubReservation.day,'midnight retains the meeting start date');
hour=24.75;now+=5000;area=clubArea;atClubBoard();api.update();assert(api.serializeClub().signup.ready);assert(api.diagnostics().playerBout);
assert.equal(api.targetFor(walkers.find(w=>w.rec.id===clubReservation.opponent).rec).area,clubArea);
follow();atWest();api.update();await flush();assert.equal(api.diagnostics().phase,'fighting');assert(loan);
[a]=spawned;for(let i=0;i<3;i++)api.recordHit(player,a,5,{});api.update();assert(api.serializeClub().signup.done);assert(!loan);assert.equal(spawned.size,0);
assert(!api.boardData().canSign);assert.equal(api.serializeSignup().opponent,festivalReservation.opponent,'the independent festival reservation is not overwritten');
// Across midnight save and restore: same seeded pairings, opponent and slot time.
resetClub('Hronu');assert(api.signUp(5).ok);const clubSave=JSON.parse(JSON.stringify(api.serializeClub()));const clubRows=api.boardData().rows.map(r=>r.fighters.join(','));
api.clear();api.restoreClub(clubSave);hour=25.1;now=5000;area='farm';api.update();
assert.equal(api.serializeClub().signup.opponent,clubSave.signup.opponent);assert(!api.serializeClub().signup.ready);
hour=25.5;api.update();assert(api.serializeClub().signup.ready);assert.equal(spawned.size,0);
area=clubArea;atClubBoard();assert.deepEqual(Array.from(api.boardData().rows,r=>r.fighters.join(',')),Array.from(clubRows));
hour=26;now+=5000;api.update();assert(api.boardData().signup.expired);assert(api.boardData().closed);assert(!api.clubAttendance(walkers[0].rec));assert.equal(spawned.size,0);
// Closing an active bout releases borrowed equipment and its named fighter.
resetClub();assert(api.signUp(5).ok);hour=25.5;
api.update();follow();atWest();api.update();await flush();
assert.equal(api.diagnostics().phase,'fighting');assert(loan);
hour=26;api.update();
assert.equal(api.diagnostics().phase,'idle');assert(!loan);assert.equal(spawned.size,0);
// Spearhead's tutorial has priority over club matches and ordinary attendance.
resetClub();win.CombatTutorial={active:()=>true};assert(api.boardData().suspended);assert(!api.signUp(0).ok);assert(!api.clubAttendance(walkers[0].rec));api.update();assert.equal(api.diagnostics().phase,'idle');
delete win.CombatTutorial;assert(api.signUp(0).ok);api.update();follow();api.update();await flush();assert.equal(api.diagnostics().phase,'fighting');
win.CombatTutorial={active:()=>true};api.update();assert.equal(spawned.size,0);assert(!api.serializeClub().signup.ready);delete win.CombatTutorial;
// Regular off-days and daytime openings: board is informational and no offscreen combat starts.
resetClub('Muunu');assert(api.boardData().closed);assert(!api.signUp(0).ok);assert(!api.clubAttendance(walkers[0].rec));api.update();assert.equal(spawned.size,0);
resetClub('Naru');hour=20.5;assert(api.boardData().canSign);assert(!api.clubAttendance(walkers[0].rec));api.update();assert.equal(spawned.size,0);
// Tutorial handoff cancels an in-progress club encounter before capturing player state.
resetClub();api.update();follow();api.update();await flush();assert.equal(api.diagnostics().phase,'fighting');
assert(api.prepareTutorial());assert.equal(spawned.size,0);assert.equal(api.diagnostics().phase,'idle');
resetClub();api.update();follow();delayedSpawn=new Promise(resolve=>{finishLoad=resolve;});
api.update();assert.equal(api.prepareTutorial(),false,'tutorial cannot race a pending named rig');
finishLoad();await flush();delayedSpawn=null;assert(api.prepareTutorial());assert.equal(spawned.size,0);
// Travel between venues while a cancelled civilian rig is still resolving: no new match may acquire it.
resetClub();active=true;area='town';hour=21.25;atBoard();api.update();follow();
delayedSpawn=new Promise(resolve=>{finishLoad=resolve;});
api.update();assert.equal(api.diagnostics().phase,'loading');
area=clubArea;atClubBoard();api.update();
assert.equal(api.diagnostics().phase,'idle','club waits for cancelled festival rig to release');
finishLoad();await flush();delayedSpawn=null;assert.equal(spawned.size,0);
api.update();assert.equal(api.diagnostics().phase,'approach','club resumes after old rig is released');
follow();api.update();await flush();assert.equal(api.diagnostics().phase,'fighting');api.clear();assert.equal(spawned.size,0);
// A tutorial in transit still owns the player snapshot, even before active() becomes true.
resetDay();win.CombatTutorial={active:()=>false,originalEquipment:()=>({})};
api.update();assert.equal(api.diagnostics().phase,'idle','festival also respects an in-transit tutorial');
delete win.CombatTutorial;api.update();assert.equal(api.diagnostics().phase,'approach');api.clear();
// #2990: sleep is revalidated at duel execution, not just when the wheel was built.
resetDay();
const sleepy=walkers[0];
sleepy.area='town';sleepy.root.parent={};
sleepy.root.position.x=player.x/32;sleepy.root.position.z=player.y/32;
assert(api.canInvite(sleepy),'awake fighter can be invited');
sleepy._bedLieActive=true; // Fell asleep after the wheel option was built.
assert(!api.canInvite(sleepy),'sleeping fighter cannot be invited');
assert(!api.challenge(sleepy).ok,'stale duel invitation refuses a sleeper at execution');
assert.equal(api.diagnostics().phase,'idle');
assert.equal(api.targetFor(sleepy.rec),null,'sleeper holds no duel reservation');
assert.equal(spawned.size,0);
sleepy._bedLieActive=false;
assert(api.challenge(sleepy).ok,'waking fighter accepts again');
follow();atWest();
sleepy._bedLieActive=true; // Falls asleep on the way to the ring.
api.update();await flush();
assert.notEqual(api.diagnostics().phase,'fighting','a fighter who fell asleep approaching never enters combat');
assert.equal(spawned.size,0,'no combat rig spawned for a sleeper');
assert(!loan,'player equipment not borrowed for a sleeper');
sleepy._bedLieActive=false;api.clear();
testRealClubClock();
console.log('Shared duel scheduler: Hachutukara, Watch House overnight calendar, independent saves, attendance, tutorial exclusion and lifecycle passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
