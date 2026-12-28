'use strict';
// Executes production trinket/resource/combat adapters with a small headless player.
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
const w={console,Date,Math,performance:{now:()=>10000},CustomEvent:class CustomEvent{constructor(type,opts){this.type=type;this.detail=opts?.detail;}},
  SCRATCHBONES_CONFIG:{game:{combat:{resourceSystem:{pukeChancePerSec:0}}}},addEventListener(){},dispatchEvent(){}};
w.window=w;vm.createContext(w);
const load=p=>vm.runInContext(read(p),w,{filename:p});
load('docs/js/combat/resource-system.js');
const R=w.ResourceSystem,player={health:100,maxHealth:100,stamina:100,maxStamina:100,footing:100,maxFooting:100,x:0,y:0};
R.initEntity(player);
const gear={trinkets:[],equippedTrinkets:[]},calls=[];
const deps={player,getGearInventory:()=>gear,saveGearInventory(){},showToast(){},
  damageCreature:(target,amount,fromX,fromY,knockback,options)=>{calls.push({target,amount,knockback,options});return amount;},
  damagePlayer:(amount,fromX,fromY,knockback,options)=>{calls.push({amount,knockback,options});return amount;}};
w.Combat={deps,init(injected){this.deps=injected;},update(){}};
w.document={getElementById:()=>null,addEventListener(){},querySelector:()=>null}; // Allow the real PerkSystem to restore purchased ranks without a browser UI.
load('docs/js/activity-events.js');load('docs/js/perk-system.js');load('docs/js/trinket-system.js');
load('docs/js/combat/specialized-combat-trinket-hooks.js');
load('docs/js/combat/double-edged-combat-trinkets.js');
w.Combat.init(deps);
const T=w.TrinketSystem,E=w.DoubleEdgedCombatTrinkets;
const names=['unstableBalance','glassFang','leadKnuckles','bloodrush','ironAnchor','hollowLungs',
  'falseCourage','fracturedGuard','venomousBlood','berserkersBargain','shatterheart','deathsMomentum','gamblersEye','reboundTalisman'];
const loot=JSON.parse(read('docs/config/loot/loot-pools.json'));
const game=read('docs/game.js'); // Extracts the real Health/Footing routing rather than treating modifier fields as sufficient proof.
const gameHitMarker='function hitResourceDamage(amount, dmgOpts) {'; // Exact utility invoked by actual damageCreature and damagePlayer.
const gameHitStart=game.indexOf(gameHitMarker); // Finds the shared routing helper inside the large game closure.
assert(gameHitStart>=0,'missing game.js resource damage routing');
const gameHitEnd=game.indexOf('\n      }',gameHitStart); // The routing function ends at this indented closing brace.
assert(gameHitEnd>gameHitStart,'missing game.js hitResourceDamage closing brace');
const gameHitSource=game.slice(gameHitStart,gameHitEnd+8); // Self-contained function uses only window config and Number.
const realHitResources=vm.runInNewContext(gameHitSource+'\n hitResourceDamage;', {window:w,Number}); // Executes the real damage-to-Footing formula after trinket modification.
for(const name of names){const def=T.DEFINITIONS[name];assert(def,'missing '+name);
  assert.equal(def.category,'combat');assert(def.attunementCost>=1&&def.attunementCost<=2);
  assert.equal(def.source,undefined);
  const lootSources=Object.entries(loot.pools).filter(([,pool])=>
    pool.entries?.some(entry=>entry.itemKey==='trinket_'+name)).map(([id])=>id);
  assert.deepEqual(lootSources,['puzzleCave'],name+' is only awarded by Puzzle Cave completion');}

// Drawback gear must undercut a comparable clean option; the penalty cannot be free at the same cost.
const discountedPairs=[ // Each [risk,clean] pair protects one real catalog comparison against future cost drift.
  ['unstableBalance','brawlersRing'], // Worse universal Footing damage and +25% Footing received.
  ['leadKnuckles','brawlersRing'], // Bigger bonus only on heavy hits, with +50% heavy Stamina use.
  ['hollowLungs','secondBreath'], // Better debt recovery costs a quarter of maximum Stamina.
  ['glassFang','duelistsSignet'],
  ['ironAnchor','counterweight'],
  ['fracturedGuard','evasion'],
  ['berserkersBargain','duelistsSignet'],
];
for(const [risk,clean] of discountedPairs){
  assert(T.DEFINITIONS[risk].attunementCost<T.DEFINITIONS[clean].attunementCost,
    risk+' must cost less Attunement than clean '+clean);
}
// Player-facing descriptions describe actual math, not synthetic equipment ranks.
const numericDescriptions = [
  ["harlyaoReachShard", "Melee attack cone width +20%; reach is unchanged."],
  ["harlyaoStridingBone", "Attack lunge distance +24%."],
  ["harlyaoTopplingKnuckle", "Outgoing Footing damage +20%."],
  ["harlyaoRootedAnklet", "Incoming Footing damage −16%."],
  ["harlyaoQuickFang", "Quick Attack Health and Footing damage +24%."],
  ["harlyaoCrushingWeight", "Heavy attack Health and Footing damage +24%."],
  ["harlyaoWardingPlate", "Defensive (Counter Shield) attack Health and Footing damage +24%."],
  ["harlyaoTirelessBead", "All Stamina costs −16%."],
  ["harlyaoAfflictionCenser", "Damage-family and control-family affliction buildup +24%."],
  ["harlyaoHexSigil", "Offensive and defensive debuff affliction buildup +24%."],
  ["harlyaoBloodPact", "Outgoing Health and Footing damage +32%; maximum Health −20%."],
  ["harlyaoWarCrown", "Outgoing Health damage +16%, outgoing Footing damage +26%, maximum Health +8%, maximum Stamina +8%."],
]; // All twelve formerly rank-labelled Harlyao trinkets.
for (const [id, description] of numericDescriptions) {
  assert.equal(T.DEFINITIONS[id].description, description, id + ' lists the direct effect');
  assert(!/\\branks?\\b/i.test(description), id + ' must not mention ranks');
}
assert.equal(T.costOf('brawlersRing') / T.costOf('harlyaoTopplingKnuckle'), 30 / 20, 'clean Footing bonuses have equal cost per percentage point');
assert.equal(T.costOf('fightersBelt'), 2, 'attack-only stamina discount');
assert.equal(T.costOf('harlyaoTirelessBead'), 3, 'broader stamina discount costs more');
assert.equal(T.costOf('harlyaoBloodPact'), 2, 'raw damage tradeoff price');
assert.equal(T.costOf('harlyaoWarCrown'), 4, 'multi-stat bundle price');
// Reuse unequipped copies across builds; acquire new copies only when testing simultaneous duplicates.
const wear=id=>{
  const equipped = new Set(T.equippedEntries().map(entry=>entry.uid)); // Available owned copies are not consumed by equipping.
  const existing = T.ownedEntries().find(entry=>entry.id===id&&!equipped.has(entry.uid));
  const uid = existing?.uid || T._grantRegistered(id,'dev');
  assert(uid,'collection limit prevented acquiring '+id);
  const result = T.equip(uid);
  assert(result.ok,'could not equip '+id+': '+result.reason);
  return uid;
};
const unwear=id=>assert(T.unequip(id));

