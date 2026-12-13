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
  add(defaults[0],'Standard Opener',roles[0]);
  add('comboAdvancingStrike','Advancing Strike',roles[0],{coneScale:.8,rangeScale:1.1,impacts:[hit(.95,1.3)],staminaScale:1.1});
  add('comboBroadStrike','Broad Strike',roles[0],{coneScale:1.7,rangeScale:.85,impacts:[hit(.9,.7)]});
  add('comboRapidOpener','Rapid Opener',roles[0],{coneScale:.8,cadenceScale:.65,staminaScale:1.15,impacts:[hit(.5,.35,.5,.45),hit(.5,.5,.5,.65)]});
  add(defaults[1],'Standard Follow-up',roles[1]);
  add('comboDoubleStrike','Double Strike',roles[1],{cadenceScale:.6,staminaScale:1.15,impacts:[hit(.5,.35,.5,.45),hit(.5,.5,.5,.7)]});
  add('comboTripleStrike','Triple Strike',roles[1],{coneScale:.8,cadenceScale:.48,staminaScale:1.3,impacts:[hit(.3,.35,.3,.35),hit(.3,.5,.3,.45),hit(.4,.65,.4,.7)]});
  add('comboWhirl','Whirl',roles[1],{geometry:'circle',rangeScale:.85,cadenceScale:1.2,staminaScale:1.25,impacts:[hit(.85,.25,1,.8)]});
  add('comboDrivingStrike','Driving Strike',roles[1],{coneScale:1.1,rangeScale:1.1,impacts:[hit(1,1.4,1,.8)],staminaScale:1.15});
  add(defaults[2],'Standard Finisher',roles[2]);
  add('comboGroundbreaker','Groundbreaker',roles[2],{geometry:'circle',rangeScale:.8,cadenceScale:1.2,staminaScale:1.3,footingScale:1.35,impacts:[hit(.9,.2,1,.85)]});
  add('comboCyclone','Cyclone',roles[2],{geometry:'circle',rangeScale:1.1,cadenceScale:1.35,staminaScale:1.45,impacts:[hit(.85,.25,1,1.1)]});
  add('comboFinalBarrage','Final Barrage',roles[2],{cadenceScale:.55,staminaScale:1.35,impacts:[hit(.25,.35,.25,.2),hit(.25,.5,.25,.3),hit(.5,.65,.5,.75)]});
  add('comboCrushingStrike','Crushing Strike',roles[2],{coneScale:.75,cadenceScale:1.25,staminaScale:1.25,impacts:[hit(1.2,.8,1,1.2)]});
  const discoverySources=Object.freeze(['buriedTreasure','gulletFish']); // Temporary distribution policy, independent of saved unlocks.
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
  window.ComboManeuvers=Object.freeze({roles,defaults,get,list,isManual,canSelect,normalize,rollDiscovery,discoverySources});
})(window);
