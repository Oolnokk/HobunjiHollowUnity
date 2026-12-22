'use strict';
// Regression: specialized combat trinkets and attributable Shattercask chains.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
const shatter=read('docs/js/shattercasks.js'); // Same source used for the runtime, not a copied detonation model.
const flask=read('docs/js/alchemy-flasks.js'); // Player release snapshots are checked against real module source.
const ranged=read('docs/js/combat/ranged-weapons.js'); // Projectile ownership branch decides attribution.
const loot=JSON.parse(read('docs/config/loot/loot-pools.json')); // Regular dungeon reward tables.
const env={console,Date,performance:{now:()=>1000},CustomEvent:class CustomEvent{},
  SCRATCHBONES_CONFIG:{game:{combat:{resourceSystem:{pukeChancePerSec:0}}}},
  addEventListener(){},dispatchEvent(){}};
env.window=env;vm.createContext(env);
const load=p=>vm.runInContext(read(p),env,{filename:p});
load('docs/js/combat/resource-system.js');
const rs=env.ResourceSystem;
const player={health:100,maxHealth:100,stamina:100,maxStamina:100,footing:100,maxFooting:100,x:0,y:0};
rs.initEntity(player);
let gear={trinkets:[],equippedTrinkets:[]}; // Mirrors saved player gear passed to Combat.
env.Combat={deps:{player,getGearInventory:()=>gear,saveGearInventory(){}},
  init(d){this.deps=d;},update(){return true;}};