// All equipment percentages add against the base value, not against one another.
const close=(actual,expected,message)=>assert(Math.abs(actual-expected)<1e-8,message+': '+actual+' vs '+expected); // Float-tolerant assertions for the shared combat multiplier channels.
let stackA=wear('brawlersRing'), stackB=wear('unstableBalance');
close(R.statModifier(player,'outgoingFootingDamage'),1.55,'30% + 25% Footing bonuses must equal +55%');
close(R.statModifier(player,'incomingFootingDamage'),1.25,'the drawback must still apply');
unwear(stackA);unwear(stackB);
stackA=wear('falseCourage');stackB=wear('defendersBrooch');
close(R.statModifier(player,'incomingHealthDamage'),0.48,'40% + 12% damage reduction must add to 52%');
player.health=100;R.applyDamage(player,10);
close(player.health,95.2,'additive defensive stacking changes real incoming damage');
const stackC=wear('falseCourage');
close(R.statModifier(player,'incomingHealthDamage'),0.1,'excess defensive reductions hit the nonzero safety floor');
unwear(stackC);unwear(stackA);unwear(stackB);
stackA=wear('engravedWhistle');stackB=wear('engravedWhistle');
close(T.companionModifiers().damage,1.6,'two 30% companion bonuses add to 60%');
close(T.companionModifiers().affliction,1.8,'two 40% companion bonuses add to 80%');
unwear(stackA);unwear(stackB);

// Enemy trinkets are compiled once from these same definitions and never borrow the player's build.
const enemy={health:100,maxHealth:100,stamina:100,maxStamina:100,footing:100,maxFooting:100}; // Representative humanoid with no player gear or perk ranks.
R.initEntity(enemy);
const enemySelection=T.configureEnemy(enemy,['brawlersRing','unstableBalance','guardiansBrooch','falseCourage','brawlersRing']);
assert.deepEqual(Array.from(enemySelection),['brawlersRing','unstableBalance','guardiansBrooch','falseCourage'],'enemy duplicates are ignored');
close(R.statModifier(enemy,'outgoingFootingDamage'),1.55,'enemy Footing bonuses add');
close(R.statModifier(enemy,'incomingFootingDamage'),1.85,'enemy Footing drawback stacks with another drawback');
close(R.getEffectiveMax(enemy,'health'),120,'enemy trinkets affect real Health capacity');
close(R.statModifier(enemy,'incomingHealthDamage'),0.6,'enemy Health mitigation comes from its own trinkets');
close(T.statMultiplier({health:100},'outgoingFootingDamage'),1,'unassigned NPCs remain unchanged');
const enemyHit=T.scaleEnemyHit(enemy,10,{footingDamageMultiplier:1.5});
close(enemyHit.amount,10,'Footing-only trinkets do not raise enemy Health damage');
close(enemyHit.options.footingDamageMultiplier,2.325,'enemy hit combines authored Footing and additive trinket bonus');
const glassEnemy={health:100,maxHealth:100};
T.configureEnemy(glassEnemy,['glassFang']);
const glassHit=T.scaleEnemyHit(glassEnemy,10,{footingDamageMultiplier:1.2});
close(glassHit.amount,14,'enemy Glass Fang increases Health damage');
close(glassHit.options.footingDamageMultiplier,1.2/1.4,'enemy Glass Fang does not accidentally raise Footing damage');
close(R.statModifier(player,'outgoingFootingDamage'),1,'enemy configuration never alters player stats');
assert.deepEqual(Array.from(T.configureEnemy(player,['guardiansBrooch'])),[],'enemy configuration cannot overwrite player ownership');

