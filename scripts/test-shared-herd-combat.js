#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const root=process.env.HOBUNJI_TEST_ROOT||process.cwd(); // CI and local worktrees use the same actual runtime.
const w={};vm.runInNewContext(fs.readFileSync(path.join(root,'docs/js/shared-herd-combat.js'),'utf8'),{window:w});
const api=w.SharedHerdCombat,area='cliffs',tile=10;
const patch=(id,x)=>({id,centroid:{x,y:2},tiles:[{x,y:2},{x:x+1,y:2},{x:x+2,y:2}]});
const layout={foliagePatches:[patch('a',2),patch('b',20),patch('c',40)]};
const actor=(herd,i,species='moot')=>({id:herd+i,herdKey:herd,creatureKey:species,areaId:area,health:100,x:25+i*.1,y:25,homeX:25,homeY:25,grazingPatchId:'a',state:'idle'});
const a=Array.from({length:8},(_,i)=>actor('A',i)),b=Array.from({length:8},(_,i)=>actor('B',i,'voorg-ass')),actors=[...a,...b];
const step=(dt=.25,players=[],all=actors,key='world')=>api.tick(dt,all,players,[],area,tile,layout,key);
step();assert(api.fighting(a[0])&&api.fighting(b[0]),'shared grazing starts mutual fight');
api.apply(a[0],[]);assert(a[0].state==='patrol-chase'&&a[0].targetCreature.herdKey==='B','target opposing herd');
a[0].health=1;a[0].state='fleeing-low-health';api.apply(a[0],[]);assert.equal(a[0].state,'patrol-chase','no individual flight while herd stands');
for(let i=2;i<a.length;i++)a[i].health=0;
step();assert.equal(api.snapshot().find(g=>g.key.endsWith('|A')).mode,'retreat','whole herd retreats at two of eight');
assert(a[0].state==='return'&&a[1].state==='return','retreat applies to all survivors');
assert.equal(a[0].grazingPatchId,'c','retreat chooses a different footprint');
assert(!api.fighting(b[0]),'opposing herd does not pursue retreated group');
step(21);assert(api.controlled(a[0]),'retreat is not released before arriving');
for(const c of a.slice(0,2)){c.x=c.homeX;c.y=c.homeY;}step();assert(!api.controlled(a[0]),'retreat releases after time and arrival');
{ // A survivor that can never reach home must not pin the herd in retreat forever.
  const f=Array.from({length:8},(_,i)=>actor('F',i)),g=Array.from({length:8},(_,i)=>actor('G',i,'voorg-ass')),all=[...f,...g];
  const s2=(dt=.25)=>api.tick(dt,all,[],[],area,tile,layout,'stuck-world');
  s2();for(let i=2;i<f.length;i++)f[i].health=0;s2();assert(api.controlled(f[0]),'stuck fixture enters retreat');
  f[0].x=f[0].homeX;f[0].y=f[0].homeY;f[1].x=f[1].homeX+tile*30;f[1].y=f[1].homeY; // f[1] is wedged far from home.
  s2(39);assert(api.controlled(f[0]),'arrival rule still applies before the hard cap');
  s2(21);assert(!api.controlled(f[0])&&!api.controlled(f[1]),'hard cap releases a herd with an unreachable member');
}
const mother=actor('C',0,'puktuk');mother.isHerdMother=true;mother.x=205;mother.grazingPatchId='b';
const child=actor('C',1,'puktuk');child.x=206;child.grazingPatchId='b';
const player={isPlayer:true,health:100,x:205,y:25,areaId:area};
step(.25,[player],[mother,child],'new-world');assert(api.fighting(mother)&&api.fighting(child),'mother proximity rallies normally fleeing herd');
api.apply(child,[player]);assert(child.state==='chase'&&child.targetPlayer===player,'defender chases player');
const d=[actor('D',0,'uumkaoii-wild'),actor('D',1,'uumkaoii-wild')];d[0].isHerdMother=true;step(.25,[],d,'third-world');assert(!api.fighting(d[0]),'ordinary idle herd');
assert(api.onHit(d[0],player),'mother hit triggers group defense');
assert(api.fighting(d[1]),'siblings share decision');
const isolated=Array.from({length:3},(_,i)=>actor('E',i,'moot'));step(.25,[],isolated,'fourth-world');
for(const c of isolated)c.state='at-station-grazing';step(91,[],isolated,'fourth-world');assert(isolated.every(c=>c.grazingPatchId==='b'&&c.state==='return'),'next footprint uses ordinary travel');
const veteran={...isolated[0],veteran:{rank:1}};assert(!api.eligible(veteran),'veterans excluded');
const replaced=[actor('E',0,'moot'),actor('E',1,'moot')];step(.25,[],replaced,'fourth-world');assert.equal(api.snapshot()[0].initial,2,'slot replacement does not inherit previous herd size');
const spawn=fs.readFileSync(path.join(root,'docs/js/wildlife-spawn.js'),'utf8');
const game=fs.readFileSync(path.join(root,'docs/game.js'),'utf8');
assert.match(spawn,/SharedHerdCombat\?\.opposing\(attacker,target\)/,'lethal skirmish integration is present');
assert.match(game,/SharedHerdCombat\?\.tick\(dt,currentHostilesFrame/,'group tick runs on authoritative hostile roster');
assert.match(game,/SharedHerdCombat\?\.onHit\(c,/,'accepted creature damage alerts group');
// Execute the actual accepted-damage integration statement with a real herd and a non-staggering bite.
const m=[actor('F',0,'puktuk'),actor('F',1,'puktuk')];m[0].isHerdMother=true;
step(.25,[],m,'bite-world');
const attacker={health:100,areaId:area,x:100,y:100};
const damageAlert=game.split('\n').find(line=>line.includes('window.SharedHerdCombat?.onHit(c,'));
assert(damageAlert,'actual game damage-alert statement exists');
const alertContext={window:w,c:m[0],dmgOpts:{noStagger:true,hipGripTick:true,attacker},environmentalImpact:false,appliedHealth:1,sourceNearPlayer:false,player};
vm.runInNewContext(damageAlert,alertContext);
assert(api.fighting(m[1]),'a real non-staggering bite on the mother rallies the herd');
const neutral=[actor('G',0,'puktuk'),actor('G',1,'puktuk')];neutral[0].isHerdMother=true;
step(.25,[],neutral,'ambient-world');
vm.runInNewContext(damageAlert,{...alertContext,c:neutral[0],dmgOpts:{noStagger:true},sourceNearPlayer:true});
assert(!api.fighting(neutral[1]),'anonymous non-staggering effects cannot falsely blame the nearby player');
// Rival scans are paced by perception, with immediate death invalidation.
const ca=[actor('cacheA',0),actor('cacheA',1)],cb=[actor('cacheB',0),actor('cacheB',1)];
cb[0].x=ca[0].x+.1;cb[1].x=ca[0].x+10;
step(.25,[],[...ca,...cb],'target-cache');api.apply(ca[0],[]);
assert.equal(ca[0].targetCreature,cb[0]);
cb[0].x+=20;cb[1].x=ca[0].x+.1;
for(let i=0;i<15;i++)api.apply(ca[0],[]);
assert.equal(ca[0].targetCreature,cb[0],'nearest rival cached within decision window');
step(.25,[],[...ca,...cb],'target-cache');api.apply(ca[0],[]);
assert.equal(ca[0].targetCreature,cb[1],'nearest rival refreshes on perception tick');
cb[1].health=0;api.apply(ca[0],[]);
assert.equal(ca[0].targetCreature,cb[0],'death invalidates cached target immediately');
console.log('PASS shared herd conflict, retreat, maternal defense, grazing route, slot replacement and integration seams');
