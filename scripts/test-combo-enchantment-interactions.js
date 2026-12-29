'use strict';
const fs = require('node:fs'), assert = require('node:assert/strict');
// Execute production combat, enchantment and resource owners; stub only browser-facing adapters.
function run(read, assert) {
  function fixture() {
    let now=1000, roll=.99, rolls=0, hittable=true, choices=['comboStandardOpener','comboWhirl','comboStandardFinisher'];
    const pending=[], hits=[], toasts=[], knocked=[], abilities={}, gear={weaponEnchantments:{}};
    const doc={getElementById:()=>null,querySelector:()=>null,addEventListener(){}};
    const w={document:doc,performance:{now:()=>now},CustomEvent:class{},GameRandom:{random:()=>roll},addEventListener(){},dispatchEvent(){}};
    w.window=w;w.globalThis=w;
    const player={health:100,maxHealth:100,stamina:100,maxStamina:100,footing:100,maxFooting:100,x:0,y:0,angle:0,areaId:'arena'};
    const hostiles=[];
    w.Combat={abilities:{register:(id,def)=>abilities[id]=def,get:id=>abilities[id]},loadout:{SLOT_IDS:['tap1','tap2','hold1','hold2'],get:()=>({tap1:'swingCombo'}),getSlot:()=> 'swingCombo',getComboManeuvers:()=>choices},
      isStaggered:()=>false,playerMeleeThreat:()=>({}),meleeHit:()=>hittable,
      beginStagedAction(o){const a={...o,totalS:o.windupS+o.strikeS+o.recoverS,phase:'windup',cancel(){if(this.cancelled)return;this.cancelled=true;this.phase='done';this.onCancel?.(this)}};pending.push(a);return a;},
      deps:{player,TILE:64,hostileObjects:hostiles,companionObjects:[],currentWeaponKey:()=> 'w',currentWeaponDamageType:()=> 'sharp',getCurrentArea:()=> 'arena',getHeldMode:()=> 'tool',getActiveTool:()=> 'weapon',
        getGearInventory:()=>gear,weaponAbility:()=>({damage:20,rangePx:100,knockbackPxS:400}),triggerWeaponHoldVisual(...args) { return this.triggerWeaponSwingVisual(...args); }, triggerWeaponSwingVisual(){},beginCombatLunge(){return true},
        damageCreature(t,d,x,y,k,o){hits.push({t,d,k,o});return w.ResourceSystem.applyDamage(t,d,o);},awardWeaponMasteryXp(){},showToast(msg){toasts.push(msg);},
        inCone:(x,y,a,tx,ty,range,half)=>Math.hypot(tx-x,ty-y)<=range&&Math.abs(Math.atan2(ty-y,tx-x)-a)<=half,applyKnockback(t){knocked.push(t);}}};
    w.CombatProgression={getEffects:()=>({stats:{},afflictions:{}})};
    require('./support/instant-attack-commit')(w);
    for(const name of ['resource-system','combat-attack-events','combat-enchantments','fey-illusions','fey-hyped-attacks','combo-maneuvers','attack-pose-templates','combat-combo'])
      new Function('window','globalThis','document','performance','CustomEvent','console',read('docs/js/combat/'+name+'.js'))(w,w,doc,w.performance,w.CustomEvent,console);
    const R=w.ResourceSystem,E=w.EnchantmentSystem,A=w.CombatAttackEvents;
    const core=read('docs/js/combat/combat-core.js'),start=core.indexOf('  RS.addAffliction = function drunkenAwareAddAffliction'),end=core.indexOf('  RS.removeAffliction =',start);
    assert.ok(start>=0&&end>start,'legacy wrapper seam exists');
    new Function('RS','original','DRUNK_FOOTING_ID','DRUNK_HEALTH_ID','addDrunk',core.slice(start,end))(R,{addAffliction:R.addAffliction.bind(R)},'drunkenFooting','drunkenHealth',()=>0);
    w.GameRandom.random=()=>{rolls++;return roll;};R.initEntity(player);
    function actor(extra={}){const a={health:500,maxHealth:500,stamina:100,maxStamina:100,footing:100,maxFooting:100,x:35,y:0,areaId:'arena',def:{label:'target'},...extra};R.initEntity(a);return a;}
    function equip(base,flourishes={}){E.load({w:{base,flourishes}});}
    function impact(t,share=1,count=1,ledger=null,receipt=null,finisher=false){
      const ctx=A.prepare({attacker:player,weaponKey:'w',abilityId:'swingCombo',attackCategory:'combo',comboFinisher:finisher,rangePx:100,halfConeRad:.35,knockbackPxS:100,metadata:{comboImpactCount:count,comboEffectScale:share,comboEffectLedger:ledger,comboIgnitionReceipt:receipt,attackAngle:0}});
      A.hit(ctx,{target:t,actualDamage:10*share});return ctx;
    }
    function tick(hit=true){const a=pending.shift();assert.ok(a,'expected staged impact');hittable=hit;now+=200;
      // Like combat-core, step the windup through any approach so a late chase can launch before impact.
      if(a.approach){for(let i=1;i<=30;i++){a.t=a.approach.atS*i/30;a.approach.tick(a,a.approach.atS/30);}assert.ok(a.approach.ready(a),'approach resolves before impact');}
      const fire=()=>a.onStrike?.(a);if(a.data?.attackOutcome)R.withAttackOutcome(a.data.attackOutcome,fire);else R.resolveTrackedStrike(player,fire,()=>a.cancelled);
      if(a.attackContext?.causedAttackerProne)E.finishLivingGustImpact(a.attackContext);
      if(!a.cancelled){a.phase='done';a.onComplete?.(a);}return a;}
    return {w,R,E,A,gear,player,hostiles,pending,hits,toasts,knocked,abilities,actor,equip,impact,tick,setRoll(v){roll=v;},resetRolls(){rolls=0;},rolls:()=>rolls,setChoices(v){choices=v;}};
  }
  let z=fixture(),{R,E}=z;
  z.equip(['burning','frostbitten']);
  const first=E.stateFor('w');
  for(let i=0;i<1000;i++){assert.strictEqual(E.stateFor('w'),first,'unchanged reads retain identity');assert.equal(E.getWeaponImmundanity('w'),0);}
  E.setFlourish('w','tap1','moralized');assert.equal(E.getWeaponImmundanity('w'),1,'authored mutation invalidates compiled power');
  z.gear.weaponEnchantments.w={base:['livingGust'],flourishes:{}};assert.notStrictEqual(E.stateFor('w'),first);assert.equal(E.getWeaponImmundanity('w'),1,'replacement records normalize once');
  z.equip(['burning','frostbitten']);
  const one=z.actor(),three=z.actor(),ledger=new WeakMap();
  z.impact(one);for(const share of [.25,.25,.5])z.impact(three,share,3,ledger,{});
  for(const id of ['burningHealth','frostbittenStamina'])assert.equal(R.getAffliction(three,id),R.getAffliction(one,id),'split '+id+' conserves budget through legacy wrapper');
  z.equip(['livingFlame']);R.addAffliction(z.player,'kindlingHealth',1);z.setRoll(.08);z.impact(z.actor());
  assert.equal(R.getAffliction(z.player,'kindlingHealth'),0,'ordinary ignition still triggers at .08');
  z.setRoll(.99);R.addAffliction(z.player,'kindlingHealth',1);z.setRoll(.08);z.resetRolls();
  const flameLedger=new WeakMap(),receipt={};for(const share of [.25,.25,.5])z.impact(z.actor(),share,3,flameLedger,receipt);
  assert.ok(R.getAffliction(z.player,'kindlingHealth')>0,'fractional hazards never run three full 12% rolls');assert.equal(z.rolls(),3);
  z.setRoll(0);const oneReceipt={},oneLedger=new WeakMap();z.resetRolls();for(const share of [.25,.25,.5])z.impact(z.actor(),share,3,oneLedger,oneReceipt);
  assert.equal(oneReceipt.ignited,true);assert.equal(z.rolls(),1,'successful ignition cannot repeat in the same paid slot');
  z.equip(['livingGust']);const hidden=z.actor({_denHidden:true,x:50,y:25}),immune=z.actor({invulnUntil:999999,x:50,y:25}),eligible=z.actor({x:50,y:25});z.hostiles.push(hidden,immune,eligible);
  const gust=z.A.prepare({attacker:z.player,weaponKey:'w',abilityId:'swingCombo',rangePx:100,halfConeRad:.35,knockbackPxS:100,metadata:{attackAngle:0}});
  assert.equal(E.applyPeripheralGust(gust,new Set()),1);assert.strictEqual(z.knocked[0],eligible);
  z=fixture();z.equip(['burning'],{tap1:'feyEchoedPulse'});const victim=z.actor();z.hostiles.push(victim);
  const primary=z.impact(victim,1,1,null,null,true),before=z.R.getAffliction(z.player,'echoedStamina'),burn=z.R.getAffliction(victim,'burningHealth');
  z.E.applyHypedEchoHit(primary,victim,1,.16);
  assert.ok(before>0,'primary qualifying finisher grants Hyped');assert.ok(z.R.getAffliction(z.player,'echoedStamina')>before&&z.R.getAffliction(z.player,'echoedStamina')<before*1.5,'the second strike grants only its share of the Flourish');
  assert.ok(z.R.getAffliction(victim,'burningHealth')>burn,'echo reuses scaled ordinary Base enchantment');
  z=fixture();z.equip(['burning'],{tap1:'feyEchoedPulse'});
  const npc=z.actor({_banditCaptainArmament:{key:'w'}}),victimNpc=z.actor({isBandit:true});
  const captainSrc=read('docs/js/bandit-captain-armaments.js'),captainStart=captainSrc.indexOf('  function emitHit('),captainEnd=captainSrc.indexOf('  function tick(',captainStart);
  z.w.BanditCaptainArmaments={emitHit:new Function('window',captainSrc.slice(captainStart,captainEnd)+'return emitHit;')(z.w)};
  const banditSrc=read('docs/js/combat/combat-bandit.js'),banditStart=banditSrc.indexOf('  function damageBanditCombatTarget('),banditEnd=banditSrc.indexOf('  // Mirrors combat-quickattacks.js',banditStart);
  let rejectNpc=false;
  const npcDamage=new Function('window','deps',banditSrc.slice(banditStart,banditEnd)+'return damageBanditCombatTarget;')(z.w,{damageCreature:(target,amount,x,y,k,opts)=>rejectNpc?false:z.R.applyDamage(target,amount,opts)});
  npc._feyHypedNpcSequence={ratio:.16,share:.58,echo:false,echoHits:0,firstHits:new Map()};
  const npcOptions={enchantmentSlot:'tap1',comboFinisher:true,perkHeavy:true};
  npcDamage(npc,victimNpc,20,0,0,100,npcOptions);
  const npcGrant=z.R.getAffliction(npc,'echoedStamina'),npcBurn=z.R.getAffliction(victimNpc,'burningHealth');
  assert.ok(npcGrant>0,'NPC primary finisher grants its own Flourish');
  npc._feyHypedNpcSequence.echo=true;npcDamage(npc,victimNpc,20,0,0,100,npcOptions);
  assert.ok(Math.abs(z.R.getAffliction(npc,'echoedStamina')-npcGrant*2)<=.101,'each NPC strike grants the same share of the Flourish');
  const echoBurn=z.R.getAffliction(victimNpc,'burningHealth');assert.ok(Math.abs(echoBurn-npcBurn*2)<=.101,'each NPC strike applies the same split share of Base buildup');
  rejectNpc=true;npcDamage(npc,victimNpc,20,0,0,100,npcOptions);assert.equal(z.R.getAffliction(victimNpc,'burningHealth'),echoBurn,'rejected NPC contacts cannot proc Base effects');
  z=fixture();const target=z.actor();z.hostiles.push(target);
  const echoLunges=[];let echoHitConfirms=0;
  z.w.Combat.deps.beginCombatLunge=(...args)=>{echoLunges.push(args);return true;};
  z.w.PlayerLunge={confirmEnemyHit(){echoHitConfirms++;}};
  z.R.addEnhancedResource(z.player,'hypedStamina',40);z.abilities.swingCombo.onTap();
  z.pending[0].totalS=z.pending[0].windupS+.2; // Model a real visual recovery after the impact.
  z.tick(false);
  assert.equal(z.pending.length,1,'paid primary schedules exactly one echo');
  const primaryLunges=echoLunges.length,echoLead=z.pending[0].windupS;
  z.tick(true);
  assert.equal(echoLunges.length,primaryLunges+1,'echo launches its own late chase');
  assert.ok(echoLunges.at(-1)[1]>0&&echoLunges.at(-1)[1]<=echoLead/3+1e-9,'combo echo movement is a short burst that fits before impact');assert.equal(echoHitConfirms,1,'real echo hit can fund the next aerial lunge');
  assert.equal(z.hits.length,1);assert.equal(z.hits[0].o.feyHypedReplay,true);assert.ok(!z.R.hasRecentAttackMiss(z.player),'echo contact belongs to original paid outcome');
  assert.ok(z.toasts.at(-1).includes('hit'),'echo-only success appears in final feedback');
  z.R.removeAffliction(z.player,'hypedStamina',1000);z.abilities.swingCombo.onTap();z.tick(true);z.abilities.swingCombo.onTap();z.tick(true);
  assert.equal(z.hits.at(-1).o.specialComboFinisher,true,'echo-only opener qualifies subsequent same-target finisher');assert.equal(z.hits.filter(h=>h.o.appliesDeathMark).length,1);
  z=fixture();z.setChoices(['comboRapidOpener','comboWhirl','comboStandardFinisher']);z.hostiles.push(z.actor());
  z.R.addEnhancedResource(z.player,'hypedStamina',80);z.abilities.swingCombo.onTap();
  let stages=0;while(z.pending.length&&stages<20){z.tick(true);stages++;}
  assert.ok(stages>=4&&stages%2===0,'a multi-strike maneuver doubles every strike: '+stages);
  assert.equal(z.hits.length,stages,'each of the doubled strikes hits');
  assert.equal(z.hits.filter(h=>h.o.feyHypedReplay).length,stages/2);
  z=fixture();z.equip(['livingGust']);z.setChoices(['comboRapidOpener','comboWhirl','comboStandardFinisher']);const foe=z.actor();z.hostiles.push(foe);
  z.player.footing=1;let current=null,proneCalls=0;z.w.HobunjiKnockdown={enter(actor){proneCalls++;actor.prone=true;current?.cancel();return true;}};
  z.abilities.swingCombo.onTap();current=z.pending[0];z.tick(true);
  assert.equal(proneCalls,1,'Living Gust completes the boosted strike before prone');assert.equal(z.hits.length,1);assert.equal(z.pending.length,0,'self-topple cancels remaining impacts');assert.equal(z.player.footing,0);
}
run(path=>fs.readFileSync(path,'utf8'),assert);
console.log('combo enchantments: cache, fractional grants, ignition, echoes and Living Gust cancellation passed');