// Execute the actual bandit hit function: NPC trinkets must work in both player and faction skirmishes.
const banditSource=read('docs/js/combat/combat-bandit.js'); // Production actor-vs-actor hit router; no duplicate simulated combat formulas.
const banditHitStart=banditSource.indexOf('  function damageBanditCombatTarget('); // Isolates the function from unrelated 3D avatar initialization.
const banditHitEnd=banditSource.indexOf('  } // Bandit ability code is shared',banditHitStart); // The marked closing brace is followed by the shared faction-combat comment.
assert(banditHitStart>=0 && banditHitEnd>banditHitStart,'bandit damage router remains available');
const makeBanditHit=vm.runInNewContext('(function (deps, window) { '+banditSource.slice(banditHitStart,banditHitEnd+3)+'; return damageBanditCombatTarget; })');
const banditCalls=[]; // Observes final damage and options delivered to the real damage dependencies.
const banditHit=makeBanditHit({
  damagePlayer:(...args)=>{banditCalls.push({kind:'player',args});return args[0];},
  damageCreature:(...args)=>{banditCalls.push({kind:'creature',args});return args[1];},
},w);
banditHit(glassEnemy,{health:100},10,0,0,0,{footingDamageMultiplier:1.2});
assert.equal(banditCalls[0].kind,'player');
close(banditCalls[0].args[0],14,'player hit receives Glass Fang Health bonus');
close(banditCalls[0].args[4].footingDamageMultiplier,1.2/1.4,'player Footing receives no accidental Glass Fang bonus');
banditCalls.length=0;
banditHit(glassEnemy,{isBandit:true,health:100},10,0,0,0,{footingDamageMultiplier:1.2});
assert.equal(banditCalls[0].kind,'creature');
close(banditCalls[0].args[1],14,'faction target receives same Glass Fang Health bonus');
close(banditCalls[0].args[5].footingDamageMultiplier,1.2/1.4,'faction Footing keeps original coefficient');
assert.equal(banditCalls[0].args[5].factionCombat,true,'faction attack attribution is preserved');

const enemyTuning=JSON.parse(read('docs/config/bandits/bandit-gang-config.json')).trinketLoadout; // Real bandit equipment tuning, including tier/rank caps.
assert.equal(T.rollEnemyLoadout(enemyTuning,'grunt',0,()=>0).length,1,'tier-zero grunt can have one rare trinket');
assert.equal(T.rollEnemyLoadout(enemyTuning,'grunt',7,()=>0).length,1,'a grunt never rolls a full build');
assert.equal(T.rollEnemyLoadout(enemyTuning,'captain',7,()=>0).length,3,'high-tier captains may roll multi-trinket builds');
assert.equal(T.rollEnemyLoadout(enemyTuning,'grunt',0,()=>0.99).length,0,'low-tier ordinary bandits usually have none');
assert.equal(T.rollEnemyLoadout(null,'grunt',0,()=>0).length,0,'missing config cannot roll arbitrary enemy equipment');
for(const id of T.rollEnemyLoadout(enemyTuning,'captain',7,()=>0)) assert(enemyTuning.pool.includes(id),'enemy rolls only configured trinkets');

const hit=(options={},target={health:100,prone:false},sourceX=0,sourceY=0)=>{
  calls.length=0;w.Combat.deps.damageCreature(target,10,sourceX,sourceY,0,options);assert.equal(calls.length,1);return calls[0];};
