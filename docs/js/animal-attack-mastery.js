/* Attack-local mastery; lessons are character-wide, chosen builds belong to individual Stable entries. */
(function () {
  'use strict';
  const retired = id => window.CombatProgression?.isRetiredMasteryEffect?.(id) === true; // Shared retired lesson identity; retained saved ranks are inert.
  const TYPES = ['blunt', 'sharp', 'biological']; // Separate from melee weapon unlocks.
  const bluntLungers = new Set(['uumkaoii', 'nazgraku', 'nelk']); // Shared species exceptions for Pounce and Guard Charge.
  const explicit = {mootCharge:'blunt',rearKick:'blunt',grehlrBurrow:'sharp',grehlrStink:'biological',causticPellet:'biological',swarm:'biological',pingdortBoulderBomb:'blunt',flyingCompanionDive:'sharp'};
  const biological = [
    ['windedStamina', .9, 'Winding secretion'], ['poisonedHealth', .42, 'Venomous secretion'],
    ['infectedStamina', .6, 'Septic secretion'], ['corrodedHealth', .45, 'Caustic secretion'],
    ['frostbittenStamina', .65, 'Freezing secretion'], ['burningHealth', .42, 'Scalding secretion'],
  ].map(([id,power,label])=>({effectId:'bio_'+id,label,desc:'Adds '+id.replace(/([A-Z])/g,' $1').toLowerCase()+' buildup on contact.',afflictions:{[id]:power}})); // Existing ResourceSystem statuses, no new magical affliction registry.
  function typeFor(kind,id,def={}) {
    const species = String(window.CreatureGenetics?.SPECIES_ALIAS?.[kind] || kind || '').toLowerCase(); // Mother variants use their real species' damage family.
    if (id === 'guardCharge' && (species === 'dabinggi-hound' || species === 'pingdort')) return 'biological';
    if (id === 'flyingCompanionDive' && species === 'pingdort') return 'biological';
    if (id === 'guardCharge' || id === 'pounce') {
      return bluntLungers.has(species.replace(/['’]/g, '')) ? 'blunt' : 'sharp';
    }
    if(Object.hasOwn(explicit,id))return explicit[id];
    const tag=String(def.attackTag||'sharp').toLowerCase();
    return /poison|toxin|corros|biolog/.test(tag)?'biological':tag==='blunt'?'blunt':'sharp';
  }
  // Independently authored animal mastery payloads, keyed by legacy lesson identity.
  // Companion Attack Power is normally 5–7, so these coefficients already yield
  // roughly half the absolute humanoid buildup. Do not halve the resulting hit again.
  const ANIMAL_AFFLICTION = Object.freeze({
    aff_bleedingHealth_0p5: .50, aff_bleedingHealth_0p3: .30, aff_bleedingHealth_0p25: .25, aff_bleedingHealth_0p325: .33,
    aff_woundedStamina_0p65: .65, aff_woundedStamina_0p45499999999999996: .45,
    aff_poisonedHealth_0p42: .42, aff_poisonedHealth_0p315: .32, aff_infectedStamina_0p6: .60,
    aff_poisonedStamina_0p42: .42, aff_poisonedFooting_0p42: .42,
    aff_bruisedHealth_0p75: .75, aff_bruisedHealth_0p44999999999999996: .45,
    aff_bruisedHealth_0p375: .38, aff_bruisedHealth_0p48750000000000004: .49,
    aff_windedStamina_0p9: .90, aff_windedStamina_0p63: .63, aff_windedStamina_0p54: .54,
    aff_congealedHealth_1: 1, aff_shatteredStamina_0p55: .55, aff_scentMarkedHealth_0p55: .55,
  });
  const ANIMAL_STAT = Object.freeze({ // Damage percentages already operate on lower authored base damage.
    stat_damageMul_0p1: {damageMul:.10}, stat_damageMul_0p15: {damageMul:.15},
    stat_knockbackMul_0p15: {knockbackMul:.075}, stat_rangeMul_0p12: {rangeMul:.06},
    stat_lungeMul_0p2: {lungeMul:.10}, stat_staminaCostMul_p0p15: {staminaCostMul:-.075},
  });
  const ANIMAL_STAT_TEXT = {damageMul:'damage',knockbackMul:'knockback',rangeMul:'range',lungeMul:'lunge distance',staminaCostMul:'stamina cost'};
  const AFFLICTION_NAMES = {scentMarkedHealth:'Scent-marked Health'};
  const afflictionName = id => AFFLICTION_NAMES[id] || id.replace(/([A-Z])/g,' $1').replace(/^./,c=>c.toUpperCase());
  const PROVENANCE_TEXT='Found on wild beasts that fight with it: veterans and den/herd mothers drop these, other wildlife rarely.';
  function authoredOption(option, basic = false) {
    const result={...option}; // Copy presentation and lesson identity without mutating the weapon tree.
    const coefficient=ANIMAL_AFFLICTION[option.effectId];
    for(const field of ['afflictions','quickBonusAfflictions']){
      if(!option[field])continue;
      result[field]=Object.fromEntries(Object.entries(option[field]).map(([key,value])=>[key,coefficient??value]));
      const names=Object.keys(result[field]).map(afflictionName).join(' + ');
      result.desc='Adds '+names+' buildup on contact.'+(field==='quickBonusAfflictions'&&!basic?' This bonus can trigger once every 4 seconds per target for this attack.':'')+(Object.hasOwn(result[field],'scentMarkedHealth')?' Animal attacks consume Scent-marked Health for bonus damage.':'');
    }
    if(ANIMAL_STAT[option.effectId]){
      result.stat={...ANIMAL_STAT[option.effectId]};
      const [key,value]=Object.entries(result.stat)[0];
      result.desc=(value>0?'+':'')+(value*100)+'% '+ANIMAL_STAT_TEXT[key]+'.';
    }
    if(option.quickBonusDebuff){
      result.quickBonusDebuff={...option.quickBonusDebuff,stacks:8}; // Authored animal grant, not a condition-strength calculation.
      result.desc=String(option.desc).replace(/Adds condition-weighted stacks of|Adds eight stacks of/gi,'On contact, adds 8 stacks of')+(basic?'':' Triggers once every 4 seconds per target for this attack.');
    }
    if(option.quickBonusInstantEffect?.id==='bleedout'){
      result.quickBonusInstantEffect={id:'bleedout',amount:6}; // Half the full humanoid 12-point instant effect.
      result.desc='On contact, instantly realizes up to 6 existing Bleeding Health as Health loss. Cannot create Bleeding.'+(basic?'':' Triggers once every 4 seconds per target for this attack.');
    }
    const numericLabel=window.CombatProgression?.accurateLabel; // Keep the shared descriptive name; display the companion-specific numbers separately.
    if(numericLabel)result.numericLabel=numericLabel(result);
    return result;
  }
  // The attack that animals fall back on: ordinary rows at every rank, plus the Quick/finisher bonuses at 2 and 4.
  const onContactBonus=o=>!!(o.quickBonusAfflictions||o.quickBonusDebuff||o.quickBonusInstantEffect);
  // Charged Breaker's own rank-2/4 contact bonuses belong to weapons; animals get theirs from the lists below.
  const heavyRow=(type,rank,getTree)=>(getTree?.('chargedBreaker',type)?.[rank-1]||[]).filter(o=>!onContactBonus(o));
  function basicRow(type,rank,getTree) {
    const heavy=heavyRow(type,rank,getTree);
    const bonus=rank===2||rank===4?(getTree?.('opportunistJab',type)?.[rank-1]||[]):[];
    const seen=new Set();
    return [...heavy,...bonus].filter(o=>o.quickBonusDebuff?.id!=='knockdown'&&!seen.has(o.effectId)&&seen.add(o.effectId)).map(o=>lightOption(authoredOption(o,true)));
  }
  // Basic bites use the same light contact bonuses as humanoid combos.
  function lightOption(option) {
    const light=window.CombatProgression?.lightBonus?.(option);
    if(!light||light===option)return option;
    const numericLabel=window.CombatProgression.accurateLabel;
    if(light.quickBonusDebuff)light.desc=String(option.desc).replace(/adds 8 stacks/i,'adds '+light.quickBonusDebuff.stacks+' stacks');
    if(light.quickBonusInstantEffect)light.desc=String(option.desc).replace(/up to 6 existing/i,'up to '+light.quickBonusInstantEffect.amount+' existing');
    if(numericLabel)light.numericLabel=numericLabel(light);
    return light;
  }
  function row(type,id,rank,getTree=window.CombatProgression?.getTree) {
    if(!TYPES.includes(type)||!Number.isInteger(rank)||rank<1||rank>5)return [];
    if(type==='biological'){
      const order=[0,1,2,3,4,5],first=(rank-1)%4; // Two initial choices, other natural effects taught by casks.
      const natural=[biological[order[first]],biological[order[first+1]],...biological.filter((_,i)=>i!==first&&i!==first+1)];
      if(id!=='basic'||(rank!==2&&rank!==4))return natural;
      return [...natural,...(getTree?.('opportunistJab','sharp')?.[rank-1]||[]).filter(o=>(o.quickBonusDebuff&&o.quickBonusDebuff.id!=='knockdown')||o.quickBonusInstantEffect).map(o=>lightOption(authoredOption(o,true)))];
    }
    if(id==='basic')return basicRow(type,rank,getTree);
    const heavy=id==='guardCharge'||rank%2===1; // Guard Charge always uses ordinary rows; only signature attacks alternate with Quick Attack rows.
    return (heavy?heavyRow(type,rank,getTree):getTree?.('opportunistJab',type)?.[rank-1]||[]).filter(o=>o.quickBonusDebuff?.id!=='knockdown').map(authoredOption); // Animal options own their values and unconditional-on-contact wording.
  }
  function obsoleteGuardChoice(type,id,rank,effectId) {
    if(id!=='guardCharge'||type==='biological'||!effectId)return false;
    // Former charge-only Quick options are inert; shared ordinary effect IDs remain valid.
    return !row(type,id,rank).some(o=>o.effectId===effectId)
      && (window.CombatProgression?.getTree?.('opportunistJab',type)?.[rank-1]||[]).some(o=>o.effectId===effectId);
  }
  function replaceableChoice(type,id,rank,effectId) {
    return retired(effectId)||obsoleteGuardChoice(type,id,rank,effectId);
  }
  function lessonOptions(type,rank,getTree) {
    const options=new Map(); // One lesson unlocks the same bonus on every matching attack.
    for(const id of ['guardCharge','special','basic'])for(const o of row(type,id,rank,getTree).slice(2))options.set(o.effectId,o);
    return [...options.values()];
  }
  function lessonType(type){return 'companion-'+type;}
  function validLesson(type,rank,id,getTree){
    return type?.startsWith('companion-') && lessonOptions(type.slice(10),rank,getTree).some(o=>o.effectId===id);
  }
  function itemKey(type,rank,id){return (type==='biological'?'companionElixirCask:':'companionTrainingManual:')+lessonType(type)+':'+rank+':'+id;}
  function registerItems(deps,getTree){
    const known=new Set(deps.inventoryItems.map(i=>i.key)); // Existing inventory catalog remains the registration authority.
    for(const type of TYPES)for(let rank=1;rank<=5;rank++)for(const option of lessonOptions(type,rank,getTree)){
      const key=itemKey(type,rank,option.effectId),cask=type==='biological';
      const label=option.label+' — '+type[0].toUpperCase()+type.slice(1)+' '+rank+' '+(cask?'Companion Elixir Cask':'Training Manual');
      deps.ITEM_DEFS[key]={...deps.ITEM_DEFS[key],label,icon:cask?'🛢️':'📕',cat:'scroll',sellPrice:75+65*rank,tags:['Mastery','Companion','Consumable'],masteryUnlock:{type:lessonType(type),rank,effectId:option.effectId},desc:(option.numericLabel ? 'Effect: '+option.numericLabel+'. ' : '')+'Permanently unlocks this option at rank '+rank+' for all compatible animal companions. '+(cask?'Contains enough elixir for every companion. Found only.':'Read once to teach the training method.')};
      if(!known.has(key))deps.inventoryItems.push({key,icon:deps.ITEM_DEFS[key].icon,label:label.toUpperCase(),max:99});
    }
    // Preserve owned manuals for Quick-only choices no longer offered at this rank.
    for(const type of ['sharp','blunt'])for(let rank=1;rank<=5;rank++){
      const active=new Set(lessonOptions(type,rank,getTree).map(o=>o.effectId)); // Current teachable effects at this rank.
      for(const option of (getTree?.('opportunistJab',type)?.[rank-1]||[]).slice(2)){
        if(active.has(option.effectId)||option.quickBonusDebuff?.id==='knockdown')continue;
        const key=itemKey(type,rank,option.effectId),label=option.label+' — Obsolete Companion Manual '+rank;
        const {masteryUnlock:removedUnlock,...previous}=deps.ITEM_DEFS[key]||{};
        deps.ITEM_DEFS[key]={...previous,label,icon:'📕',cat:'scroll',sellPrice:75+65*rank,tags:['Combat','Companion'],desc:'No longer teaches a mastery at this rank; may be sold.'};
        if(!known.has(key))deps.inventoryItems.push({key,icon:'📕',label:label.toUpperCase(),max:99});
      }
    }
    for(let rank=1;rank<=5;rank++){
      const key=itemKey('blunt',rank,'debuff_durationS_1_id_knockdown'); // Keep previously acquired manuals sellable without granting a retired lesson.
      const label='Retired Companion Training Manual '+rank;
      const {masteryUnlock:removedUnlock,...previous}=deps.ITEM_DEFS[key]||{};
      deps.ITEM_DEFS[key]={...previous,label,icon:'📕',cat:'scroll',sellPrice:75+65*rank,tags:['Combat','Companion'],desc:'Obsolete training manual; may be sold but no longer teaches an attack effect.'};
      if(!known.has(key))deps.inventoryItems.push({key,icon:'📕',label:label.toUpperCase(),max:99});
    }
  }
  function discoverLessonEffects(lesson,notify,getTree){
    const option=lessonOptions(lesson.type.slice(10),Number(lesson.rank),getTree).find(o=>o.effectId===lesson.effectId);
    if(option)window.CompendiumDiscovery?.masteryOption?.(option,notify);
  }
  function rankFor(entry){return Math.min(5,Math.max(0,Math.floor((Number(entry?.level)||0)/6)));}
  function entryFor(actor){
    const p=window.StableAnimalProgression,player=window.Combat?.deps?.player;
    if(!actor?.isCompanion||actor.banditCompanion||actor.stableRole!=='companion'||(player&&actor.master&&actor.master!==player))return null;
    return (actor.stableId&&p?.findStableEntry?.(actor.stableId))||p?.activeEntryForRole?.('companion')||null;
  }
  function available(type,id,rank){
    return row(type,id,rank).filter((o,i)=>i<2||window.CombatProgression?.hasEffectUnlock?.(lessonType(type),rank,o.effectId));
  }
  function attackIds(actor){
    const kind=String(actor.creatureKey||actor.kind||''),ids=new Set(); // Only real wild specials: Guard Charge is authored or inserted by wildlifeDefinition.
    for(let id of actor.def?.attacks||[]){if(id==='pounce'&&/grehlr/i.test(kind))id='grehlrBurrow';if(id==='pounce'&&/drenkirra/i.test(kind))id='causticPellet';ids.add(id);}
    if(/grehlr/i.test(kind)&&ids.has('grehlrBurrow'))ids.add('grehlrStink');
    const species=window.CreatureGenetics?.SPECIES_ALIAS?.[kind] || kind; // Match the underlying flying species for mother variants as well.
    if (species === 'pingdort' || species === 'tzatzul') ids.add('flyingCompanionDive'); // Wild swoops can roll and use a dive build.
    ids.add('basic');
    return [...ids];
  }
  function migrateRestoredMoot(actor){
    const builds=actor?._animalMasteries; // Only legacy restored wild Moots have a Guard Charge build for their former running attack.
    if(!actor?.def?.attacks?.includes('mootCharge')||actor.isCompanion||!builds?.guardCharge||builds.mootCharge)return;
    const migrated={}; // Preserve valid shared effect identities; incompatible old sharp/Quick-only choices receive the standard rank default.
    for(let rank=1;rank<=Math.min(5,actor._animalMasteryRank||0);rank++){
      const previous=builds.guardCharge[rank];
      if(!previous)break;
      const choices=row('blunt','mootCharge',rank);
      const option=choices.find(o=>o.effectId===previous)||choices[0];
      if(!option)break;
      migrated[rank]=option.effectId;
    }
    actor._animalMasteries={...builds,mootCharge:migrated};
    delete actor._animalMasteries.guardCharge;
    window.__farmLog?.('[wildlife mastery] migrated restored Moot Running Charge ranks: '+Object.keys(migrated).length,'wildlife');
  }
  function configureWild(actor,random=Math.random){
    if(!actor||actor.isCompanion||actor.isBandit||actor.stableRole||(!actor.veteran&&!actor.isDenMother&&!actor.isHerdMother&&!actor.denKey&&!actor.herdKey&&!actor.wildlifeRole&&!Number.isFinite(actor.wildlifeTier)))return;
    const mother=!!(actor.isDenMother||actor.isHerdMother)&&!actor.veteran;
    const tier=Number.isFinite(actor.wildlifeTier)?actor.wildlifeTier:0;
    const cap=actor.veteranMasteryCap||(mother?(window.EnemyTierProgression?.wildlifeMasteryCap?.(tier,true)??Math.min(3,1+Math.floor(tier/2))):Number.isFinite(actor.wildlifeTier)?(window.EnemyTierProgression?.wildlifeMasteryCap?.(tier,false)??Math.min(3,Math.floor(tier/2))):Math.min(3,Math.floor(Number(window.TownMine?.getTownValue?.()||0)/3)));
    if(!cap)return;
    const choices={}; // Roll once at spawn; never reroll while attacking.
    for(const id of attackIds(actor)){
      const type=typeFor(actor.creatureKey,id,actor.def),build={};
      for(let rank=1;rank<=cap;rank++){const options=row(type,id,rank);const teachable=(mother||(actor.veteran&&rank>=4))?new Set(lessonOptions(type,rank).map(o=>o.effectId)):null;const learnable=teachable?options.filter(o=>teachable.has(o.effectId)):[];const pool=learnable.length?learnable:options; // Mothers and veteran-exclusive ranks use teachable effects when available.
        if(pool.length)build[rank]=pool[Math.floor(random()*pool.length)]?.effectId;}
      choices[id]=build;
    }
    actor._animalMasteries=choices;actor._animalMasteryRank=cap;
  }
  function rollLoot(actor,random=Math.random){
    const cap=actor?._animalMasteryRank||0;
    if(!cap||actor.isCompanion)return null;
    if(actor.veteran||actor.isDenMother||actor.isHerdMother)return rollLootItems(actor,random)[0]||null; // Legacy single-item consumers cannot bypass the actual elite build.
    if(random()>=.12)return null;
    const ids=attackIds(actor);if(!ids.length)return null; // Passive species cannot roll a fictitious lesson.
    const id=ids[Math.floor(random()*ids.length)],type=typeFor(actor.creatureKey,id,actor.def);
    const rank=1+Math.floor(random()*cap),options=lessonOptions(type,rank);
    const option=options[Math.floor(random()*options.length)];
    return option?itemKey(type,rank,option.effectId):null;
  }
  function rollLootItems(actor,random=Math.random){
    if(!actor||actor.isCompanion)return [];
    if(!actor.veteran&&!actor.isDenMother&&!actor.isHerdMother){
      const item=rollLoot(actor,random); // Ordinary wildlife keeps its existing rare lesson roll.
      return item?[item]:[];
    }
    const firstRank=actor.veteran?4:1; // Veteran rewards are reserved for their unique advanced ranks.
    const lastRank=Math.min(actor.veteran?5:3,actor._animalMasteryRank||0);
    const candidates=new Set(); // Only distinct, registered lesson identities from this defeated elite's own build.
    for(const id of attackIds(actor)){
      const type=typeFor(actor.creatureKey,id,actor.def),build=actor._animalMasteries?.[id]||{};
      for(let rank=1;rank<=lastRank;rank++){
        const effectId=build[rank]; // Match effects(): later ranks cannot teach an inactive build behind a missing choice.
        if(!row(type,id,rank).some(o=>o.effectId===effectId)){if(replaceableChoice(type,id,rank,effectId))continue;break;}
        if(rank>=firstRank&&validLesson(lessonType(type),rank,effectId))candidates.add(itemKey(type,rank,effectId));
      }
    }
    const pool=[...candidates],drops=[];
    const count=Math.min(pool.length,1+Math.floor(random()*3)); // No duplicates or unrelated fallback rewards.
    for(let i=0;i<count;i++)drops.push(pool.splice(Math.floor(random()*pool.length),1)[0]);
    window.__farmLog?.('[wildlife mastery loot] '+(actor.name||actor.creatureKey)+' rank '+lastRank+' — '+(drops.join(', ')||'no valid teachable choices'),'wildlife'); // Mobile combat provenance, emitted only on an actual elite corpse roll.
    return drops;
  }
  const cache=new WeakMap(); // Rebuild only when the chosen attack or saved build changes.
  const empty={stats:{},afflictions:{},quick:{},debuffs:[],instant:[]};
  function savedBuild(entry, id) {
    const builds = entry?.companionMasteries; // Reuse compatible selections from the preview's Basic Attack slot.
    return builds?.[id] ?? (id === 'guardCharge' ? builds?.basic : undefined);
  }
  function effects(actor,id='basic'){
    if(!actor)return empty;
    const entry=entryFor(actor),build=savedBuild(entry,id)||actor._animalMasteries?.[id];
    if(!build||typeof build!=='object')return empty;
    const cap=entry?rankFor(entry):actor._animalMasteryRank||0;
    const type=typeFor(actor.creatureKey||entry?.kind,id,actor.def),prior=cache.get(build);
    if(prior?.cap===cap&&prior.type===type&&prior.id===id)return prior.effects;
    const e={stats:{},afflictions:{},quick:{},debuffs:[],instant:[]};
    const add=(to,from)=>{for(const [k,v] of Object.entries(from||{}))to[k]=(to[k]||0)+v;};
    for(let rank=1;rank<=cap;rank++){
      const options=entry?available(type,id,rank):row(type,id,rank),option=options.find(o=>o.effectId===build[rank]);
      if(!option){if(replaceableChoice(type,id,rank,build[rank]))continue;break;} // A retired paid choice is inert, but does not invalidate subsequent legitimate ranks.
      add(e.stats,option.stat);add(e.afflictions,option.afflictions);add(e.quick,option.quickBonusAfflictions);
      if(option.quickBonusDebuff)e.debuffs.push(option.quickBonusDebuff);
      if(option.quickBonusInstantEffect)e.instant.push(option.quickBonusInstantEffect);
    }
    cache.set(build,{cap,type,id,effects:e});return e;
  }
  function stat(actor,id,key){return Math.max(0,1+(effects(actor,id).stats[key]||0));}
  function attackId(actor,opts){return opts?.animalAttackId||actor?._animalAttack?.id||'basic';}
  function modifyHit(actor,amount,knockback,opts){
    if(!actor||opts?.animalMasteryApplied||opts?.environmental||opts?.environmentalImpact||!actor.creatureKey||(!actor._animalMasteries&&!actor.isCompanion))return null;
    const id=attackId(actor,opts),e=effects(actor,id);
    const inert=id==='basic'&&![e.stats,e.afflictions,e.quick].some(o=>Object.keys(o).length)&&!e.debuffs.length&&!e.instant.length;
    if(e===empty||inert)return null; // A plain bite with no valid choice stays an ordinary hit.
    const type=typeFor(actor.creatureKey,id,actor.def); // Each committed attack owns its damage family.
    const next={...opts,tag:type==='biological'?(opts?.tag==='sharp'||opts?.tag==='blunt'?'biological':opts?.tag||'biological'):type,animalMasteryApplied:true,animalMasteryId:id,animalMasteryEffects:e};
    next.afflictionBonuses={...opts?.afflictionBonuses};
    for(const [key,value] of Object.entries(e.afflictions))next.afflictionBonuses[key]=(next.afflictionBonuses[key]||0)+value*(opts?.feyHypedShare??1)*(opts?.companionOffense?.affliction??1); // Mastery is added after CompanionOffense scales the original payload.
    return {amount:amount*(1+(e.stats.damageMul||0)),knockback:Number.isFinite(knockback)?knockback*(1+(e.stats.knockbackMul||0)):knockback,opts:next};
  }
  const quickCooldowns=new WeakMap(); // Signature mastery bonuses only, per attacker/target/attack.
  function applyAccepted(target,opts,amount){
    const actor=opts?.attacker,e=opts?.animalMasteryEffects;if(!e||!actor||!target||target.health<=0||target._downed||target._deathTransitionStarted)return;
    const res=window.ResourceSystem,power=opts.animalDirectPower ?? (Number.isFinite(actor.def?.attackPower)
      ? (res?.attackPowerForAttack?.(opts) ?? actor.def.attackPower) // Authored Attack Power is also the basis of zero-damage mastery contacts.
      : Math.max(1,Number(actor.def?.attackDamage)||Number(amount)||1));
    const share=opts.feyHypedShare??1, buildup=share*(opts.companionOffense?.affliction??1); // Reuse the hit’s sampled affliction channel.
    if(!(amount>0))for(const [id,mul] of Object.entries(e.afflictions))res?.addAffliction?.(target,id,power*mul*buildup);
    if(!Object.keys(e.quick).length&&!e.debuffs.length&&!e.instant.length)return;
    const id=opts.animalMasteryId; // Basic attacks never enter the signature cooldown map.
    if(id!=='basic'){
      let targets=quickCooldowns.get(actor);if(!targets){targets=new WeakMap();quickCooldowns.set(actor,targets);}
      let ready=targets.get(target);if(!ready){ready=new Map();targets.set(target,ready);}
      const now=window.SimClock?.now?.()??performance.now();
      const pair=id+':pair'; // A doubled special's second strike repeats the bonus its first one earned, inside the cooldown.
      if(!(opts.feyHypedReplay&&ready.delete(pair))){
        if((ready.get(id)||0)>now)return;
        ready.set(id,now+4000);
        if(share!==1&&!opts.feyHypedReplay)ready.set(pair,true);
      }
    }
    for(const [key,mul] of Object.entries(e.quick))res?.addAffliction?.(target,key,power*mul*buildup);
    for(const d of e.debuffs)res?.applyTimedDebuff?.(target,d.id,d.durationS,{stacks:share===1?d.stacks??8:Math.ceil((d.stacks??8)*share-1e-9),source:'Animal mastery'});
    for(const instant of e.instant)if(instant.id==='bleedout')res?.bleedOut?.(target,instant.amount*share,{source:'Animal mastery'});
  }
  function applyDirect(actor,target,id,power,share=1,afflictionMultiplier=1){ // power already carries share for the direct afflictions.
    if(!(power>0))return; // A zero-strength contact cannot grant a mastery proc.
    const e=effects(actor,id),res=window.ResourceSystem;
    for(const [key,mul] of Object.entries(e.afflictions))res?.addAffliction?.(target,key,power*mul*afflictionMultiplier);
    applyAccepted(target,{attacker:actor,animalMasteryId:id,animalMasteryEffects:e,animalDirectPower:share===1?power:power/share,companionOffense:{affliction:afflictionMultiplier},
      ...(share===1?{}:{feyHypedShare:share,feyHypedReplay:actor._animalAttack?.hyped?.phase===1})},power);
  }
  function appendUI(panel,entry,abilities,progression,def){
    const box=document.createElement('div'); // Shared Stable and Loadout editor; no frame callbacks.
    box.className='companion-attack-masteries';
    box.style.cssText='display:grid;gap:6px;padding:6px;border:1px solid #777;border-radius:5px';
    const title=document.createElement('strong');title.textContent='Attack masteries · '+rankFor(entry)+'/5 ranks (one per six levels)';box.append(title);
    for(const ability of abilities){
      const type=typeFor(entry.kind,ability.id,def),head=document.createElement('b');head.textContent=ability.label+' · '+type;box.append(head);
      const controls=[]; // Refresh only this attack's existing controls so controller arrows retain focus.
      function refresh(){
        const saved=savedBuild(entry,ability.id),cap=rankFor(entry);
        let previousRankValid=true;
        for(const {rank,select,choices,description,placeholder} of controls){
          const selected=choices.find(o=>o.effectId===saved?.[rank]);
          select.disabled=entry.lifeStage==='baby'||rank>cap||!previousRankValid||!choices.length;
          placeholder.textContent='Rank '+rank+' — '+(rank>cap?'Level '+rank*6+' required':!previousRankValid?'Choose previous rank first':'Choose mastery');
          select.value=selected?.effectId||'';
          const detail=selected?.desc||(retired(saved?.[rank])?'Retired mastery — choose a replacement.':obsoleteGuardChoice(type,ability.id,rank,saved?.[rank])?'Guard Charge now uses standard masteries — choose a replacement.':'');
          if(description.textContent!==detail)description.textContent=detail;
          previousRankValid=previousRankValid&&(!!selected||replaceableChoice(type,ability.id,rank,saved?.[rank]));
        }
      }
      for(let rank=1;rank<=5;rank++){
        const select=document.createElement('select'); // Stable ID also permits the generic controller stepper to restore focus after external rerenders.
        select.className='settings-select';
        select.id=(panel.id||'stableMastery')+'_companionMastery_'+encodeURIComponent(String(entry.id??entry.kind))+'_'+ability.id+'_'+rank;
        select.style.cssText='min-width:0;width:100%;min-height:44px';
        select.setAttribute('aria-label',ability.label+' mastery rank '+rank);
        const placeholder=document.createElement('option');placeholder.value='';placeholder.disabled=true;select.append(placeholder);
        const choices=available(type,ability.id,rank); // Undiscovered lessons are not listed.
        for(const option of choices){
          const el=document.createElement('option');el.value=option.effectId;el.textContent='Rank '+rank+' · '+option.label+(option.numericLabel?' — '+option.numericLabel:'');select.append(el);
        }
        const hidden=row(type,ability.id,rank).length-choices.length;
        const description=document.createElement('div'); // Selected effect description remains visible on touch/controller without opening a dropdown.
        description.style.cssText='font-size:11px;opacity:.85;overflow-wrap:anywhere';
        controls.push({rank,select,choices,description,placeholder});
        select.addEventListener('change',()=>{
          const saved=savedBuild(entry,ability.id)||{};
          const choice=available(type,ability.id,rank).find(o=>o.effectId===select.value);
          const previousValid=Array.from({length:rank-1},(_,i)=>i+1).every(n=>replaceableChoice(type,ability.id,n,saved[n])||available(type,ability.id,n).some(o=>o.effectId===saved[n]));
          if(!select.disabled&&entry.lifeStage!=='baby'&&rank<=rankFor(entry)&&previousValid&&choice&&saved[rank]!==choice.effectId){
            entry.companionMasteries={...entry.companionMasteries,[ability.id]:{...saved,[rank]:choice.effectId}};
            progression.saveStable?.();
          }
          refresh(); // Invalid/no-op changes restore the saved value without writing or replacing a focused control.
        });
        box.append(select,description);
        if(hidden>0){const note=document.createElement('div');note.style.cssText='font-size:10px;opacity:.6';note.textContent=hidden+' undiscovered. '+PROVENANCE_TEXT;box.append(note);}
      }
      refresh();
    }
    panel.append(box);
    return box;
  }
  window.AnimalAttackMastery={typeFor,row,validLesson,registerItems,discoverLessonEffects,rankFor,configureWild,migrateRestoredMoot,rollLoot,rollLootItems,effects,stat,modifyHit,applyAccepted,applyDirect,appendUI};
})();
