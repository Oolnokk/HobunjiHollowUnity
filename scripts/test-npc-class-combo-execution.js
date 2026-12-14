'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict');
function run(read,assert) {
  const window={},pending=[],hits=[],payments=[],outcomes=[];
  let connected=true,rejected=false,now=1000,receiptDistance=null,ambiguousBlock=false;
  const victim={health:1000,x:100,y:0,areaId:'test'},player=victim;
  const step={damageMul:1,knockbackMul:1,rangeMul:1,halfConeDeg:30,lungeMul:1,windupS:.2,strikeS:.1,holdS:.1,returnS:.1,anim:'sweep',dirSign:1};
  window.Combat={comboData:{swingCombo:[step,step,{...step,heavy:true}],RANGE_SCALE:1,LUNGE_SCALE:1,NPC_COST_MUL:.5},deps:{player},
    beginStagedAction(opts){const action={...opts,phase:'windup',cancel(){this.cancelled=true;this.phase='done';this.onCancel?.(this);}};pending.push(action);return action;},
    isStaggered:()=>false,meleeHit:()=>connected,meleeAimSolution:()=>({pitch:0}),abilities:{register(){}}};
  window.ResourceSystem={spendStamina(actor,amount){payments.push(amount);},afflictionBonusesForTag:()=>({bleedingHealth:2}),
    createAttackOutcome:actor=>({actor,contact:false}),finishAttackOutcome(outcome,cancel){outcomes.push({contact:outcome.contact,cancel});}};
  window.AudioSystem={playWeaponHitSfx(){}};
  for(const path of ['combo-maneuvers.js','combat-flurry.js','combat-bandit.js'])new Function('window','performance',read('docs/js/combat/'+path))(window,{now:()=>now});
  const comboSource=read('docs/js/combat/combat-combo.js');
  const receiptStart=comboSource.indexOf('  function landedKnockbackDistance('),receiptEnd=comboSource.indexOf('  const STANDARD_IMPACTS',receiptStart);
  window.Combat.comboData.landedKnockbackDistance=new Function(comboSource.slice(receiptStart,receiptEnd)+'return landedKnockbackDistance;')();
  const B=window.BanditCombat,loadout={tap1:'swingCombo',comboManeuvers:['comboRapidOpener','comboWhirl','comboFinalBarrage']};
  const def={banditAbilityLoadout:loadout,weaponKey:'hatchet',attackDamage:20,attackRangePx:100,attackStaminaCost:10,attackCooldownS:1,attackTag:'sharp',weaponShapeStats:{power:1,speed:1,range:1}};
  const c={def,health:100,stamina:100,banditRank:'lieutenant',x:0,y:0,areaId:'test',state:'chase',_banditComboIndex:0};
  const banditDeps={player,TILE:64,HOSTILE_BITE_KNOCKBACK_PX_S:100,TOOL_ITEM_DEFS:{hatchet:{animStyle:'sweep'}},JUMP_BACK_DUR_S:.4,clamp:(n,a,b)=>Math.max(a,Math.min(b,n)),damagePlayer(d,x,y,k,o){if(ambiguousBlock)return undefined;if(rejected)return false;hits.push({d,k,o});if(receiptDistance!==null)victim._knockbackCollisionImpact={intendedPx:receiptDistance};if(c._banditAction?.data?.attackOutcome)c._banditAction.data.attackOutcome.contact=true;return true;}};
  B.init(banditDeps);
  function tick(){const stage=pending.shift();assert.ok(stage);stage.onStrike(stage);if(!stage.cancelled){stage.phase='done';stage.onComplete(stage);}return stage;}
  assert.equal(B.fireComboStep(c,def,loadout,victim),true);
  assert.equal(payments.length,1);assert.equal(payments[0],5*1.15);assert.equal(c._banditComboIndex,1);
  const first=tick();assert.equal(first.data.retainAttackTurn,true);assert.equal(c._banditSwingDirSign,-1);assert.equal(pending.length,1);
  connected=false;tick();assert.equal(outcomes.length,1);assert.equal(outcomes[0].contact,true);assert.equal(c._banditComboLandCount,1);
  connected=true;B.fireComboStep(c,def,loadout,victim);tick();assert.equal(c._banditComboIndex,2);
  assert.equal(hits.length,2);assert.equal(payments.length,2);
  B.fireComboStep(c,def,loadout,victim);tick();tick();tick();
  assert.equal(hits.length,5);assert.equal(payments.length,3);
  assert.equal(hits.slice(-3).filter(x=>x.o.comboFinisher).length,1);
  assert.equal(hits.slice(-3).filter(x=>x.o.perkHeavy).length,1,'only the actual last physical hit receives the heavy perk');
  assert.equal(hits.slice(-3).reduce((s,x)=>s+x.d,0),25);
  assert.equal(hits.slice(-3).reduce((s,x)=>s+x.o.afflictionBonuses.bleedingHealth,0),2);
  assert.equal(c._banditComboIndex,0);
  B.fireComboStep(c,def,loadout,victim);tick();c.prone=true;tick();assert.equal(pending.length,0);assert.equal(c._banditComboIndex,0);
  c.prone=false;rejected=true;B.fireComboStep(c,def,loadout,victim);tick();tick();assert.equal(c._banditComboIndex,0);
  rejected=false;const before=hits.length,paidBefore=payments.length;
  assert.equal(B.fireFlurry(c,def,victim),true);assert.equal(payments.length,paidBefore,'no payment for preparation');
  const prep=tick();assert.equal(prep.data.deferredAttackOutcome,true,'preparation must not publish a miss');tick();tick();tick();
  assert.equal(payments.length-paidBefore,3);assert.equal(hits.length-before,3);
  const f=window.Combat.flurryData;
  assert.deepEqual(payments.slice(-3),[f.COST_BASE,f.COST_BASE+f.COST_PER_STRIKE,f.COST_BASE+2*f.COST_PER_STRIKE]);
  assert(hits.slice(-3).every(x=>x.o.heavy&&x.o.enchantmentSlot==='hold1'));
  assert(hits.at(-1).d>hits.at(-2).d&&hits.at(-2).d>hits.at(-3).d);
  assert.equal(c._banditAction,null);assert.ok(c._banditHold1CdT>0);
  c.stamina=0;assert.equal(B.fireFlurry(c,def,victim),false);
  // Same-target NPC pursuit consumes one real displacement receipt and expires without recompiling the profile.
  c.stamina=100;c._banditHold1CdT=0;receiptDistance=90;B.cancelLunge(c);B.fireComboStep(c,def,loadout,victim);tick();tick();
  assert.ok(Math.abs(c._banditComboPursuit.px-(64*.9+90))<1e-8,'NPC opener funds the same one-use pursuit rule');
  const boosted=B.engagementReachPx(c,def,loadout,victim);now+=1801;
  const expired=B.engagementReachPx(c,def,loadout,victim);assert.ok(boosted>expired,'compiled NPC reach includes the unexpired per-actor pursuit');
  B.cancelLunge(c);B.fireComboStep(c,def,loadout,victim);tick();assert.equal(c._banditComboPursuit.px,90,'expired opener distance cannot reappear');
  B.cancelLunge(c);B.fireComboStep(c,def,loadout,victim);tick();tick();tick();assert.equal(c._banditComboPursuit,null,'finisher clears NPC pursuit');
  c.stamina=100;B.cancelLunge(c);ambiguousBlock=true;B.fireComboStep(c,def,loadout,victim);tick();tick();assert.equal(c._banditComboIndex,0,'legacy undefined block is not a landed setup');assert.equal(c._banditComboPursuit,null);ambiguousBlock=false;
  // Count geometry reads and prove tuning/loadout changes invalidate the compiled profile.
  let rangeReads=0;Object.defineProperty(step,'rangeMul',{get(){rangeReads++;return 1;}});
  loadout.hold1='acceleratingFlurry';c.stamina=100;c._banditHold1CdT=0;
  B.invalidateReachCache();const ready=B.engagementReachPx(c,def,loadout,victim);
  const reads=rangeReads;for(let i=0;i<100;i++)assert.equal(B.engagementReachPx(c,def,loadout,victim),ready);
  assert.equal(rangeReads,reads,'100 repeated approach decisions do not recompile combo geometry');
  c._banditHold1CdT=10;const cooling=B.engagementReachPx(c,def,loadout,victim);
  assert.ok(cooling>=ready,'unavailable Flurry cannot restrict combo approach');
  c._banditHold1CdT=0;c.stamina=0;assert.equal(B.engagementReachPx(c,def,loadout,victim),cooling,'unaffordable Flurry cannot restrict combo approach');
  window.Combat.applyFlurryConfig({LUNGE_TILE_MUL:0.01});
  c.stamina=100;assert.ok(B.engagementReachPx(c,def,loadout,victim)<=ready,'live tuning invalidates held reach');
  assert.ok(rangeReads>reads,'config changes invalidate the compiled profile');
  const oldReads=rangeReads;loadout.comboManeuvers[0]='comboAdvancingStrike';B.engagementReachPx(c,def,loadout,victim);
  assert.ok(rangeReads>oldReads,'changing an equipped maneuver invalidates its cached geometry');
  // With real live tuning, an NPC combo retains its distance but both physical and staged clocks expand equally.
  function measureBurst(scale){
    banditDeps.combatBurstSpeedScale=scale;
    B.init(banditDeps);
    victim.x=180;
    const actor={...c,def,health:100,stamina:100,x:0,y:0,_banditComboIndex:0,_banditLunging:false,_banditAction:null,_banditComboPursuit:null,_banditComboOpenerPx:0};
    assert.equal(B.fireComboStep(actor,def,loadout,victim),true);
    const action=pending.shift();assert.ok(action);
    const result={distance:actor._banditLungeDistancePx,duration:actor._banditLungeDur,staged:action.windupS+action.strikeS};
    action.cancel();B.cancelLunge(actor);return result;
  }
  const normal=measureBurst(1),slow=measureBurst(.75);
  assert(normal.distance>0&&normal.duration>0);
  assert.equal(slow.distance,normal.distance);
  assert(Math.abs(slow.duration-normal.duration/.75)<1e-8);
  assert(Math.abs(slow.staged-slow.duration)<1e-8);
}
run(path=>fs.readFileSync(path,'utf8'),assert);
console.log('NPC class combo execution: payment, sequence, finisher, split effects, cancellation and rejection OK');