// Different conditional channels that affect one outcome share a single trinket total.
let comboA=wear('glassFang'), comboB=wear('berserkersBargain'), comboC=wear('shatterheart'), comboD=wear('gamblersEye');
player.health=30;
close(hit({ranged:true,rangedItemKey:'crossbow'}, {health:100,prone:true}).amount,35,'40 + 50 + 100 + 60 percent Health bonuses add');
close(hit({ranged:true,rangedItemKey:'crossbow',rangedTrinketDamageMultiplier:1.3}, {health:100,prone:true}).amount,32,'ranged snapshot replaces live ranged modifier');
const removeRangedSource=R.registerStatModifierProvider((_entity,key)=>key==='rangedDamage'?1.2:1); // A separate system must multiply even when the equipment channel was sampled at launch.
close(hit({ranged:true,rangedItemKey:'crossbow',rangedTrinketDamageMultiplier:1.3}, {health:100,prone:true}).amount,32*1.2,'ranged snapshot preserves independent modifiers');
close(hit({ranged:true,rangedItemKey:'crossbow'}, {health:100,prone:true}).amount,35*1.2,'live ranged equipment also multiplies with independent modifiers');
removeRangedSource();
[comboA,comboB,comboC,comboD].forEach(unwear);
player.health=100;
comboA=wear('brawlersRing');comboB=wear('leadKnuckles');
close(hit({heavy:true}).options.footingDamageMultiplier,1.9,'general and heavy Footing bonuses add');
unwear(comboA);unwear(comboB);
comboA=wear('bloodrush');comboB=wear('leadKnuckles');
player.stamina=100;
R.spendStamina(player,10,'Forehand Swing',{actionKind:'combatCombo',heavy:true});
close(player.stamina,81.5,'ordinary and heavy Stamina cost deltas add');
unwear(comboA);unwear(comboB);
comboA=wear('evasion');comboB=wear('ironAnchor');comboC=wear('fracturedGuard');
const removeOther=R.registerStatModifierProvider((_entity,key)=>key==='dodgeTravel'?0.8:1);
close(R.combinedStatModifier(player,['dodgeEfficacy','dodgeTravel']),0.75*0.8,'external source multiplies with the combined equipment total');
removeOther();
w.Combat.update(.016);player.dodging=true;player.dodgeT=.4;player.invulnUntil=10380;
w.Combat.update(.016);
close(player.dodgeT,.3,'Evasion and Anchor travel deltas add');
close(player.invulnUntil,10589,'Evasion and Fractured Guard iframe deltas add');
player.dodging=false;w.Combat.update(.016);
[comboA,comboB,comboC].forEach(unwear);
comboA=wear('iconNaoung');comboB=wear('herbalistsPendant');
close(R.combinedStatModifier(player,['healthRegen','healthRegenInCombat']),2.9,'ordinary and in-combat Health regen add');
comboC=wear('berserkersBargain');
player.health=30;
R.applyHealthRecovery(player,10,['healthRegen','healthRegenInCombat']);
close(player.health,54,'passive Health recovery combines regen bonuses with the low-Health penalty');
[comboA,comboB,comboC].forEach(unwear);
player.health=100;
comboA=wear('wanderersAnklet');comboB=wear('deathsMomentum');comboC=wear('hollowLungs');
close(R.combinedStatModifier(player,['staminaRegen','ordinaryStaminaRegen']),.75,'ordinary Stamina recovery bonus and drawback add');
close(R.combinedStatModifier(player,['staminaRegen','exhaustionRecovery']),2,'black Stamina recovery bonuses add');
[comboA,comboB,comboC].forEach(unwear);
let u=wear('unstableBalance');assert.equal(hit().options.footingDamageMultiplier,1.25);
player.footing=100;R.spendFooting(player,20);assert.equal(player.footing,75);
const unstableHit=hit(); // Verify the final Footing routed into game.js before ResourceSystem protection.
assert.equal(realHitResources(unstableHit.amount,unstableHit.options).footing,12.5);
unwear(u);
u=wear('glassFang');let h=hit({attacker:player,attackPower:10,afflictionBonuses:{bleedingHealth:.4}});
assert.equal(h.amount,14);assert(Math.abs(h.options.footingDamageMultiplier-1/1.4)<1e-8);
close(h.options.afflictionBonuses.bleedingHealth,.4,'Health bonuses must not alter independent Attack Power coefficients');
assert.equal(realHitResources(h.amount,h.options).health,14,'Glass Fang boosts actual direct Health');
assert.equal(realHitResources(h.amount,h.options).footing,10,'Glass Fang must not boost actual Footing');
const makeStatusTarget=()=>{const target={health:100,maxHealth:100,stamina:100,maxStamina:100,footing:100,maxFooting:100};R.initEntity(target);return target;}; // Exercise the actual accepted hit, not the obsolete damage-based buildup formula.
const glassTarget=makeStatusTarget();
R.applyDamage(glassTarget,h.amount,h.options);
close(R.getAffliction(glassTarget,'bleedingHealth'),4,'Glass Fang must neither raise nor lower actual buildup');
const venomStack=wear('venomousBlood');
const combinedHit=hit({attacker:player,attackPower:10,afflictionBonuses:{bleedingHealth:.4}});
const combinedTarget=makeStatusTarget();
R.applyDamage(combinedTarget,combinedHit.amount,combinedHit.options);
close(R.getAffliction(combinedTarget,'bleedingHealth'),6.4,'Health and buildup bonuses remain independent when stacked');
unwear(venomStack);
player.health=100;R.applyDamage(player,10);assert.equal(player.health,87);
assert.equal(hit({environmentalImpact:true}).amount,10,'Environmental collision damage must not inherit wearer bonuses');
unwear(u);
u=wear('leadKnuckles');assert.equal(hit({heavy:true}).options.footingDamageMultiplier,1.6);
assert.equal(hit({heavy:false}).options.footingDamageMultiplier,1);
player.stamina=100;R.spendStamina(player,10,'Forehand Swing',{actionKind:'combatCombo',heavy:true});
assert.equal(player.stamina,85);
player.stamina=100;R.spendStamina(player,10,'Thrown charge',{actionKind:'offensiveHeldCharge',abilityId:'thrownWeapon'});
assert.equal(player.stamina,90,'Lead Knuckles must not tax a thrown weapon charge');
player.stamina=100;R.spendStamina(player,10,'Charged Breaker',{actionKind:'offensiveHeldCharge',abilityId:'chargedBreaker'});
assert.equal(player.stamina,85,'Lead Knuckles must tax melee-heavy hold charges');
unwear(u);
u=wear('bloodrush');assert.equal(E.attackSpeed(),1.35);
player.stamina=100;R.spendStamina(player,10,'Forehand Swing',{actionKind:'combatCombo'});
assert.equal(player.stamina,86.5);
player.stamina=100;R.spendStamina(player,10,'farm tool',{actionKind:'farmWork'});
assert.equal(player.stamina,90);unwear(u);
u=wear('ironAnchor');assert.equal(R.statModifier(player,'knockbackDistance'),.4);
w.Combat.update(.016);player.dodging=true;player.dodgeT=.4;player.invulnUntil=10380;
w.Combat.update(.016);assert(Math.abs(player.dodgeT-.24)<1e-8);assert.equal(player.invulnUntil,10380);
calls.length=0;w.Combat.deps.damagePlayer(15,0,0,300,{footingDamageMultiplier:1.5});
assert.equal(calls[0].knockback,300,'attack adapter forwards the raw impulse');
assert.equal(R.getKnockbackTakenMultiplier(player)*calls[0].knockback,120,'the shared impulse owner applies Iron Anchor once');
player.dodging=false;w.Combat.update(.016);unwear(u);
u=wear('hollowLungs');assert.equal(R.getEffectiveMax(player,'stamina'),75);
assert.equal(R.statModifier(player,'exhaustionRecovery'),1.75);unwear(u);
u=wear('falseCourage');player.health=100;R.applyDamage(player,10);assert.equal(player.health,94);
player.footing=100;R.spendFooting(player,10);assert.equal(player.footing,84);unwear(u);
u=wear('fracturedGuard');w.Combat.update(.016);player.dodging=true;player.dodgeT=.4;player.invulnUntil=10380;
w.Combat.update(.016);assert.equal(player.dodgeT,.4);assert.equal(player.invulnUntil,10532);
player.stamina=100;R.spendStamina(player,10,'dodge');assert.equal(player.stamina,80);
player.dodging=false;w.Combat.update(.016);unwear(u);
u=wear('venomousBlood');h=hit({afflictionBonuses:{bruisedHealth:.5},fixedAfflictionBuildup:{windedStamina:4}});
assert.equal(h.options.afflictionBonuses.bruisedHealth,.8);
assert.equal(h.options.fixedAfflictionBuildup.windedStamina,6.4);
const before=R.getAffliction(player,'bruisedHealth');R.addAffliction(player,'bruisedHealth',10);
assert(Math.abs(R.getAffliction(player,'bruisedHealth')-before-14)<1e-8);unwear(u);
u=wear('berserkersBargain');player.health=34;assert.equal(hit().amount,15);
R.applyHealthRecovery(player,20);assert.equal(player.health,44);
player.health=40;assert.equal(hit().amount,10);unwear(u);
u=wear('shatterheart');assert.equal(hit({}, {health:100,prone:true}).amount,20);
assert.equal(hit({}, {health:100,prone:false}).amount,10);
assert.equal(R.statModifier(player,'footingRegen'),.6);unwear(u);
u=wear('deathsMomentum');assert.equal(R.statModifier(player,'ordinaryStaminaRegen'),.5);
player.stamina=10;player.health=100;
w.HobunjiActivityEvents.emit('creature_killed',{isPredator:false});
assert.equal(player.stamina,10);
w.HobunjiActivityEvents.emit('creature_killed',{isPredator:true,creatureKey:'gar-wolf'});
assert.equal(player.stamina,50);
player.exhaustion.active=true;player.exhaustion.blackStamina=20;player.stamina=0;
w.HobunjiActivityEvents.emit('creature_killed',{isBandit:true});
assert.equal(player.stamina,0);assert.equal(player.exhaustion.blackStamina,60);
player.exhaustion.active=false;player.exhaustion.blackStamina=100;unwear(u);
u=wear('gamblersEye');assert.equal(hit({ranged:true,rangedItemKey:'crossbow'}).amount,16);
assert.equal(hit({ranged:false}).amount,10);
assert.equal(hit({ranged:true,rangedItemKey:'crossbow',attacker:{}}).amount,10);
assert.equal(R.statModifier(player,'rangedProjectileSpeed'),.65);
// Game initializes RangedWeapons and Combat with different deps objects.
// Test the production projectile-impact statements rather than mocking the
// correct central Combat route and assuming RangedWeapons invokes it.
const rangedCode=read('docs/js/combat/ranged-weapons.js'); // Source of the real player-shot callback statements.
assert(rangedCode.includes("rangedTrinketDamageMultiplier: team === 'player' ?"),'Gambler power and speed must both snapshot on player projectile launch');
const speedMarker='const projectileSpeedPxS = def.speedPxS * flightStats.speedMultiplier *'; // Uses the actual velocity assigned to every projectile.
const speedStart=rangedCode.indexOf(speedMarker); // Locates the production launch velocity calculation.
assert(speedStart>=0,'Gambler projectile speed must apply at launch');
const speedEnd=rangedCode.indexOf(';',speedStart); // Isolates only the pure launch-speed assignment.
assert(speedEnd>speedStart,'missing speed assignment terminator');
const speedExpression=rangedCode.slice(speedStart,speedEnd+1); // Production formula, executable without THREE scene setup.
const sampleSpeed=team=>vm.runInNewContext(speedExpression+'\n projectileSpeedPxS',
  {window:w,def:{speedPxS:700},flightStats:{speedMultiplier:1.15},team}); // Distinguishes wearer projectiles from enemy shots.
