'use strict';
const fs=require('node:fs');
const vm=require('node:vm');
const assert=require('node:assert/strict');
(function runChecks(load, assert) {
  function fixture(custom=true) {
    const w={}, pending=[], visuals=[], hits=[], lunges=[], payments=[], xp=[], sounds=[]; // Observable effects of the real combat executor.
    let time=1000, weapon='hatchet', area='farm', reject=false, hittable=true, heldMode='tool', tool='weapon', downed=false, receiptDistance=null; // Optional physics receipt, supplied only by pursuit tests.
    const bleedouts=[]; // Capture admitted special-finisher consumption separately from raw hit damage.
    const target={x:2,y:3,health:500,areaId:area,def:{label:'target'}};
    const player={angle:0,x:0,y:0,health:100};
    const abilities={};
    w.PlayerDowned={isDowned:()=>downed};
    w.Combat={
      abilities:{register(id,def){abilities[id]=def;}}, isStaggered:()=>false,
      loadout:{getComboManeuvers:()=>custom?['comboRapidOpener','comboWhirl','comboFinalBarrage']:w.ComboManeuvers.defaults},
      beginStagedAction(opts){
        const action={...opts,phase:'windup',cancel(){this.cancelled=true;this.phase='done';this.onCancel?.(this);}};
        pending.push(action);return action;
      },
      playerMeleeThreat:()=>null,meleeHit:()=>hittable,
      deps:{player,TILE:64,hostileObjects:[target],currentWeaponKey:()=>weapon,getCurrentArea:()=>area,currentWeaponDamageType:()=> 'sharp',getHeldMode:()=>heldMode,getActiveTool:()=>tool,
        weaponAbility:()=>({damage:20,rangePx:100,knockbackPxS:400}),
        triggerWeaponHoldVisual(...args) { return this.triggerWeaponSwingVisual(...args); }, triggerWeaponSwingVisual(d,o){visuals.push({d,o});},
        beginCombatLunge(d,t,s,g){lunges.push({d,t,g});return true;},
        damageCreature(t,d,x,y,k,o){if(reject)return false;if(activeOutcome)activeOutcome.contact=true;hits.push({d,k,o});t.health-=d;if(receiptDistance!==null)t._knockbackCollisionImpact={intendedPx:typeof receiptDistance==='function'?receiptDistance(t):receiptDistance};return true;},
        awardWeaponMasteryXp(){xp.push(1);},playWeaponHitSfx(...args){sounds.push(args);},showToast(){}
      }
    };
    const outcomes=[]; // One committed maneuver records one contact/miss result, never an interior strike's miss.
    let activeOutcome=null;
    w.ResourceSystem={spendStamina(p,c){payments.push(c);},getExhaustionSpeed:()=>1,
      getAffliction:(actor,id)=>id==='bleedingHealth'?3:0,bleedOut:(actor,amount)=>{bleedouts.push(amount);actor.health-=amount;},
      createAttackOutcome:actor=>({actor,contact:false,finished:false}),
      withAttackOutcome(outcome,callback){activeOutcome=outcome;try{return callback();}finally{activeOutcome=null;}},
      finishAttackOutcome(outcome,cancelled){if(outcome.finished)return;outcome.finished=true;if(!cancelled)outcomes.push(!outcome.contact);}
    };
    w.CombatProgression={getEffects:(key,id)=>({afflictions:{bleedingHealth:2},stats:{},...(id.endsWith('Finisher')?{quickBonusInstantEffects:[{id:'bleedout',amount:12,power:1}]}:{})})};
    const events=[]; // Capture published effect budgets and Flourish receipts.
    w.CombatAttackEvents={prepare:input=>({...input,modifiers:{damage:1,affliction:1,footingDamage:1,knockback:1,lunge:1}}),scaleAfflictions:(map,mul)=>Object.fromEntries(Object.entries(map).map(([k,v])=>[k,v*mul])),hit:(ctx,patch)=>events.push({...ctx,...patch,metadata:{...ctx.metadata,...patch.metadata}})};
    const clock={now:()=>time}; // Shared deterministic clock, advanced to each authored impact.
    require('./support/instant-attack-commit')(w);
    for(const p of ['combo-maneuvers.js','attack-pose-templates.js','combat-combo.js'])load('docs/js/combat/'+p,w,clock);
    function resolve(){
      const a=pending.shift();assert(!!a,'missing staged action');
      time+=a.windupS*1000;if(a.data?.attackOutcome)w.ResourceSystem.withAttackOutcome(a.data.attackOutcome,()=>a.onStrike(a));else a.onStrike(a);
      if(!a.cancelled){a.phase='done';a.onComplete(a);}
      return a;
    }
    return {w,pending,visuals,hits,lunges,payments,xp,events,outcomes,bleedouts,sounds,target,abilities,resolve,setWeapon(v){weapon=v;},setArea(v){area=v;},setReject(v){reject=v;},setHittable(v){hittable=v;},setHeldMode(v){heldMode=v;},setTool(v){tool=v;},setDowned(v){downed=v;},hideTarget(){target._denHidden=true;},replacePlayer(){w.Combat.deps.player={...player};},advanceTime(ms){time+=ms;},setReceipt(v){receiptDistance=v;},addTarget(t){w.Combat.deps.hostileObjects.push(t);}};
  }
  // Combo owns one vault commitment across separately staged impacts and settles it on completion or cancellation.
  let x=fixture();
  const vaultToken={}, vaultFinished=[];
  x.w.BattleTactics={beginComboVault:()=>vaultToken,finishComboVault:(actor,token)=>vaultFinished.push(token)};
  x.abilities.swingCombo.onTap();
  assert(x.pending[0].data.vaultComboCommitment===vaultToken,'first impact carries the active vault commitment');
  x.resolve();
  assert(x.pending[0].data.vaultComboCommitment===vaultToken&&vaultFinished.length===0,'interior impact shares the commitment without settling it');
  x.resolve();assert(vaultFinished.length===1&&vaultFinished[0]===vaultToken,'final impact settles the dive once');
  x=fixture();x.w.BattleTactics={beginComboVault:()=>vaultToken,finishComboVault:(actor,token)=>vaultFinished.push(token)};
  x.abilities.swingCombo.onTap();x.pending[0].cancel();
  assert(vaultFinished.length===2,'interrupted slot settles the pending dive');
  x=fixture();
  x.abilities.swingCombo.onTap();assert(x.pending.length===1,'first stage begins');
  x.abilities.swingCombo.onTap();assert(x.pending.length===1,'input cannot interrupt a committed slot');
  x.resolve();assert(x.pending.length===1,'second impact follows');
  x.resolve();assert(x.pending.length===0&&x.hits.length===2&&x.payments.length===1&&x.xp.length===1,'double opener pays and awards once');
  assert(x.lunges[1].d>x.lunges[0].d,'progressive lunge');
  assert(x.visuals[0].o.dirSign===1&&x.visuals[1].o.dirSign===-1,'alternating impact mirrors');
  assert(x.hits[0].o.afflictionBonuses.bleedingHealth+x.hits[1].o.afflictionBonuses.bleedingHealth===2,'affliction budget conserved');
  x.abilities.swingCombo.onTap();x.resolve();assert(x.lunges[2].g.halfConeRad===Math.PI,'Whirl uses circular geometry');
  x.abilities.swingCombo.onTap();x.resolve();x.resolve();x.resolve();
  assert(x.hits.length===6&&x.payments.length===3&&x.xp.length===3,'three inputs, six impacts');
  assert(x.hits.slice(3).every(h=>h.o.specialComboFinisher),'finisher qualification uses landed targets across slots');
  assert(x.hits.slice(3).filter(h=>h.o.appliesDeathMark).length===1,'one heavy death mark');
  assert(x.events.slice(3).filter(event=>event.metadata.comboFlourishEligible).length===1,'one finisher Flourish receipt per target');
  assert(x.events.slice(3).reduce((sum,event)=>sum+event.metadata.comboEffectScale,0)===1,'fixed enchantments share one effect budget');
  assert(x.hits.slice(3).every(hit=>hit.o.footingDamageMultiplier===1),'split damage already scales Footing; no squared multiplier');
  assert(x.hits.slice(3).filter(h=>h.o.consumeHealthVulnerability).length===1&&x.hits[5].o.consumeHealthVulnerability,'only final impact consumes power-hit vulnerability');
  assert(x.bleedouts.length===1&&x.bleedouts[0]===3,'one accepted Bleedout capped by pre-hit existing Bleeding');
  x=fixture();x.abilities.swingCombo.onTap();x.resolve();x.resolve();x.abilities.swingCombo.onTap();x.resolve();
  x.setReject(true);x.abilities.swingCombo.onTap();x.resolve();x.resolve();x.resolve();
  assert(x.bleedouts.length===0,'rejected finisher cannot consume Bleeding');
  // A dodged or missed last impact cannot mint a Death Mark or a finisher Flourish.
  x=fixture();x.abilities.swingCombo.onTap();x.resolve();x.resolve();x.abilities.swingCombo.onTap();x.resolve();
  x.abilities.swingCombo.onTap();x.resolve();x.resolve();x.target.invulnUntil=Infinity;x.resolve();
  assert(x.hits.slice(3).length===2,'invulnerability on the final impact suppresses damage');
  assert(!x.hits.slice(3).some(h=>h.o.appliesDeathMark||h.o.consumeHealthVulnerability),'interior impacts cannot consume the final power hit');
  assert(!x.events.slice(3).some(event=>event.comboFinisher),'a missed physical finisher cannot publish a finisher Flourish');
  assert(x.bleedouts.length===1,'accepted interior special mastery still procs only once');
  x=fixture();x.hideTarget();x.abilities.swingCombo.onTap();x.resolve();x.resolve();
  assert(x.hits.length===0,'hidden den occupants cannot be struck');
  for(const cancel of [f=>f.setWeapon('other'),f=>f.setArea('other'),f=>f.setHeldMode('item'),f=>f.setTool('ranged'),f=>f.setDowned(true),f=>f.replacePlayer()]){
    x=fixture();x.abilities.swingCombo.onTap();x.resolve();cancel(x);x.resolve();
    assert(x.hits.length===1&&x.pending.length===0,'weapon/area change cancels remaining impacts');
  }
  x=fixture();x.abilities.swingCombo.onTap();x.resolve();x.pending.shift().cancel();
  x.abilities.swingCombo.onTap();x.resolve();x.resolve();assert(x.payments.length===2&&x.hits.length===3,'cancelled chain restarts at opener');
  x=fixture();x.setReject(true);x.abilities.swingCombo.onTap();x.resolve();x.resolve();assert(x.xp.length===0,'rejected damage never grants mastery');
  x.setReject(false);x.abilities.swingCombo.onTap();x.resolve();x.abilities.swingCombo.onTap();x.resolve();x.resolve();x.resolve();
  assert(x.hits.every(h=>!h.o.specialComboFinisher),'rejected opener does not seed qualification');
  x=fixture();x.abilities.swingCombo.onTap();x.resolve();
  assert(x.outcomes.length===0,'no premature whiff/contact publication');
  x.setHittable(false);x.resolve();
  assert(x.outcomes.length===1&&x.outcomes[0]===false,'a late miss cannot overwrite a connected opener');
  x=fixture();x.setHittable(false);x.abilities.swingCombo.onTap();x.resolve();x.resolve();
  assert(x.outcomes.length===1&&x.outcomes[0]===true,'only an entirely missed maneuver counts as a whiff');
  x=fixture();x.abilities.swingCombo.onTap();x.resolve();x.resolve();x.replacePlayer();x.abilities.swingCombo.onTap();
  assert(x.pending[0].data.comboStep===0,'replacement between completed slots resets the chain');
  x=fixture(false);x.abilities.swingCombo.onTap();
  assert(Math.abs(x.pending[0].windupS-.332)<1e-9,'legacy default impact time remains unchanged');
  x.resolve();assert(x.hits.length===1&&x.pending.length===0,'legacy default single strike');
  // Real authored swing/poke values must match the loaded attack-values data.
  const tuning=JSON.parse(fs.readFileSync('docs/config/combat/attack-values.json','utf8')).combo;
  for(const id of ['swingCombo','pokeCombo']){
    assert(x.w.Combat.comboData[id].every((step,i)=>step.knockbackMul===tuning[id][i].knockbackMul),'fallback/config knockback parity');
    assert(tuning[id][0].knockbackMul<=.1&&tuning[id][1].knockbackMul<=.15,'opening two slots retain their low base impulse');
  }
  assert(tuning.swingCombo[2].knockbackMul===2.4&&tuning.pokeCombo[2].knockbackMul===2.85,'full finishers remain unchanged');
  const near=(actual,expected,msg)=>assert(Math.abs(actual-expected)<1e-8,msg+': '+actual+' vs '+expected);
  x=fixture(false);x.setReceipt(180);x.abilities.swingCombo.onTap();x.resolve();
  near(x.w.Combat.comboData.lastPursuit.earnedPx,192+180,'opener grants authored lunge and real displacement');
  x.setReceipt(60);x.abilities.swingCombo.onTap();near(x.lunges.at(-1).d,96+192+180,'follow-up consumes one earned bonus');
  assert(x.lunges.at(-1).g.comboPursuitBasePx===192,'opener allowance stays separate');assert(x.lunges.at(-1).g.comboPursuitContacts.get(x.target)===180,'follow-up preserves individual receipt');x.resolve();
  x.abilities.swingCombo.onTap();near(x.lunges.at(-1).d,96+192+60,'finisher replaces rather than stacks prior bonus');x.resolve();
  x.abilities.swingCombo.onTap();near(x.lunges.at(-1).d,192,'finisher never funds another chain');
  x=fixture(false);x.w.Combat.loadout.getComboManeuvers=()=>[...x.w.ComboManeuvers.defaults.slice(0,2),'comboGroundbreaker'];
  x.setReceipt(180);x.abilities.swingCombo.onTap();x.resolve();
  x.setReceipt(240);x.abilities.swingCombo.onTap();x.resolve();
  x.abilities.swingCombo.onTap();
  near(x.lunges.at(-1).g.comboPursuitPx,192+240,'Groundbreaker receives the full separate landed follow-up credit');
  near(x.lunges.at(-1).d,96*.15+192+240,'minimal authored Groundbreaker lunge cannot multiply away earned distance');
  assert(x.lunges.at(-1).g.halfConeRad===Math.PI,'Groundbreaker retains circular hit geometry');
  x.resolve();
  x=fixture(false);x.setReceipt(180);x.abilities.swingCombo.onTap();x.resolve();x.advanceTime(1801);
  x.abilities.swingCombo.onTap();near(x.lunges.at(-1).d,192,'expired combo restarts unboosted');
  x=fixture(false);x.setReceipt(180);x.abilities.swingCombo.onTap();x.resolve();x.setHittable(false);
  x.abilities.swingCombo.onTap();x.resolve();x.abilities.swingCombo.onTap();near(x.lunges.at(-1).d,96,'miss consumes bonus without renewing it');
  x=fixture(false);x.target._knockbackCollisionImpact={intendedPx:9999};x.abilities.swingCombo.onTap();x.resolve();
  near(x.w.Combat.comboData.lastPursuit.earnedPx,192,'an old collision receipt cannot fund pursuit');
  x=fixture(false);x.setReject(true);x.setReceipt(180);x.abilities.swingCombo.onTap();x.resolve();x.abilities.swingCombo.onTap();
  near(x.lunges.at(-1).d,96,'rejected opener earns no pursuit');
  x=fixture();const second={...x.target,def:{label:'second'}};x.addTarget(second);
  x.setReceipt(t=>t===second?90:30);x.abilities.swingCombo.onTap();x.resolve();near(x.lunges.at(-1).d,192*.55+90,'interior hit receives only displacement');x.resolve();
  x.abilities.swingCombo.onTap();near(x.lunges.at(-1).d,96*.2+192*.9+90,'Whirl earns one opener budget plus max, not summed, AoE knockback');
  assert(x.lunges.at(-1).g.halfConeRad===Math.PI,'pursuit does not change circular hit geometry');
  x=fixture();x.setHittable(false);x.abilities.swingCombo.onTap();x.resolve();x.resolve();x.abilities.swingCombo.onTap();
  near(x.lunges.at(-1).d,96*.2,'unearned Whirl retains short authored lunge');
  x=fixture(false);x.setReceipt(180);x.abilities.swingCombo.onTap();x.resolve();x.target.health=0;
  x.abilities.swingCombo.onTap();near(x.lunges.at(-1).d,96,'dead prior contact cannot fund pursuit');
  x=fixture(false);x.setReceipt(180);x.abilities.swingCombo.onTap();x.resolve();x.target.areaId='other';
  x.abilities.swingCombo.onTap();near(x.lunges.at(-1).d,96,'transferred target cannot fund pursuit');
  x=fixture(false);x.setReceipt(180);x.abilities.swingCombo.onTap();x.resolve();x.w.Combat.deps.hostileObjects.length=0;
  x.abilities.swingCombo.onTap();near(x.lunges.at(-1).d,96,'despawned target cannot fund pursuit');
  x=fixture();const smaller={...x.target,def:{label:'survivor'}};x.addTarget(smaller);
  x.setReceipt(t=>t===smaller?30:180);x.abilities.swingCombo.onTap();x.resolve();x.resolve();x.target.health=0;
  x.abilities.swingCombo.onTap();near(x.lunges.at(-1).d,96*.2+192*.9+30,'dead largest impulse cannot inflate a surviving target credit');
  const project=x.w.Combat.comboData.projectedKnockbackRange,leave=x.w.Combat.comboData.knockbackWillLeaveRange;
  const attacker={x:0,y:0}, fleeing={x:40,y:0,knockbackT:.18,knockbackVX:400,knockbackVY:0};
  near(project(attacker,fleeing,.1),80,'projection uses only remaining strike horizon');
  assert(leave(attacker,fleeing,60,.1),'outgoing victim would leave attack range');
  assert(!leave(attacker,fleeing,90,.1),'victim remaining inside reach permits stop');
  fleeing.knockbackVX=-400;assert(!leave(attacker,fleeing,30,.1),'approaching victim retains collider stop');
  fleeing.prone=true;fleeing.proneThrowT=.34;fleeing.proneThrowVX=600;fleeing.proneThrowVY=0;
  near(project(attacker,fleeing,.2),160,'prone throw uses its separate movement owner');
  // Replay the same real opener with the live scale; its strike and movement
  // must finish together, with identical distance and collision geometry.
  function measurePlayerBurst(scale){const f=fixture();f.w.Combat.deps.combatBurstSpeedScale=scale;f.abilities.swingCombo.onTap();return {lunge:f.lunges[0],stage:f.pending[0],visual:f.visuals[0]};}
  const normalBurst=measurePlayerBurst(1),slowBurst=measurePlayerBurst(.75);
  near(slowBurst.lunge.d,normalBurst.lunge.d,'player lunge distance preserved');
  near(slowBurst.lunge.t,normalBurst.lunge.t/.75,'player lunge duration scaled');
  near(slowBurst.stage.windupS,slowBurst.lunge.t,'player combo damage remains at movement endpoint');
  near(slowBurst.visual.d*slowBurst.visual.o.strikeFrac,slowBurst.lunge.t,'visual strike remains aligned');
  const variants=new Set(); // Distinct, finite authored forms, rather than duplicate placeholder animations.
  for(const def of x.w.ComboManeuvers.list().filter(d=>!d.isDefault))for(const form of def.forms){
    const pose=x.w.ComboManeuvers.poseFor(def.id,form);
    assert(pose?.style===form,'authored form '+def.id+' '+form);
    for(const key of ['x','y','z','pitch','yaw','bodyYaw','roll'])assert(Number.isFinite(pose.strike[key]),'finite '+key);
    if(def.id==='comboWhirl'||def.id==='comboCyclone')assert(pose.strike.bodyYaw-pose.windup.bodyYaw===360,'complete spin');
    variants.add(JSON.stringify(pose));
  }
  assert(variants.size===22,'22 unique authored variants');
})((path,window,performance)=>vm.runInNewContext(fs.readFileSync(path,'utf8'),{window,performance,console},{filename:path}), (condition,message)=>assert.ok(condition,message));
console.log('custom combo staged impacts, cancellation, finishers, and authored forms OK');