load('docs/js/trinket-system.js');
const ts=env.TrinketSystem;
const all=['evasion','companionPoise','rapidRecovery','unshaken','secondBreath','counterweight','flaskmaster']; // User-approved combat trinket IDs.
for(const id of all){
  assert.equal(ts.DEFINITIONS[id]?.category,'combat',id+' must be combat-only');
  assert(['dungeonChest_tier2','dungeonChest_tier3','dungeonChest_tier4'].some(t=>
    loot.pools[t].entries.some(e=>e.itemKey==='trinket_'+id)),id+' must drop in real chests');
}
const equip=id=>{const uid=ts._grantRegistered(id,'test');assert(ts.equip(uid).ok);return uid;};
const restore=uid=>assert(ts.unequip(uid));
const recoveryBase=rs.getAfflictionRecoveryMultiplier(player,'bruisedHealth');
const rapid=equip('rapidRecovery');
assert(Math.abs(rs.getAfflictionRecoveryMultiplier(player,'bruisedHealth')/recoveryBase-1.4)<1e-9);
assert.equal(rs.getAfflictionRecoveryMultiplier(player,'bleedingHealth'),0,'does not accelerate bleeding tick');
restore(rapid);
assert.equal(rs.getAfflictionRecoveryMultiplier(player,'bruisedHealth'),recoveryBase);
const breath=equip('secondBreath');
assert.equal(rs.statModifier(player,'exhaustionRecovery'),1.35);
assert.equal(rs.statModifier(player,'staminaRegen'),1);
restore(breath);
const poise=equip('companionPoise');
assert.equal(ts.companionModifiers().footing,1.4);
assert.equal(ts.companionModifiers().damage,1);
restore(poise);
load('docs/js/footing-damage-recovery-bridge.js');
player.lastFootingDamageAt=1000;
assert.equal(env.HobunjiFootingDamageRecovery.recoveryDelayRemaining(player),1.5);
const unshaken=equip('unshaken');
assert(Math.abs(env.HobunjiFootingDamageRecovery.recoveryDelayRemaining(player)-0.9)<1e-9);
restore(unshaken);
assert.equal(env.HobunjiFootingDamageRecovery.recoveryDelayRemaining(player),1.5);
assert(read('docs/index.html').includes('src="js/combat/specialized-combat-trinket-hooks.js?'));
load('docs/js/combat/specialized-combat-trinket-hooks.js');
const dodge=equip('evasion');
env.Combat.update(.016);
player.dodging=true;player.dodgeT=.22;player.invulnUntil=1380;
env.Combat.update(.016);
assert(Math.abs(player.dodgeT-.253)<1e-9);
assert(Math.abs(player.invulnUntil-1437)<1e-9);
env.Combat.update(.016);
assert(Math.abs(player.dodgeT-.253)<1e-9,'no double-application mid-dodge');
restore(dodge);player.dodging=false;env.Combat.update(.016);
const weight=equip('counterweight');
// Execute the real impulse implementation; Combat's adapter must no longer pre-scale it.
const game=read('docs/game.js');
const hitStart=game.indexOf('function applyKnockback(');
const hitEnd=game.indexOf('// Classifies where a hit landed',hitStart);
const applyKnockback=new Function('window','player','hitDirectionRelativeToFacing','KNOCKBACK_DUR_S','PRONE_THROW_DUR_S','PRONE_THROW_PLAYER_MIN_PX_S','PRONE_THROW_CREATURE_MIN_PX_S',game.slice(hitStart,hitEnd)+'\nreturn applyKnockback;')(env,player,()=> 'front',.18,.34,600,480);
player.x=100;player.y=0;
applyKnockback(player,0,0,300);
assert(Math.abs(player.knockbackVX-210)<1e-9,'trinket scales the authoritative impulse');
env.Combat.update(.016);
assert(Math.abs(player.knockbackVX-210)<1e-9,'no second scaling during movement update');
restore(weight);
applyKnockback(player,0,0,300);
assert.equal(player.knockbackVX,300);
// Exercise the same ResourceSystem composition with representative outfit and species profiles.
env.ClothingWeavingSystem={armorStatsForEntity:actor=>({knockbackTakenMul:actor.outfitWeightUnits===9?.2:1})};
const heavy={x:100,y:0,outfitWeightUnits:9,level:1};
const light={x:100,y:0,outfitWeightUnits:3.6,level:99};
const moot={x:100,y:0,def:{knockbackResistance:.8}};
applyKnockback(heavy,0,0,300); applyKnockback(light,0,0,300); applyKnockback(moot,0,0,300);
assert(Math.abs(heavy.knockbackVX-60)<1e-9);
assert.equal(light.knockbackVX,300);
assert(Math.abs(moot.knockbackVX-60)<1e-9);
heavy.level=99;applyKnockback(heavy,0,0,300);
assert(Math.abs(heavy.knockbackVX-60)<1e-9,'level does not change resistance');
heavy.prone=true;applyKnockback(heavy,0,0,300);
assert(Math.abs(heavy.proneThrowVX-96)<1e-9,'prone throw minimum does not erase resistance');
heavy.prone=false;heavy.def={knockbackResistance:.5};heavy._enemyTrinketStats={knockbackDistance:.7};
applyKnockback(heavy,0,0,300);
assert(Math.abs(heavy.knockbackVX-21)<1e-9,'species, outfit and trinket multiply once');
player.outfitWeightUnits=9;const wornWeight=equip('counterweight');applyKnockback(player,0,0,300);
assert(Math.abs(player.knockbackVX-42)<1e-9);
restore(wornWeight);delete player.outfitWeightUnits;delete env.ClothingWeavingSystem;