assert(Math.abs(sampleSpeed('player')-523.25)<1e-8,'player projectile gets -35% launch speed');
assert(Math.abs(sampleSpeed('bandit')-805)<1e-8,'enemy projectiles keep ordinary speed');
const impactMarker='const playerDamageCreature = window.Combat?.deps?.damageCreature || deps.damageCreature;';
const impactStart=rangedCode.indexOf(impactMarker); // Finds the live impact site.
assert(impactStart>=0,'player shots must use live Combat.deps callback');
const impactEnd=rangedCode.indexOf('applySpecialAmmoDebuff(c, p.specialAmmoId,',impactStart); // Excludes ammo post-hit routines.
assert(impactEnd>impactStart,'player projectile hit must invoke selected callback');
const rangedImpactStatements = "(function(){\n" + rangedCode.slice(impactStart,impactEnd) + "\n})()"; // Executable real player-shot route.
const powerStart=rangedCode.indexOf('  function impactPower('), powerEnd=rangedCode.indexOf('  function actorDebugHitbox(',powerStart);
assert(powerStart>=0&&powerEnd>powerStart,'the production headshot power resolver is extractable');
// Isolate geometry classification, but execute the real power resolver and impact adapter.
let isHeadshot=false;
const resolveImpactPower=vm.runInNewContext('let lastHeadshot=null; const HEADSHOT_MULTIPLIER=2;\n'+rangedCode.slice(powerStart,powerEnd)+'\nimpactPower;', {headshotForImpact:()=>isHeadshot});
const target={health:100,prone:false}; // Creature the separate ranged module just hit.
let rawRangedCalls=0; // Tracks accidental calls to the unmodified independent callback.
const rangedDeps={player,damageCreature(){rawRangedCalls++;}}; // Independent RangedWeapons.init injection.
const projectile={def:{attackPower:12},prevX:150,prevY:170,itemKey:'crossbow',ammoId:null,afflictionBonuses:{},footingDamageMultiplier:0,rangedTrinketDamageMultiplier:1.6}; // Shot is far from the player's position.
calls.length=0;
vm.runInNewContext(rangedImpactStatements,{window:w,deps:rangedDeps,c:target,damage:10,nearest:{interval:{enter:0.5}},playProjectileImpactSfx(){},
  p:projectile,knockbackPxS:0,healthBefore:target.health,power:resolveImpactPower(projectile,target,null,null,0)}, {filename:'ranged-weapons.js player projectile impact excerpt'});
