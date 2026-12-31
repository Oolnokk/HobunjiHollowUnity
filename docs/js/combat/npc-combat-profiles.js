/* Encounter-owned named NPC combat. No polling or changes to civilian schedules. */
(() => {
  'use strict';
  const slots = { tap1: ['swingCombo','pokeCombo'], tap2: ['exhaustCutter','backstabFlick','mercySpike','opportunistJab','balanceBreaker','crossStrike','groundingStrike','momentumBreaker','retaliator','reelingStrike','crushingCorner','bloodiedResolve'], hold1: ['chargedBreaker','acceleratingFlurry'], hold2: ['counterShield'] }; // AI-supported player technique IDs.
  const defaults = {
    oddclaw_unumanuk: { enabled:true, weaponKey:'hatchet', weaponMastery:3, loadout:{tap1:'swingCombo',tap2:'backstabFlick',hold1:'chargedBreaker'}, masteries:{swingCombo:[0,1,0],backstabFlick:[0,1,0],chargedBreaker:[0,0,0]} },
    spearhead_unumanuk: { enabled:true, weaponKey:'fishingspear', weaponMastery:5, loadout:{tap1:'pokeCombo',tap2:'exhaustCutter',hold1:'chargedBreaker',hold2:'counterShield'}, masteries:{pokeCombo:[0,1,0,0,2],exhaustCutter:[0,1,1],chargedBreaker:[0,1,0]} }
,
    // Close-range ambusher: paired daggers, reach, lunge and bleeding on openings.
    takua_ao_hakaru: {"enabled":true,"weaponKey":"dagger_nativeCopper","weaponMastery":4,"loadout":{"tap1":"pokeCombo","tap2":"backstabFlick","hold2":"counterShield"},"masteries":{"pokeCombo":[0,1,2,2],"backstabFlick":[0,1,2,2],"counterShield":[0,1]}},
    // Blunt rogue: paired kylies, stamina pressure and knockback, not Taku'a's blade style.
    namui_u_hakaru: {"enabled":true,"weaponKey":"kylie_nativeCopper","weaponMastery":4,"loadout":{"tap1":"swingCombo","tap2":"exhaustCutter","hold1":"chargedBreaker"},"masteries":{"swingCombo":[1,1,0,1],"exhaustCutter":[1,1,0,1],"chargedBreaker":[1,1,0]}},
    // Former Imperial Jungleer: paired dagger-swords and veteran precision.
    furunji_funji: {"enabled":true,"weaponKey":"daggerSword_nativeCopper","weaponMastery":5,"loadout":{"tap1":"swingCombo","tap2":"mercySpike","hold1":"chargedBreaker","hold2":"counterShield"},"masteries":{"swingCombo":[0,1,2,1,2],"mercySpike":[0,1,2,1,2],"chargedBreaker":[0,1,2,1,2],"counterShield":[0,1]}},
    // Smith: work hammer, bruising, forceful swings and heavy finishing blows.
    sloomi: {"enabled":true,"weaponKey":"workhammer_nativeCopper","weaponMastery":4,"loadout":{"tap1":"swingCombo","tap2":"mercySpike","hold1":"chargedBreaker"},"masteries":{"swingCombo":[0,1,2,2],"mercySpike":[0,1,2,2],"chargedBreaker":[0,1,2,0]}},
    // Excavator: pick-shovel thrusts, stamina attrition and economical form.
    nashka_khibu: {"enabled":true,"weaponKey":"pickshovel_nativeCopper","weaponMastery":4,"loadout":{"tap1":"pokeCombo","tap2":"exhaustCutter","hold1":"chargedBreaker","hold2":"counterShield"},"masteries":{"pokeCombo":[1,0,0,1],"exhaustCutter":[1,0,0,1],"chargedBreaker":[1,1,0,1],"counterShield":[1,1]}}
  }; // Authored combatants only; record.combatProfile can override or disable each.
  const active = new Map(), pending = new Set(); // Encounter lifetime, not persistent NPC state.
  let deps, lastError = ''; // Engine adapter and mobile diagnostic.
  function resolve(record, toolDefs) {
    if (!record?.id || record.dead || record.deceased || String(record.role || '').includes('deceased')) return null;
    const raw = record.combatProfile ?? defaults[record.id];
    if (!raw?.enabled) return null;
    const item = toolDefs?.[raw.weaponKey], rank = raw.weaponMastery;
    if (!item?.slots?.includes('weapon') || !Number.isInteger(rank) || rank < 0 || rank > 5) throw Error('Invalid NPC weapon/mastery: '+record.id);
    const tag = item.dmgType || 'sharp', loadout = {}, effects = {}; // Fixed weapon and precompiled ability effects.
    const statKeys = ['damageMul','rangeMul','lungeMul','knockbackMul','staminaCostMul'];
    for (const [slot, allowed] of Object.entries(slots)) {
      const ability = raw.loadout?.[slot] ?? null;
      if ((slot === 'tap1' || ability !== null) && !allowed.includes(ability)) throw Error('Unsupported NPC '+slot+': '+ability);
      loadout[slot] = ability;
    }
    for (const [ability, choices] of Object.entries(raw.masteries || {})) {
      if (!Object.values(loadout).includes(ability) || !Array.isArray(choices) || choices.length > rank) throw Error('Invalid NPC mastery track: '+ability);
      const rows = window.CombatProgression?.getTree(ability,tag);
      const effect = {stats:{},afflictions:{},quickBonusAfflictions:{}}; // Shared catalog, no player save mutations.
      const merge = (dest, values) => { for (const [key,value] of Object.entries(values || {})) dest[key]=(dest[key] || 0)+value; };
      choices.forEach((choice,i) => {
        const progression = window.CombatProgression; // NPC numeric choices retain the original persisted index identities.
        const node = Number.isInteger(choice) && (progression?.getOptionBySavedIndex ? progression.getOptionBySavedIndex(ability,tag,i+1,choice) : rows?.[i]?.[choice]);
        if (!node && progression?.isRetiredSavedIndex?.(ability, tag, i+1, choice)) return; // Obsolete effects are inert; preserve the rest of the authored profile.
        if (!node) throw Error('Invalid NPC mastery choice: '+ability+' rank '+(i+1));
        if (node.quickBonusDebuff || node.quickBonusInstantEffect || Object.keys(node.stat || {}).some(key => !statKeys.includes(key) || (ability==='counterShield' && !['damageMul','rangeMul','knockbackMul'].includes(key)))) throw Error('NPC AI cannot execute this mastery: '+ability+' rank '+(i+1));
        merge(effect.stats,node.stat); merge(effect.afflictions,node.afflictions); merge(effect.quickBonusAfflictions,node.quickBonusAfflictions);
      });
      effects[ability]=effect;
    }
    return {weaponKey:raw.weaponKey,weaponMastery:rank,attackTag:tag,loadout,effects};
  }
  // NPCs and named encounters share the same executable effect-map format. Select only mastery rows supported by the NPC adapter.
  function rollClassMasteries(combatClass, loadout, rank, tag, random) {
    const template = window.PerkSystem?.ENEMY_COMBAT_CLASSES?.[combatClass], progression = window.CombatProgression;
    if (!template || !progression?.getTree) return null;
    const choices = {}, effects = {}; // Compiled once per generated weapon/profile, never touches player progression.
    const supported = ['damageMul','rangeMul','lungeMul','knockbackMul','staminaCostMul'];
    const merge = (dest,values) => { for(const [key,value] of Object.entries(values||{})) dest[key]=(dest[key]||0)+value; };
    for (const ability of [loadout.tap1,loadout.tap2,loadout.hold1,loadout.hold2].filter(Boolean)) {
      const rows = progression.getTree(ability,tag);
      if (!rows) continue;
      const effect={stats:{},afflictions:{},quickBonusAfflictions:{}};
      const track=[]; // Exposed to diagnostics; rows are consecutive and match the actual catalog.
      for (let index=0;index<Math.min(5,Math.max(0,rank),rows.length);index++) {
        const pool=rows[index].filter(node=>!node.quickBonusDebuff&&!node.quickBonusInstantEffect
          && Object.keys(node.stat||{}).every(key=>supported.includes(key)&&(ability!=='counterShield'||['damageMul','rangeMul','knockbackMul'].includes(key))));
        if (!pool.length) { track.push(null); continue; } // Unsupported rows cannot prevent later executable mastery choices.
        const weights=pool.map(node=>1+Object.keys(node.stat||{}).reduce((sum,key)=>sum+(template.masteryStats.includes(key)?4:0),0)
          + [...Object.keys(node.afflictions||{}),...Object.keys(node.quickBonusAfflictions||{})].reduce((sum,key)=>sum+(template.masteryAfflictions.includes(key)?4:0),0));
        let roll=Math.max(0,Math.min(.999999,Number(random())||0))*weights.reduce((sum,v)=>sum+v,0);
        let picked=pool[pool.length-1];
        for(let j=0;j<pool.length;j++){roll-=weights[j];if(roll<0){picked=pool[j];break;}}
        track.push(picked.effectId||picked.label);
        merge(effect.stats,picked.stat);merge(effect.afflictions,picked.afflictions);merge(effect.quickBonusAfflictions,picked.quickBonusAfflictions);
      }
      choices[ability]=track;effects[ability]=effect;
    }
    return {choices,effects};
  }
  function scale(def,ability,key) { return Math.max(0,1+(def.npcCombatMasteryEffects?.[ability]?.stats?.[key] || 0)); }
  function afflictions(def,ability,base,bonus=false) {
    const effect=def.npcCombatMasteryEffects?.[ability];
    if (!effect) return base;
    const result={...base}; // Keep the humanoid weapon's ordinary affliction contribution.
    for (const [key,value] of Object.entries(effect.afflictions)) result[key]=(result[key]||0)+value;
    if (bonus) {
      const quick = window.Combat?.quickAttackData; // Named NPCs use the same primary-condition mastery curve as players.
      const condition = quick?.TECHNIQUES?.[ability]?.condKey;
      const power = (quick?.BONUS_EFFECT_POWER_MULTIPLIER ?? 2) * (quick?.conditionMasteryPower?.(condition) ?? 1);
      for (const [key,value] of Object.entries(effect.quickBonusAfflictions)) result[key]=(result[key]||0)+value*power;
    }
    return result;
  }
  async function spawn(id,practice) {
    if (!deps || typeof id!=='string' || !practice || practice.area!==deps.getArea() || !Number.isFinite(practice.c) || !Number.isFinite(practice.r) || pending.has(id) || active.has(id)) return null;
    pending.add(id);
    try {
      const actor=await deps.spawnTarget(practice,id);
      if (!actor) return null;
      if (deps.getArea()!==practice.area) { deps.removeTarget(actor); return null; }
      active.set(id,actor); lastError='';
      window.__farmLog?.('[npc combat] '+id+' ready','combat');
      return actor;
    } catch(error) { lastError=String(error?.message || error); window.__farmLog?.('[npc combat] '+lastError,'combat'); throw error; }
    finally { pending.delete(id); }
  }
  function detach(actor) { if (active.get(actor?.npcId)===actor) active.delete(actor.npcId); }
  function release(actor) { if (!actor || active.get(actor.npcId)!==actor) return false; detach(actor); deps.removeTarget(actor); return true; }
  function activate(actor, enabled=true) {
    if (!actor || active.get(actor.npcId)!==actor) return false;
    if (!enabled) { actor._banditAction?.cancel(); actor._banditAction=null; window.BanditCombat?.cancelLunge?.(actor); window.BanditCombat?.finishAction?.(actor); window.Combat?.telegraph?.cancel?.(actor); } // Stop prepared charges, airborne movement and telegraphs when the encounter pauses.
    actor.combatTutorialHostile=!!enabled; return true;
  }
  window.NpcCombatProfiles={init:adapter=>{deps=adapter;},resolve,rollClassMasteries,scale,afflictions,spawn,activate,release,detach,diagnostics:()=>({active:[...active.keys()],pending:[...pending],lastError})};
})();