const master=equip('flaskmaster');
for(const [k,mul] of [['flaskPower',1.25],['flaskRadius',1.15],['shatterPower',1.25],['shatterRadius',1.15]])assert.equal(ts.combatMultiplier(k),mul);
assert.equal(rs.statModifier({},'shatterPower'),1);
restore(master);
const sourceA={id:'enemy-a'}, sourceB={id:'enemy-b'}, target={health:100,maxHealth:100,stamina:100,maxStamina:100,footing:100,maxFooting:100};
rs.initEntity(target);
rs.applyDamage(target, 2, {attacker:sourceA});
assert(rs.hasRecentCombatImpactFrom(target,sourceA,1000,1000));
assert.equal(rs.getLastDirectImpactActor(target),sourceA);
assert(!rs.hasRecentOtherCombatImpact(target,sourceA,1000,1000));
rs.applyDamage(target, 2, {environmental:true,responsibleActor:sourceB});
rs.applyDamage(target, 2, {attacker:sourceA});
assert(rs.hasRecentOtherCombatImpact(target,sourceA,1000,1000),'another attacker remains eligible after a same-attacker hit');
assert(!rs.hasRecentOtherCombatImpact(target,sourceA,1000,2001),'opportunity expires without a tick');
rs.applyDamage(target,2,{environmental:true});
assert.equal(rs.getLastDirectImpactActor(target),null,'anonymous direct impact clears carrier source');
const fresh={health:100,maxHealth:100,stamina:100,maxStamina:100,footing:100,maxFooting:100};rs.initEntity(fresh);
rs.addAttackAffliction(fresh,'bleedingHealth',5,{responsibleActor:sourceB});
assert(rs.hasRecentCombatImpactFrom(fresh,sourceB,1000,1000),'initial harmful affliction qualifies');
rs.addAffliction(fresh,'bleedingHealth',1);
assert(!rs.hasRecentCombatImpactFrom(fresh,sourceB,1000,2001),'ordinary affliction changes do not renew the recorded impact');
assert(ranged.includes('Shattercasks.hitProjectile(shatterHit, true, p.owner || deps.player,'),'player projectile must carry explicit attribution');
assert(ranged.includes('Shattercasks.hitProjectile(shatterHit, false, p.owner,'),'enemy projectile retains its actual owner');
assert(flask.includes("const flaskmasterPower = window.TrinketSystem?.combatMultiplier?.('flaskPower') || 1;"));
assert(flask.includes("const flaskmasterRadius = window.TrinketSystem?.combatMultiplier?.('flaskRadius') || 1;"));
assert(shatter.includes('c._flaskmasterSource ='),'player throw retains source attribution');