assert.equal(rawRangedCalls,0,'player shot must not bypass combat modifiers');
assert.equal(calls.length,1,'player projectile reaches Combat.damageCreature');
assert.equal(calls[0].amount,16,"The Gambler's Eye must boost real projectile damage");
assert.equal(calls[0].options.attacker,player,'player projectile carries explicit source');
isHeadshot=true; calls.length=0;
vm.runInNewContext(rangedImpactStatements,{window:w,deps:rangedDeps,c:target,damage:10,nearest:{interval:{enter:0.5}},playProjectileImpactSfx(){},
  p:projectile,knockbackPxS:0,healthBefore:target.health,power:resolveImpactPower(projectile,target,null,null,0)}, {filename:'ranged-weapons.js Gambler headshot'});
assert.equal(calls.length,1,'headshots still use exactly one Combat.damageCreature call');
assert.equal(calls[0].amount,32,'headshot doubles damage without losing or duplicating the launch-time Gambler bonus');
assert.equal(calls[0].options.headshot,true,'headshot metadata reaches the Combat adapter');
isHeadshot=false;
projectile.rangedTrinketDamageMultiplier=1; // Represents a normal-speed launch before Gambler was equipped.
calls.length=0;
vm.runInNewContext(rangedImpactStatements,{window:w,deps:rangedDeps,c:target,damage:10,nearest:{interval:{enter:0.5}},playProjectileImpactSfx(){},
  p:projectile,knockbackPxS:0,healthBefore:target.health,power:resolveImpactPower(projectile,target,null,null,0)}, {filename:'ranged-weapons.js unbuffed projectile impact'});
assert.equal(calls[0].amount,10,'equipping Gambler after firing cannot empower a fast projectile');
unwear(u);
projectile.rangedTrinketDamageMultiplier=1.6; // Represents the Gambler power sampled at firing before removing it.
calls.length=0;
vm.runInNewContext(rangedImpactStatements,{window:w,deps:rangedDeps,c:target,damage:10,nearest:{interval:{enter:0.5}},playProjectileImpactSfx(){},
  p:projectile,knockbackPxS:0,healthBefore:target.health,power:resolveImpactPower(projectile,target,null,null,0)}, {filename:'ranged-weapons.js prebuffed projectile impact'});
assert.equal(calls[0].amount,16,'unequipping Gambler in flight does not erase its slower-shot power');
assert(Math.abs(sampleSpeed('player')-805)<1e-8,'player projectile launches at normal speed after unequipping Gambler');
assert(read('docs/js/combat/ranged-weapons.js').includes("team === 'player' ? (window.DoubleEdgedCombatTrinkets?.modifier?.('rangedProjectileSpeed') || 1) : 1"));
assert(read('docs/index.html').includes('src="js/combat/double-edged-combat-trinkets.js?'));
// Run the real movement/staged-strike bridge against the actual gear and hit wrapper.
w.RangedWeapons = {init() {}};
w.Combat.beginStagedAction = opts => ({ fire: () => opts.onStrike?.(), cancel: () => opts.onCancel?.() });
w.Combat.meleeLungeProfile = distancePx => ({distancePx, pitch: 0, hopUnits: 0, directFlightStrength: 0});
w.Combat.meleeHit = () => true;
Object.assign(deps, {
  TILE: 64, hostileObjects: [], getCurrentArea: () => 'arena',
  getPlayerPerspectiveTarget: () => ({point:{x:10,y:0,z:0}}),
  beginCombatLunge(distancePx, durationS, hopUnits, hitTest) {
    if (player.lunging) return false;
    Object.assign(player, {lunging:true,lungeDistancePx:distancePx,lungeDur:durationS,lungeT:durationS,lungeHitTest:hitTest});
    return true;
  },
});
load('docs/js/combat/combat-camera-alignment-bridge.js');
w.Combat.init(deps);
w.self = w; load('docs/js/lunge-targeting.js');
const contact = {health:100,areaId:'arena',x:96,y:0}, bystander = {health:100,areaId:'arena'};
deps.hostileObjects.push(contact);
w.LungeTargeting.init({player,getHostiles:()=>deps.hostileObjects,getCurrentArea:()=> 'arena'});
const attack = (copies, stop=true) => {
  player.x=0;player.y=0;player.lunging=false;
  deps.beginCombatLunge(128,.4,0,{rangePx:64,halfConeRad:.4});
  const strike = w.Combat.beginStagedAction({onStrike:()=>{
    deps.damageCreature(bystander,10,player.x,player.y,100,{attacker:player});
    deps.damageCreature(contact,10,player.x,player.y,100,{attacker:player});
    deps.damageCreature(contact,10,player.x,player.y,100,{attacker:player});
  }});
  player.x=stop?64:128;
  if(stop)assert(w.LungeTargeting.hasTargetInCone(player.lungeHitTest));
  player.lunging=false;w.Combat.update(0);
  calls.length=0;strike.fire();
  close(calls[0].knockback,100,'bystander never inherits transferred travel');
  close(calls[1].knockback,100+(stop?64*copies/.18:0),'each equipped copy adds exact unused-travel knockback');
  close(calls[2].knockback,100,'same strike cannot transfer twice');
};
attack(0);
const reboundA=wear('reboundTalisman');attack(1);
const reboundB=wear('reboundTalisman');attack(2);attack(2,false);
close(T.combatMultiplier('lungeMomentumCollision'),3,'two copies add 200% drawback');
// Denied overlapping attacks cannot spend the accepted movement's unused budget.
player.x=0; player.y=0; player.lunging=false;
const begin = () => deps.beginCombatLunge(128,.4,0,{rangePx:64,halfConeRad:.4});
const stage = () => w.Combat.beginStagedAction({onStrike:()=>deps.damageCreature(contact,10,player.x,player.y,100,{attacker:player})});
assert.equal(begin(),true); const owner = stage();
assert.equal(begin(),false); const denied = stage();
player.x=64; assert(w.LungeTargeting.hasTargetInCone(player.lungeHitTest));
calls.length=0; denied.fire(); close(calls[0].knockback,100,'denied attack cannot borrow old movement');
calls.length=0; owner.fire(); close(calls[0].knockback,100+128/.18,'accepted attack retains its own transfer');
// Canceling the owner invalidates the budget even if its callback is erroneously fired later.
player.x=0; player.lunging=false; assert.equal(begin(),true); const canceled=stage();
player.x=64; assert(w.LungeTargeting.hasTargetInCone(player.lungeHitTest)); canceled.cancel();
calls.length=0; canceled.fire(); close(calls[0].knockback,100,'canceled strike cannot transfer');
player.lunging=false;

