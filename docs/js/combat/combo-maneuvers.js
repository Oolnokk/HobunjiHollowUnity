// Custom combo catalog. Existing combat-combo.js still owns default attack execution.
(function installComboManeuvers(window) {
  'use strict';
  const roles=Object.freeze(['opener','followUp','finisher']); // Stable save slot identifiers.
  const defaults=Object.freeze(['comboStandardOpener','comboStandardFollowUp','comboStandardFinisher']); // Existing authored attacks.
  const definitions=new Map(); // Immutable catalog shared by loadout, manuals, and eventual executor.
  function hit(damage=1,lunge=1,effect=1,knockback=1){return {damage,lunge,effect,knockback};}
  function add(id,label,role,options={}){
    const impacts=Object.freeze((options.impacts||[hit()]).map(h=>Object.freeze({...h}))); // Per-impact budgets relative to the existing slot.
    definitions.set(id,Object.freeze({id,label,role,isDefault:defaults.includes(id),geometry:'cone',coneScale:1,rangeScale:1,cadenceScale:1,staminaScale:1,footingScale:1,...options,impacts,forms:Object.freeze(['sweep','thrust'])}));
  }
  // Multipliers are relative to the standard attack in the same stage and weapon form.
  // Multi-impact damage is a total budget, not a per-hit bonus; fixed effect budgets stay at one.
  add(defaults[0],'Standard Opener',roles[0],{benefit:'Reliable, inexpensive opening hit.',drawback:'No specialized reach, speed or area advantage.'});
  add('comboAdvancingStrike','Advancing Strike',roles[0],{coneScale:.75,rangeScale:1.1,impacts:[hit(.8,1.5,1,.85)],staminaScale:1.1,
    benefit:'50% longer lunge and 10% greater reach.',drawback:'20% less damage, narrower aim and 10% more Stamina.'});
  add('comboBroadStrike','Broad Strike',roles[0],{coneScale:1.85,rangeScale:.75,impacts:[hit(.85,.6,1,.8)],
    benefit:'85% wider attack angle for catching nearby enemies.',drawback:'25% less reach, 40% shorter lunge and 15% less damage.'});
  add('comboRapidOpener','Rapid Opener',roles[0],{coneScale:.85,cadenceScale:.46,staminaScale:1.15,impacts:[hit(.4,.35,.5,.35),hit(.45,.55,.5,.55)],
    benefit:'First hit arrives 54% sooner; two chances to connect and finish opening the combo quickly.',drawback:'15% less total damage, shorter total lunge and 15% more Stamina.'});
  add(defaults[1],'Standard Follow-up',roles[1],{benefit:'Reliable damage and Stamina economy.',drawback:'No specialized pursuit, area or extra-hit advantage.'});
  add('comboDoubleStrike','Double Strike',roles[1],{coneScale:.85,rangeScale:.95,cadenceScale:.72,staminaScale:1.3,impacts:[hit(.55,.35,.5,.35),hit(.6,.6,.5,.55)],
    benefit:'Two strikes deal 15% more total damage if both connect; first hit arrives sooner.',drawback:'30% more Stamina, narrower aim and 44% longer time to deliver both hits.'});
  add('comboTripleStrike','Triple Strike',roles[1],{coneScale:.85,cadenceScale:.58,staminaScale:1.35,impacts:[hit(.25,.35,.3,.25),hit(.3,.5,.3,.3),hit(.35,.75,.4,.4)],
    benefit:'Three opportunities to reconnect, with progressively longer lunges and 60% more total potential travel.',drawback:'10% less total damage, 35% more Stamina and 74% longer time to deliver all hits.'});
  add('comboWhirl','Whirl',roles[1],{geometry:'circle',rangeScale:.8,cadenceScale:1.25,staminaScale:1.25,impacts:[hit(.7,.2,1,.7)],
    benefit:'Full-circle attack catches enemies surrounding you.',drawback:'30% less damage, shorter reach and lunge, slower strike and 25% more Stamina.'});
  add('comboDrivingStrike','Driving Strike',roles[1],{coneScale:.8,rangeScale:1.2,cadenceScale:1.15,impacts:[hit(.9,1.65,1,.6)],staminaScale:1.2,
    benefit:'65% longer lunge, 20% greater reach and reduced knockback to stay close for the finisher.',drawback:'Narrower aim, 10% less damage, slower strike and 20% more Stamina.'});
  add(defaults[2],'Standard Finisher',roles[2],{benefit:'Reliable single-hit Death Mark and balanced recovery, damage and cost.',drawback:'No specialized area, Footing or burst-damage advantage.'});
  add('comboGroundbreaker','Groundbreaker',roles[2],{geometry:'circle',rangeScale:.75,cadenceScale:1.3,staminaScale:1.3,footingScale:1.85,impacts:[hit(.75,.15,1,.4)],
    benefit:'Close circular impact with about 39% more damage-derived Footing pressure and little knockback.',drawback:'25% less Health damage and reach, minimal lunge, slower strike and 30% more Stamina.'});
  add('comboCyclone','Cyclone',roles[2],{geometry:'circle',rangeScale:1.05,cadenceScale:1.45,staminaScale:1.5,impacts:[hit(.7,.2,1,1.25)],
    benefit:'Wide full-circle finisher with 25% more knockback to clear a crowd.',drawback:'30% less damage, 50% more Stamina, little forward travel and 45% slower timing.'});
  add('comboFinalBarrage','Final Barrage',roles[2],{coneScale:.9,cadenceScale:.65,staminaScale:1.45,impacts:[hit(.25,.25,.25,.15),hit(.35,.4,.25,.2),hit(.65,.6,.5,.55)],
    benefit:'Three escalating strikes deal 25% more total damage if all connect, with progressive lunges.',drawback:'45% more Stamina, nearly twice the time to deliver all hits, less total knockback; only the final hit grants a Death Mark.'});
  add('comboCrushingStrike','Crushing Strike',roles[2],{coneScale:.65,rangeScale:.9,cadenceScale:1.35,staminaScale:1.3,impacts:[hit(1.35,.75,1,1.15)],
    benefit:'35% more damage and 15% more knockback in a single powerful impact.',drawback:'35% narrower aim, shorter reach and lunge, 35% slower timing and 30% more Stamina.'});
  // Reuse the existing weapon-neutral quick-attack keyframes, preserving their authored grip and reach envelope.
  const poseDonors = Object.freeze({
    comboAdvancingStrike:'mercySpike', comboBroadStrike:'backstabFlick',
    comboRapidOpener:'opportunistJab', comboDoubleStrike:'crossStrike',
    comboTripleStrike:'opportunistJab', comboWhirl:'backstabFlick',
    comboDrivingStrike:'reelingStrike', comboGroundbreaker:'crushingCorner',
    comboCyclone:'reelingStrike', comboFinalBarrage:'retaliator',
    comboCrushingStrike:'crushingCorner',
  }); // One donor per technique, resolved to its authored sweep or thrust counterpart.
  function poseFor(id, form) {
    const donor=poseDonors[id]; // Donor forms are already independently authored and use the shared melee spacing calibration.
    if (!donor || !['sweep','thrust'].includes(form)) return null;
    const api=window.AttackPoseTemplates;
    const templateId=api?.quickTemplateId(donor,form==='sweep'?'swingCombo':'pokeCombo');
    const result=templateId && api.poseFor(templateId);
    if(!result) return null;
    result.dirSign=1; // Gameplay and editor own mirroring; donor-specific backhand hints must not double-mirror.
    if(id==='comboWhirl'||id==='comboCyclone'){
      // One full turn during the strike phase, using the existing unwrapped bodyYaw channel.
      result.windup.bodyYaw=-180; result.strike.bodyYaw=180;
      if(form==='thrust'){result.windup.z=-.12;result.strike.z=.26;result.windup.yaw=35;result.strike.yaw=8;}
      if(id==='comboCyclone'){result.windup.y=.19;result.strike.y=.15;result.windup.bodySink=8;result.strike.bodySink=12;}
    }else if(id==='comboGroundbreaker'){
      result.windup.y=.27;result.strike.y=.015;result.strike.pitch=form==='sweep'?65:48;
      result.strike.bodySink=18;result.strike.path='overhead';
    }else if(id==='comboTripleStrike'){
      result.windup.bodyYaw*=.72;result.strike.bodyYaw*=.8; // Shorter chamber for three fast repetitions.
    }else if(id==='comboFinalBarrage'){
      result.windup.bodySink=12;result.strike.bodySink=8;
    }else if(id==='comboCrushingStrike'){
      result.windup.bodySink=7;result.strike.bodySink=16;
    }
    return result;
  }
  function impactStep(baseStep, maneuver, index) {
    if(!maneuver || maneuver.isDefault) return baseStep;
    const impact=maneuver.impacts[index]; // One immutable budget entry shared by runtime and editor.
    if(!impact) return baseStep;
    const final=index===maneuver.impacts.length-1;
    const circular=maneuver.geometry==='circle';
    const spin=maneuver.id==='comboWhirl'||maneuver.id==='comboCyclone';
    const total=(baseStep.windupS+baseStep.strikeS)*maneuver.cadenceScale;
    return {...baseStep, name:maneuver.label, damageMul:baseStep.damageMul*impact.damage,
      knockbackMul:baseStep.knockbackMul*impact.knockback,rangeMul:baseStep.rangeMul*maneuver.rangeScale,
      halfConeDeg:circular?180:baseStep.halfConeDeg*maneuver.coneScale,lungeMul:baseStep.lungeMul*impact.lunge,
      staminaCost:baseStep.staminaCost*maneuver.staminaScale,
      windupS:spin?total*.35:baseStep.windupS*maneuver.cadenceScale,
      strikeS:spin?total*.65:baseStep.strikeS*maneuver.cadenceScale,
      holdS:(baseStep.holdS||0)*(final?maneuver.cadenceScale:0),
      returnS:final?(baseStep.returnS||0)*maneuver.cadenceScale:0,
      heavy:baseStep.heavy&&final};
  }
  const discoverySources=Object.freeze(['buriedTreasure','gulletFish','banditChest']); // Bandit camp and fort chests share one reward source; ordinary enemies and ruins remain excluded.
  function get(id){return definitions.get(id)||null;}
  function list(role){return [...definitions.values()].filter(d=>role==null||d.role===role);}
  function isManual(id){const d=get(id);return !!d&&!d.isDefault;}
  function canSelect(id,role,learned=()=>false){const d=get(id);return !!d&&d.role===role&&(d.isDefault||learned(id)===true);}
  function normalize(saved,learned=()=>false){return roles.map((role,i)=>canSelect(saved?.[i],role,learned)?saved[i]:defaults[i]);}
  function rollDiscovery(source,random=Math.random,learned=()=>false){
    if(!discoverySources.includes(source)||typeof random!=='function')return null;
    const pool=list().filter(d=>!d.isDefault&&!learned(d.id)); // Never intentionally repeat an already learned lesson.
    if(!pool.length)return null;
    const roll=Number(random()); // Seeded callers own the random stream.
    return Number.isFinite(roll)&&roll>=0&&roll<1?pool[Math.floor(roll*pool.length)].id:null;
  }
  window.ComboManeuvers=Object.freeze({roles,defaults,get,list,isManual,canSelect,normalize,rollDiscovery,discoverySources,poseFor,impactStep});
})(window);