function chain(mode,{visualFailure=false}={}){
  const vases=new Map(); // The real chain dispatcher iterates the same map.
  const records=new Map([['zone',{vases,scene:{}}]]);
  const events=[]; // Real blast event data from the isolated authoritative functions.
  const flushes={saves:0,rubble:0}; // Counts chain-complete persistence and instance-buffer sync calls.
  const ctx={RADIUS:5,DAMAGE:34,records,THREE:{Vector3:class Vector3{}},
    held:null,flight:null,backCarried:null,BURDEN_IMPACT_HANDLERS:new Map(),carriedWorldPosition:null,
    backCarrierPosition:()=>null, // Modern stowed Burdens resolve their carrier's location before detonating; this chain fixture has none.
    lastEvent:'',lastBlastAttribution:null,
    explosionBatchDepth:0,explosionBatchDirty:false,pendingRubbleVisuals:new Set(),blastRubbleRebuilds:0,
    syncPileVisuals(){flushes.rubble++;if(visualFailure)throw new Error('simulated rubble GPU rebuild failure');},
    persistWorld(){if(ctx.explosionBatchDepth)ctx.explosionBatchDirty=true;else flushes.saves++;}, // Reproduces the actual synchronous batch gate.
    deps:()=>({player:null,hostileObjects:new Set(),npcWalkers:new Set()}),
    tileSize:()=>64,scene:()=>({}),baseHeight:()=>0,
    disposeEmitters(){},saveConsumed(){ctx.persistWorld();},shatterVisual(){},
    destroyTerrain(_map,rec){ctx.pendingRubbleVisuals.add(rec);ctx.persistWorld();return 1;},
    cancelShatterAim(){},setHeldRearXray(){},prompt(){},
    window:{WorldEvents:{emit:(_type,data)=>events.push(data)},
      AudioSystem:{playObjectSfxKey(){}},ResourceSystem:{spendFooting(){}},__farmLog(){}},
  };
  const a=shatter.indexOf('  // Everyone a blast can hurt among the players'),b=shatter.indexOf('\n  function applyFruitBlast(',a); // Starts at the blast victim/routing helpers that sit beside applyBlast, so the production victim list runs too.
  const d=shatter.indexOf('  function detonate(cask,'),e=shatter.indexOf('\n  function sweepMelee(',d);
  assert(a>=0&&b>a&&d>=0&&e>d);
  vm.createContext(ctx);
  const api=vm.runInContext(shatter.slice(a,b)+'\n'+shatter.slice(d,e)+'\n({detonate,triggerBurdenBlastAt})',ctx);
  for(const [id,x] of [['a',0],['b',4],['c',8]]){
    const pos={x,y:0,z:0}; // First explosion can only reach the third through the second.
    const group={position:pos,parent:{remove(){}},updateWorldMatrix(){},getWorldPosition(){return pos;}};
    vases.set(id,{id,mapId:'zone',kind:'shattercask',col:x,row:0,group,exploded:false,carried:false,flying:false});
  }
  if(mode==='wearer'){
    const detonate=()=>api.detonate(vases.get('a'),'melee',{power:1.25,radius:1.15,rootId:'a',origin:'player-melee'});
    if(visualFailure)assert.throws(detonate,/simulated rubble GPU rebuild failure/);
    else detonate();
  }
  else if(mode==='enemy')api.detonate(vases.get('a'),'projectile');
  else api.triggerBurdenBlastAt('zone',0,0,5,'witchbomb');
  assert.equal(vases.size,0,'all three Shattercasks detonate exactly once');
  assert.equal(events.length,3);
  assert.equal(flushes.saves,1,'a three-charge chain serializes its world changes only once');
  assert.equal(flushes.rubble,1,'a three-charge chain rebuilds the affected rubble instances once');
  assert.equal(ctx.explosionBatchDepth,0,'the outermost charge always closes the batch after recursion');
  assert.equal(ctx.pendingRubbleVisuals.size,0,'pending visuals are cleared after success or failure');
  assert.equal(ctx.explosionBatchDirty,false,'the world save completes even if visual cleanup fails');
  assert(events.every(e=>Math.abs(e.radius-(mode==='wearer'?5.75:5))<1e-9),'blast radius follows player-only provenance');
  assert.equal(ctx.lastBlastAttribution.rootId,mode==='wearer'?'a':null,'final link retains correct chain root');
}
chain('wearer');chain('enemy');chain('environment');
chain('wearer',{visualFailure:true}); // A failed GPU rebuild must never suppress persistence or strand the batch.
console.log('specialized combat trinket regressions passed');

const periodicVictim={id:'periodic-victim',health:100,maxHealth:100,stamina:100,maxStamina:100,footing:100,maxFooting:100};rs.initEntity(periodicVictim);
rs.applyDamage(periodicVictim,2,{attacker:sourceA,attachTick:true,noStagger:true});
assert(!rs.hasRecentCombatImpactFrom(periodicVictim,sourceA),'attachment ticks cannot create an opening');
rs.applyDamage(periodicVictim,2,{attacker:sourceA,source:'afflictionTick'});
assert(!rs.hasRecentCombatImpactFrom(periodicVictim,sourceA),'periodic damage cannot create an opening');

assert.equal(rs.isLastReceivedDirectImpact(periodicVictim),false,'periodic resource damage cannot trigger a back-carried cask');
assert.equal(rs.getLastDirectImpactActor(periodicVictim),null,'periodic ticks cannot leak an old direct attacker');
rs.applyDamage(periodicVictim,1,{attacker:sourceB});
assert.equal(rs.isLastReceivedDirectImpact(periodicVictim),true);
assert.equal(rs.getLastDirectImpactActor(periodicVictim),sourceB);