unwear(reboundB);attack(1);unwear(reboundA);attack(0);
// Purchased perk points multiply with one additive equipment budget, not with individual equipment effects.
const P=w.PerkSystem;
const mixedBuild=(ids,ranks={})=>{
  for(const entry of T.equippedEntries()) unwear(entry.uid);
  P.restore({perkRanks:{combat:ranks}});
  ids.forEach(wear);
  player.health=100;player.stamina=100;player.footing=100;
};
const mixedHit=(options={})=>{
  const target=makeStatusTarget();
  const packet=hit({attacker:player,...options},target,player.x,player.y);
  const damage=packet.amount*P.combatDamageMultiplier(packet.options); // Same downstream purchased-perk stage used by game.js.
  const result=realHitResources(damage,packet.options);
  result.footing*=P.footingDamageMultiplier(packet.options);
  return {packet,target,...result};
};
// Check each advertised percentage against the real equipment channel with no purchased ranks.
const numericChannels = [
  ['harlyaoReachShard', [['perk:increaseAoe',1.20]]],
  ['harlyaoStridingBone', [['perk:increaseLungeDistance',1.24]]],
  ['harlyaoTopplingKnuckle', [['perk:increaseFootingDamage',1.20]]],
  ['harlyaoRootedAnklet', [['perk:increaseFootingResistance',.84]]],
  ['harlyaoQuickFang', [['perk:empowerQuickAttacks',1.24]]],
  ['harlyaoCrushingWeight', [['perk:empowerHeavyAttacks',1.24]]],
  ['harlyaoWardingPlate', [['perk:empowerDefensiveAttacks',1.24]]],
  ['harlyaoTirelessBead', [['perk:reduceStaminaUse',.84]]],
  ['harlyaoAfflictionCenser', [['perk:empowerDamageEffects',1.24],['perk:empowerControlEffects',1.24]]],
  ['harlyaoHexSigil', [['perk:empowerOffensiveDebuffs',1.24],['perk:empowerDefensiveDebuffs',1.24]]],
  ['harlyaoBloodPact', [['perk:empowerRawDamage',1.32],['maxHealth',.80]]],
  ['harlyaoWarCrown', [['perk:empowerRawDamage',1.16],['perk:increaseFootingDamage',1.10],['perk:increaseHealth',1.08],['perk:increaseStamina',1.08]]],
]; // Independent expected values from the new player-facing descriptions.
for (const [id, channels] of numericChannels) {
  mixedBuild([id]);
  for (const [channel, expected] of channels) {
    close(T.statMultiplier(player,channel),expected,id+' individual '+channel);
    close(T.combinedStatMultiplier(player,[channel]),expected,id+' grouped '+channel);
  }
  if (id === 'harlyaoWarCrown') {
    close(T.combinedStatMultiplier(player,['perk:empowerRawDamage','perk:increaseFootingDamage']),1.26,'Crown actual combined Footing bonus');
  }
  mixedBuild([]);
  for (const [channel] of channels) close(T.statMultiplier(player,channel),1,id+' unequip '+channel);
}
mixedBuild(['harlyaoWarCrown','iconNaoung'],{increaseHealth:2,increaseStamina:2});
close(R.getEffectiveMax(player,'health'),100*1.16*1.33,'Crown Health +8% and Icon +25% add before purchased +16%');
close(R.getEffectiveMax(player,'stamina'),100*1.16*1.08,'Crown Stamina rank is a separate equipment factor');
close(P.rank('combat','increaseHealth'),3,'effective rank display retains the equipment rank');
close(P.purchasedRank('combat','increaseHealth'),2,'equipment never spends purchased points');
close(R.getEffectiveMax(enemy,'health'),120,'NPC capacity never inherits equipment perk ranks');
mixedBuild(['glassFang','harlyaoBloodPact','harlyaoQuickFang'],{empowerRawDamage:2,empowerQuickAttacks:1,increaseFootingDamage:1});
let mixed=mixedHit({category:'quickAttack'});
close(mixed.health,10*1.16*1.08*1.96,'Glass Fang +40%, Blood Pact +32%, Quick Fang +24% add');
close(mixed.footing,10*1.16*1.08*1.56*1.1,'raw and category gear ranks affect Footing without leaking Health-only bonuses');
close(P.combatDamageMultiplier({category:'quickAttack'}),1.16*1.08*1.56,'unwrapped player hit receives additive perk trinkets once');
close(P.combatDamageMultiplier({category:'quickAttack'},()=>2),1.16*1.16,'explicit NPC rank reader is independent of player gear');
mixedBuild(['harlyaoWarCrown','brawlersRing'],{increaseFootingDamage:2});
mixed=mixedHit();
close(mixed.health,11.6,'Crown raw perk increases Health once');
close(mixed.footing,10*1.2*1.56,'Crown raw +16%, Footing rank +10%, Ring +30% add');
close(P.combatDamageMultiplier({})*P.footingDamageMultiplier({}),1.2*1.26,'unwrapped Health-derived Footing gets the same additive gear-rank total');
mixedBuild(['harlyaoTirelessBead','fightersBelt'],{reduceStaminaUse:2});
close(R.playerStaminaCostMultiplier(player,['attackStaminaCost']),.84*.69,'Tireless -16% and Fighter -15% add before purchased cost reduction');
R.spendStamina(player,10,'swing',{actionKind:'combatCombo'});
close(player.stamina,94.2,'actual mixed Stamina expenditure rounds normally');
mixedBuild(['harlyaoRootedAnklet','unstableBalance'],{increaseFootingResistance:2});
R.spendFooting(player,10);
close(player.footing,90.8,'incoming Footing drawback +25% offsets equipment resistance -16%');
mixedBuild(['harlyaoAfflictionCenser','venomousBlood'],{empowerDamageEffects:2});
mixed=mixedHit({attackPower:10,afflictionBonuses:{bleedingHealth:.5}});
R.applyDamage(mixed.target,mixed.health,mixed.packet.options);
close(R.getAffliction(mixed.target,'bleedingHealth'),11.4,'Venomous +60%, Censer +24% add before purchased +24%');
const directContact = makeStatusTarget(); // Basic mastery contact does not pass through the damage wrapper.
R.applyAttackAfflictions(directContact,{attacker:player,attackPower:10,afflictionBonuses:{bleedingHealth:.5},unscaledWeaponAfflictions:true});
close(R.getAffliction(directContact,'bleedingHealth'),11.4,'basic mastery grants use the same aggregated trinket and purchased perk as ordinary hits');
const savedDocument = w.document; delete w.document; load('docs/js/inventory-character-effects.js'); w.document = savedDocument;
const finalStats = () => w.InventoryCharacterEffects.__test.composeSnapshot().final;
close(finalStats().outgoingDamageAfflictionMul,1.84*1.24,'Gear shows the live damage-family multiplier');
close(finalStats().damageAfflictionMul,1.4,'Gear shows the Venomous Blood incoming drawback');
mixedBuild(['bloodrush']);
close(finalStats().attackSpeedMul,T.combatMultiplier('attackSpeed'),'Gear attack speed includes Bloodrush');
close(finalStats().attackStaminaCostMul,R.playerStaminaCostMultiplier(player,['attackStaminaCost']),'Gear attack cost includes Bloodrush');
mixedBuild(['glassFang','brawlersRing']);
close(finalStats().damageDealtMul,T.combatMultiplier('outgoingHealthDamage'),'Gear displays live outgoing Health modifier');
close(finalStats().damageTakenMul,T.combatMultiplier('incomingHealthDamage'),'Gear displays live incoming Health modifier');
close(finalStats().footingDamageMul,T.combatMultiplier('outgoingFootingDamage'),'Gear displays independent Footing modifier');

