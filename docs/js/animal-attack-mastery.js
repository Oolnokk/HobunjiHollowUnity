/* Attack-local mastery; lessons are character-wide, chosen builds belong to individual Stable entries. */
(function () {
  'use strict';
  const TYPES = ['blunt', 'sharp', 'biological']; // Separate from melee weapon unlocks.
  const bluntLungers = new Set(['uumkaoii', 'nazgraku', 'nelk']); // Shared species exceptions for Pounce and Guard Charge.
  const explicit = {rearKick:'blunt',grehlrBurrow:'sharp',grehlrStink:'biological',causticPellet:'biological',swarm:'biological',pingdortBoulderBomb:'blunt',flyingCompanionDive:'sharp'};
  const biological = [
    ['windedStamina', .9, 'Winding secretion'], ['poisonedHealth', .42, 'Venomous secretion'],
    ['infectedStamina', .6, 'Septic secretion'], ['corrodedHealth', .45, 'Caustic secretion'],
    ['frostbittenStamina', .65, 'Freezing secretion'], ['burningHealth', .42, 'Scalding secretion'],
  ].map(([id,power,label])=>({effectId:'bio_'+id,label,desc:'Adds '+id.replace(/([A-Z])/g,' $1').toLowerCase()+' buildup on contact.',afflictions:{[id]:power}})); // Existing ResourceSystem statuses, no new magical affliction registry.
  function typeFor(kind,id,def={}) {
    const species = String(kind || '').toLowerCase(); // Use the same species identity for Stable entries and live attacks.
    if (id === 'guardCharge' && (species === 'dabinggi-hound' || species === 'pingdort')) return 'biological';
    if (id === 'flyingCompanionDive' && species === 'pingdort') return 'biological';
    if (id === 'guardCharge' || id === 'pounce') {
      return bluntLungers.has(species.replace(/['’]/g, '')) ? 'blunt' : 'sharp';
    }
    if(Object.hasOwn(explicit,id))return explicit[id];
    const tag=String(def.attackTag||'sharp').toLowerCase();
    return /poison|toxin|corros|biolog/.test(tag)?'biological':tag==='blunt'?'blunt':'sharp';
  }
  function row(type,id,rank,getTree=window.CombatProgression?.getTree) {
    if(id==='basic'||!TYPES.includes(type)||!Number.isInteger(rank)||rank<1||rank>5)return [];
    if(type==='biological'){
      const order=[0,1,2,3,4,5],first=(rank-1)%4; // Two initial choices, other natural effects taught by casks.
      return [biological[order[first]],biological[order[first+1]],...biological.filter((_,i)=>i!==first&&i!==first+1)];
    }
    const heavy=id!=='guardCharge'&&rank%2===1; // Guard Charge uses the basic move's quick-attack rows.
    return getTree?.(heavy?'chargedBreaker':'opportunistJab',type)?.[rank-1]||[];
  }
  function lessonOptions(type,rank,getTree) {
    const options=new Map(); // One lesson unlocks the same bonus on every matching attack.
    for(const id of ['guardCharge','special'])for(const o of row(type,id,rank,getTree).slice(2))options.set(o.effectId,o);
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
      deps.ITEM_DEFS[key]={...deps.ITEM_DEFS[key],label,icon:cask?'🛢️':'📕',cat:'scroll',sellPrice:75+65*rank,tags:['Mastery','Companion','Consumable'],masteryUnlock:{type:lessonType(type),rank,effectId:option.effectId},desc:'Permanently unlocks this option at rank '+rank+' for all compatible animal companions. '+(cask?'Contains enough elixir for every companion. Found only.':'Read once to teach the training method.')};
      if(!known.has(key))deps.inventoryItems.push({key,icon:deps.ITEM_DEFS[key].icon,label:label.toUpperCase(),max:99});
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
    const kind=String(actor.creatureKey||actor.kind||''),ids=new Set(['guardCharge']);
    for(let id of actor.def?.attacks||[]){if(id==='pounce'&&/grehlr/i.test(kind))id='grehlrBurrow';if(id==='pounce'&&/drenkirra/i.test(kind))id='causticPellet';ids.add(id);}
    if(/grehlr/i.test(kind))ids.add('grehlrStink');
    if (kind === 'pingdort' || kind === 'tzatzul') ids.add('flyingCompanionDive'); // Wild swoops can roll and use a dive build.
    return [...ids];
  }
  function configureWild(actor,random=Math.random){
    if(!actor||actor.isCompanion||actor.isBandit||actor.stableRole||(!actor.veteran&&!actor.isDenMother&&!actor.denKey&&!actor.herdKey&&!actor.wildlifeRole))return;
    const town=Number(window.TownMine?.getTownValue?.()||0);
    const cap=actor.veteranMasteryCap|| (actor.isDenMother?4:Math.min(3,Math.floor(town/3)));
    if(!cap)return;
    const choices={}; // Roll once at spawn; never reroll while attacking.
    for(const id of attackIds(actor)){
      const type=typeFor(actor.creatureKey,id,actor.def),build={};
      for(let rank=1;rank<=cap;rank++){const options=row(type,id,rank);if(options.length)build[rank]=options[Math.floor(random()*options.length)]?.effectId;}
      choices[id]=build;
    }
    actor._animalMasteries=choices;actor._animalMasteryRank=cap;
  }
  function rollLoot(actor,random=Math.random){
    const cap=actor?._animalMasteryRank||0;
    if(!cap||actor.isCompanion||(!actor.veteran&&!actor.isDenMother&&random()>=.12))return null;
    const ids=attackIds(actor),id=ids[Math.floor(random()*ids.length)],type=typeFor(actor.creatureKey,id,actor.def);
    const rank=actor.veteran||actor.isDenMother?cap:1+Math.floor(random()*cap),options=lessonOptions(type,rank);
    const option=options[Math.floor(random()*options.length)];
    return option?itemKey(type,rank,option.effectId):null;
  }
  const cache=new WeakMap(); // Rebuild only when the chosen attack or saved build changes.
  const empty={stats:{},afflictions:{},quick:{},debuffs:[],instant:[]};
  function savedBuild(entry, id) {
    const builds = entry?.companionMasteries; // Reuse compatible selections from the preview's Basic Attack slot.
    return builds?.[id] ?? (id === 'guardCharge' ? builds?.basic : undefined);
  }
  function effects(actor,id='basic'){
    if(!actor||id==='basic')return empty;
    const entry=entryFor(actor),build=savedBuild(entry,id)||actor._animalMasteries?.[id];
    if(!build||typeof build!=='object')return empty;
    const cap=entry?rankFor(entry):actor._animalMasteryRank||0;
    const type=typeFor(actor.creatureKey||entry?.kind,id,actor.def),prior=cache.get(build);
    if(prior?.cap===cap&&prior.type===type&&prior.id===id)return prior.effects;
    const e={stats:{},afflictions:{},quick:{},debuffs:[],instant:[]};
    const add=(to,from)=>{for(const [k,v] of Object.entries(from||{}))to[k]=(to[k]||0)+v;};
    for(let rank=1;rank<=cap;rank++){
      const options=entry?available(type,id,rank):row(type,id,rank),option=options.find(o=>o.effectId===build[rank]);
      if(!option)break; // Never apply an illegal or skipped rank from malformed saves.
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
    if(e===empty)return null;
    const type=typeFor(actor.creatureKey,id,actor.def); // Each committed attack owns its family, not the animal's default tag.
    const next={...opts,tag:type==='biological'?(opts?.tag==='sharp'||opts?.tag==='blunt'?'biological':opts?.tag||'biological'):type,animalMasteryApplied:true,animalMasteryId:id,animalMasteryEffects:e};
    next.afflictionBonuses={...opts?.afflictionBonuses};
    for(const [key,value] of Object.entries(e.afflictions))next.afflictionBonuses[key]=(next.afflictionBonuses[key]||0)+value;
    return {amount:amount*(1+(e.stats.damageMul||0)),knockback:Number.isFinite(knockback)?knockback*(1+(e.stats.knockbackMul||0)):knockback,opts:next};
  }
  const quickCooldowns=new WeakMap(); // Per attacking animal/target/attack; rapid swarm ticks cannot spam conditional bonuses.
  function applyAccepted(target,opts,amount){
    const actor=opts?.attacker,e=opts?.animalMasteryEffects;if(!e||!actor||!target||target.health<=0||target._downed||target._deathTransitionStarted)return;
    const res=window.ResourceSystem,power=Math.max(1,Number(actor.def?.attackDamage)||Number(amount)||1);
    if(!(amount>0))for(const [id,mul] of Object.entries(e.afflictions))res?.addAffliction?.(target,id,power*mul);
    if(!Object.keys(e.quick).length&&!e.debuffs.length&&!e.instant.length)return;
    let targets=quickCooldowns.get(actor);if(!targets){targets=new WeakMap();quickCooldowns.set(actor,targets);}
    let ready=targets.get(target);if(!ready){ready=new Map();targets.set(target,ready);}
    const now=performance.now(),id=opts.animalMasteryId;
    if((ready.get(id)||0)>now)return;ready.set(id,now+4000);
    for(const [key,mul] of Object.entries(e.quick))res?.addAffliction?.(target,key,power*mul);
    for(const d of e.debuffs)res?.applyTimedDebuff?.(target,d.id,d.durationS,{stacks:1,source:'Animal mastery'});
    for(const instant of e.instant)if(instant.id==='bleedout')res?.bleedOut?.(target,instant.amount,{source:'Animal mastery'});
  }
  function applyDirect(actor,target,id,power){
    const e=effects(actor,id),res=window.ResourceSystem;
    for(const [key,mul] of Object.entries(e.afflictions))res?.addAffliction?.(target,key,power*mul);
    applyAccepted(target,{attacker:actor,animalMasteryId:id,animalMasteryEffects:e},power);
  }
  function appendUI(panel,entry,abilities,progression,def){
    const box=document.createElement('div');box.className='companion-attack-masteries';box.style.cssText='display:grid;gap:6px;padding:6px;border:1px solid #777;border-radius:5px';
    const title=document.createElement('strong');title.textContent='Attack masteries · '+rankFor(entry)+'/5 ranks (one per six levels)';box.append(title);
    for(const ability of abilities){
      const type=typeFor(entry.kind,ability.id,def),head=document.createElement('b');head.textContent=ability.label+' · '+type;box.append(head);
      const saved = savedBuild(entry, ability.id); // Display the same validated build the attack uses.
      let previousRankValid = true; // Prevent editing ranks after a missing or newly incompatible choice.
      for(let rank=1;rank<=5;rank++){
        const select=document.createElement('select');select.style.cssText='min-width:0;width:100%;min-height:44px';
        select.setAttribute('aria-label', ability.label+' mastery rank '+rank); // Identifies each control to keyboard and assistive navigation.
        const placeholder=document.createElement('option');placeholder.value='';placeholder.textContent='Rank '+rank+' — '+(rank>rankFor(entry)?'Level '+rank*6+' required':'Choose mastery');select.append(placeholder);
        const choices=available(type,ability.id,rank);
        for(const option of choices){const el=document.createElement('option');el.value=option.effectId;el.textContent=option.label;select.append(el);}
        select.value=saved?.[rank]||'';
        select.disabled=entry.lifeStage==='baby'||rank>rankFor(entry)||!previousRankValid;
        previousRankValid=previousRankValid&&choices.some(option=>option.effectId===select.value);
        select.addEventListener('change',()=>{
          if(select.disabled||!choices.some(o=>o.effectId===select.value))return;
          const builds=entry.companionMasteries||{},old=saved||{};
          entry.companionMasteries={...builds,[ability.id]:{...old,[rank]:select.value}};progression.saveStable?.();
          // Re-render the local panel to expose the next rank without closing the expanded Stable card.
          const parent=box.parentNode; // Preserve the editor's position among sibling perk and debug controls.
          const next=box.nextSibling;
          box.remove();
          if(parent){const replacement=appendUI(parent,entry,abilities,progression,def);if(next)parent.insertBefore(replacement,next);}
        });
        box.append(select);
      }
    }
    panel.append(box);
    return box;
  }
  window.AnimalAttackMastery={typeFor,row,validLesson,registerItems,discoverLessonEffects,rankFor,configureWild,rollLoot,effects,stat,modifyHit,applyAccepted,applyDirect,appendUI};
})();