mixedBuild(['harlyaoBloodPact','harlyaoCrushingWeight','harlyaoWardingPlate']);
mixed=mixedHit({heavy:true,category:'defensiveHold'});
close(mixed.health,18,'raw +32%, heavy +24%, defensive +24% share one equipment budget');
close(mixed.footing,18,'overlapping attack categories affect Footing once');
mixedBuild(['harlyaoReachShard','harlyaoStridingBone','harlyaoStridingBone'],{increaseAoe:2,increaseLungeDistance:2});
load('docs/js/combat/combat-progression.js');
const geometry=w.CombatProgression.getEffects('sword','swingCombo').stats;
close(geometry.coneWidthMul,1.2*1.2-1,'purchased and equipment AoE multipliers remain distinct');
close(geometry.lungeMul,1.24*1.48-1,'two Striding Bones add and multiply with purchased lunge');
mixedBuild(['harlyaoHexSigil']);
close(T.combinedStatMultiplier(player,['perk:empowerOffensiveDebuffs']),1.24,'Hex Sigil offensive rank channel');
close(T.combinedStatMultiplier(player,['perk:empowerDefensiveDebuffs']),1.24,'Hex Sigil defensive rank channel');
// Expanded Attunement must add all ranks before the final equipment floor.
// The synthetic expanded budget requires both earned and possible hearts; normal game content still has three.
w.LichHeartSystem={HEARTS:Object.fromEntries(Array.from({length:20},(_,i)=>['testHeart'+i,{}])),count:()=>20};
assert.equal(T.capacity(),28);
assert.equal(T.maximumCapacity(),28);
mixedBuild([...Array(6).fill('harlyaoTirelessBead'),'bloodrush'],{reduceStaminaUse:5});
close(T.combinedStatMultiplier(player,['perk:reduceStaminaUse']),.1,'equipment safety floor applies after six -16% discounts');
close(R.playerStaminaCostMultiplier(player,['attackStaminaCost']),.6*.39,'+35% Bloodrush tax offsets the full -96% equipment discount before the floor');
mixedBuild([...Array(6).fill('harlyaoRootedAnklet'),'unstableBalance'],{increaseFootingResistance:5});
close(T.combinedStatMultiplier(player,['incomingFootingDamage','perk:increaseFootingResistance']),.29,'Footing drawback offsets the full expanded equipment discount');
mixedBuild([]);
delete w.LichHeartSystem;
close(R.getEffectiveMax(player,'health'),100,'unequipping resets mixed build without altering base stats');
console.log('14 double-edged combat trinkets and mixed purchased/perk-trinket builds passed');
