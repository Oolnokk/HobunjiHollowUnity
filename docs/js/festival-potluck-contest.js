// Gorkunash's seeded seven-day contest. FestivalSystem owns its saved roster and contribution.
(() => {
  'use strict';
  const HELM_ID = 'replica_bzabag_helm'; // Used by the Hreesh doorstep reward and the cosmetic catalog.
  const DAYS = 7; // One week of six NPC pots plus the player's seventh pot.
  const SPICES = Object.freeze(['travelSpice', 'drySeasonSpice', 'cloudSaffron', 'starpepper', 'nightCardamom']); // Imported seasoning available to wealthy cooks and Engh-sho.
  const MOTHERS = new Set(['gikali_ginju', 'aliri_ginju', 'dzahiri_khibu', 'kinami_kunji']); // Authored family elders with a raised minimum.
  const GRANDMOTHERS = new Set(['teacup_unumanuk']); // Most experienced competitors have the highest quality floor.
  let rewardDeps = null; // Current member's FestivalSystem gear grant/save bridge.
  const hash = value => { let h = 2166136261; for (const ch of String(value)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return h >>> 0; };
  function random(seed) {
    let x = hash(seed) || 1; // Local seeded RNG; menu opening/reloading cannot reroll a rival.
    return () => { x += 0x6D2B79F5; let t = Math.imul(x ^ x >>> 15, 1 | x); t ^= t + Math.imul(t ^ t >>> 7, 61 | t); return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  }
  function dates(year, record) {
    if (Number.isInteger(record?.startDay) && record.startDay>=year*336 && record.startDay<(year+1)*336 && record.endDay === record.startDay+DAYS)
      return {startDay:record.startDay,endDay:record.endDay};
    const def = window.FestivalCalendar?.get?.('gorkunash');
    // Undated historical contests were authored for Highheat 8.
    const startDay = year*336 + (record || !def ? 4*28+7 : window.FestivalCalendar.ordinal(def.month,def.day)-1);
    return {startDay,endDay:startDay+DAYS};
  }
  function processingDepth(key, defs, seen = new Set()) {
    if (!key || seen.has(key) || seen.size > 8) return 0;
    const def = defs?.[key] || {};
    const prototype = window.HobunjiCookingData?.items?.[key] || {};
    const tier = def.cookingProcessingTier || prototype.processingTier || 'raw';
    const sourceKeys = Array.isArray(def.ingredientKeys)&&def.ingredientKeys.length?def.ingredientKeys:Array.isArray(def.giftIngredientKeys)?def.giftIngredientKeys:[]; // Legacy processing metadata may be absent or malformed.
    const direct=sourceKeys.filter(x=>typeof x==='string'&&x&&x!==key);
    const processed = tier !== 'raw' || !!def.isCookedFood || direct.length > 0;
    if (!processed) return 0;
    const visited = new Set(seen); visited.add(key);
    return 1 + (direct.length ? Math.max(...direct.map(input => processingDepth(input, defs, visited))) : 0);
  }
  function ingredientRarity(key, defs, recorded = null) {
    const saved = Number(recorded); // Saved source factors survive future economy tuning without rewriting historical scores.
    if (recorded != null && Number.isFinite(saved) && saved >= 1) return saved;
    const live = window.ItemAcquisitionRarity?.foodRarity?.(key, defs)?.factor;
    return Number.isFinite(live) && live >= 1 ? live : 1; // Unknown provenance stays neutral.
  }
  function processingMultiplier(key, defs, recorded = null) {
    return Number.isFinite(recorded) && recorded>=1 && Number.isInteger(Math.log2(recorded))
      ? recorded : 2 ** processingDepth(key,defs);
  }
  function ingredientPoints(key, stars, defs, recordedRarity = null, recordedProcessing = null) {
    const quality = Math.max(1, Math.min(5, Math.trunc(Number(stars) || 1)));
    const rarity = ingredientRarity(key, defs, recordedRarity);
    return Math.round(quality * processingMultiplier(key,defs,recordedProcessing) * rarity * 100) / 100;
  }
  function scoreIngredients(entries, defs) {
    const total = (entries || []).reduce((sum, item) => sum + ingredientPoints(item.key, item.stars, defs, item.rarityMultiplier, item.processingMultiplier), 0);
    return Math.round(total * 100) / 100; // Fractional rarity points are preserved with a stable two-decimal contest total.
  }
  function scoreCooked(def, stars, defs) {
    if (!def) return 0;
    if (Number.isFinite(def.festivalContestScore)) return Math.max(0, Math.round(def.festivalContestScore * 100) / 100); // Do not discard the player's fractional rarity bonus.
    const entries = Array.isArray(def.festivalIngredientQuality) && def.festivalIngredientQuality.length ? def.festivalIngredientQuality
      : (def.ingredientKeys || []).map(key => ({ key, stars }));
    return entries.length ? scoreIngredients(entries, defs) : Math.max(1, Math.min(5, Number(stars) || 1));
  }
  function ingredientDefinition(key, defs) {
    const authored = window.HobunjiCookingData?.items?.[key] || {}; // Cooking's prototype source remains available before registerIngredientItems runs.
    const runtime = defs?.[key] || {}; // Live cooking rules override authored defaults when equipment/processing updates an ingredient.
    return { ...runtime, label:runtime.label || authored.name || key, icon:runtime.icon || '🥕',
      cookingPrimaryEffect:runtime.cookingPrimaryEffect || authored.primaryEffect,
      cookingBaseBoost:runtime.cookingBaseBoost ?? authored.baseBoost ?? 1,
      cookingProcessingTier:runtime.cookingProcessingTier || authored.processingTier || 'raw',
      cookingDefaultStars:runtime.cookingDefaultStars || 3 };
  }
  function ingredientEffects(key, stars, defs) {
    const def = ingredientDefinition(key, defs); // Exactly the definition the cooking UI uses for its ingredient contribution.
    const canonical = window.CookingSystem?.ingredientEffectTotals?.(def, stars);
    if (canonical) return canonical; // No separate balancing math when cooking is initialized.
    if (def.foodEffects && Object.keys(def.foodEffects).length) return window.CookingSystem?.normalizeFoodEffects?.(def.foodEffects) || { ...def.foodEffects };
    if (!def.cookingPrimaryEffect) return {};
    const data = window.HobunjiCookingData;
    const tier = data?.processingTiers?.[def.cookingProcessingTier] || data?.processingTiers?.raw || { multiplier:1 };
    const quality = Math.max(1,Math.min(5,Math.round(Number(stars) || Number(def.cookingDefaultStars) || 3)));
    const effect = window.CookingSystem?.canonicalFoodEffectKey?.(def.cookingPrimaryEffect) || def.cookingPrimaryEffect; // Fallback uses the same effect identity as Cooking when it is available.
    return { [effect]:Math.max(1,Math.ceil(def.cookingBaseBoost * (1+(quality-1)/2) * (tier.multiplier || 1))) };
  }
  function mealEffects(ingredients, defs) {
    const effects = {}; // Used both by meal previews and actual festival buffs after the first bite.
    for (const entry of ingredients || []) {
      if (entry.contributesEffects === false) continue; // Recipe-specific structural ingredients count for judging but never grant a cooking buff.
      for (const [effect, amount] of Object.entries(ingredientEffects(entry.key,entry.stars,defs)))
        effects[effect] = (effects[effect] || 0) + amount;
    }
    return effects;
  }
  function ingredientBreakdown(ingredients, defs) {
    return (ingredients || []).map(entry => {
      const def = ingredientDefinition(entry.key,defs);
      const stars = Math.max(1,Math.min(5,Math.trunc(Number(entry.stars) || 1)));
      const processing = processingMultiplier(entry.key,defs,entry.processingMultiplier); // The existing doubled processing factor remains separately inspectable.
      const rarityMultiplier = ingredientRarity(entry.key,defs,entry.rarityMultiplier); // Prefer frozen cooking/contest source rarity over recalculating older scores.
      const multiplier = Math.round(processing * rarityMultiplier * 10000) / 10000; // Display-only combined multiplier; score uses full precision.
      const raritySource = entry.rarityMultiplier != null ? 'saved' : 'current estimate'; // Mobile inspector distinguishes archived values from inferred ones.
      return {key:entry.key,label:def.label,icon:def.icon,stars,multiplier,processingMultiplier:processing,rarityMultiplier,raritySource,
        points:ingredientPoints(entry.key,stars,defs,entry.rarityMultiplier,entry.processingMultiplier),
        contributesEffects:entry.contributesEffects !== false,
        effects:entry.contributesEffects === false ? {} : ingredientEffects(entry.key,stars,defs)};
    });
  }
  function profileFor(rec) {
    const id = String(rec?.id || '').toLowerCase();
    const species = String(rec?.speciesId || rec?.species || '').trim().toLowerCase().replace(/[\s_]+/g,'-');
    const role = String(rec?.role || rec?.occupation || rec?.job || '').toLowerCase();
    if (id === 'harkharash' || id.includes('kharkanash') || /surveyor/.test(role)) return 'surveyor';
    if (id === 'jubmir') return 'trader';
    if (id === 'hreesh') return 'innkeeper';
    if (id === 'sloomi' || species === 'mashtzarr' || species === 'mammakh' || species === 'mammakhbuur') return 'highland';
    if (id.includes('ginju')) return 'ginju';
    if (species === 'kenkari' || species === 'rakakoan') return 'kenkari';
    if (species === 'engh-sho' || species === 'harlyao') return 'engh-sho';
    if (/fish/.test(role)) return 'kenkari';
    if (/farm|gardener|grower/.test(role)) return 'ginju';
    if (/trade|merchant/.test(role)) return 'trader';
    return 'town';
  }
  const MENUS = Object.freeze({
    'ginju': [
      { name:'Harvest Vegetable Medley', keys:['heftroot','garlink','ongyums','greenMustard','needlegrain'] },
      { name:'Ginju Garden Scramble', keys:['heftroot','ongyums','blackMustard','garlink','nelkEggs'] },
      { name:'Four-Vegetable Stew', keys:['heftroot','garlink','ongyums','greenMustard','blackMustard'] },
    ],
    'kenkari': [
      { name:'Archipelago Fish Chowder', keys:['riverFish','fishSauce','puktukMilk','heftroot'] },
      { name:'Kenkari Fish Noodles', keys:['cloudFish','fishSauce','needlegrainFlour'] },
      { name:'Island Fish Roast', keys:['riverFish','garlink','travelSpice'] },
    ],
    'engh-sho': [
      { name:'Spiced Nelk and Eggs', keys:['nelkMeat','nelkEggs','starpepper','puktukMilk','nelkMayonnaise'] },
      { name:'Nelk Roast with Imported Spices', keys:['nelkMeat','smokedMeat','nightCardamom','nelkEggs','nelkMayonnaise'] },
      { name:'Creamy Highland Meat Pot', keys:['nelkMeat','voorgAssMilk','cloudSaffron','nelkEggs','smokedMeat'] },
    ],
    'highland': [
      { name:'Cold-Plain Root and Meat Stew', keys:['heftroot','puktukMeat','puktukMilk','garlink'] },
      { name:'Snowfield Egg Chowder', keys:['nelkEggs','needlegrain','smokedMeat','puktukMilk'] },
      { name:'Highland Hearth Pot', keys:['heftroot','nelkMeat','needlegrainFlour','voorgAssMilk'] },
    ],
    'trader': [
      { name:'Caravan Spice Banquet', keys:['nelkMeat','cloudSaffron','nightCardamom','fishSauce'] },
      { name:'Five Lands Chowder', keys:['cloudFish','starpepper','puktukMilk','heftroot'] },
      { name:'Imported Spiced Noodles', keys:['needlegrainFlour','nelkMeat','travelSpice','cloudSaffron'] },
    ],
    'surveyor': [
      { name:'Extravagantly Prepared Supper', keys:['smokedMeat','fishSauce','uumkaoiiCheese','nelkMayonnaise','needlegrainFlour'] },
      { name:'Company Banquet Deluxe', keys:['smokedMeat','fishSauce','redberryJam','uumkaoiiCheese','nelkMayonnaise'] },
      { name:'Overworked Victory Stew', keys:['smokedMeat','nelkMayonnaise','fishSauce','uumkaoiiCheese','heftrootFlour'] },
    ],
    'innkeeper': [
      { name:'Hearth Special', keys:['smokedMeat','heftroot','nelkEggs','garlink','nelkMayonnaise'] },
      { name:'Finest Chowder', keys:['nelkMeat','puktukMilk','needlegrain','travelSpice','smokedMeat'] },
      { name:'Slow-Cooked Stew', keys:['smokedMeat','heftroot','ongyums','puktukMilk','fishSauce'] },
    ],
    'town': [
      { name:'Shared Hearth Supper', keys:['heftroot','nelkMeat','garlink','nelkEggs'] },
      { name:'Town Harvest Chowder', keys:['puktukMilk','needlegrain','garlink','smokedMeat'] },
      { name:'Festival Roast', keys:['nelkMeat','ongyums','travelSpice','heftroot'] },
    ],
  });
  function bounds(rec) {
    const id = String(rec.id || '').toLowerCase();
    const role = String(rec.role || rec.occupation || '').toLowerCase();
    if (GRANDMOTHERS.has(id) || rec.isGrandmother || /grandmother|grandma/.test(role)) return { min:27, max:40 };
    if (id === 'hreesh') return { min:23, max:38 };
    if (MOTHERS.has(id) || rec.isMother || /\bmother\b/.test(role)) return { min:16, max:36 };
    if (profileFor(rec) === 'surveyor') return { min:16, max:34 };
    return { min:7, max:34 };
  }
  function npcName(rec) {
    return String(rec?.name || rec?.displayName || rec?.id || 'Villager')
      .replace(/_[a-z]+$/i, '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  }
  // Cache reachable exact cent totals once per recipe during annual roster generation.
  function reachableScores(keys,defs,cache) {
    const signature=JSON.stringify(keys); // Recipe cache identity.
    if(cache.has(signature)) return cache.get(signature);
    let totals=new Map([[0,{ingredients:[],cost:0}]]); // One deterministic quality assignment per reachable score.
    for(const key of keys) {
      const rarityMultiplier=ingredientRarity(key,defs), processing=processingMultiplier(key,defs);
      const next=new Map();
      for(const [sum,assignment] of totals) for(let stars=1;stars<=5;stars++){
        const points=Math.round(ingredientPoints(key,stars,defs,rarityMultiplier,processing)*100);
        // Prefer balanced input qualities at equal scores instead of always choosing the first low-star prefix.
        const total=sum+points,cost=assignment.cost+(stars-3)**2;
        const previous=next.get(total);
        if(!previous||cost<previous.cost)next.set(total,{cost,ingredients:[...assignment.ingredients,{key,stars,rarityMultiplier,processingMultiplier:processing}]});
      }
      totals=next;
    }
    const scores=[...totals].map(([cents,assignment])=>({score:cents/100,ingredients:assignment.ingredients}));
    cache.set(signature,scores);
    return scores;
  }
  function mealFor(rec,seed,defs,cache) {
    const rng=random(seed), variants=MENUS[profileFor(rec)]||MENUS.town;
    const first=Math.floor(rng()*variants.length), limits=bounds(rec);
    const target=limits.min+Math.floor(rng()*(limits.max-limits.min+1)); // Seeded desired score.
    let best=null;
    for(let i=0;i<variants.length;i++){
      const selection=variants[(first+i)%variants.length];
      const allowed=selection.keys.filter(key=>defs?.[key]||window.HobunjiCookingData?.items?.[key]);
      const fallback=Object.keys(window.HobunjiCookingData?.items||{}).slice(0,4);
      const keys=allowed.length?allowed:(fallback.length?fallback:selection.keys);
      for(const candidate of reachableScores(keys,defs,cache)){
        const inBounds=candidate.score>=limits.min&&candidate.score<=limits.max;
        const distance=inBounds?Math.abs(candidate.score-target):1000+Math.max(limits.min-candidate.score,candidate.score-limits.max,0);
        if(!best||distance<best.distance||(distance===best.distance&&rng()<.3))best={...candidate,selection,distance,inBounds};
      }
      if(best?.inBounds)break;
    }
    const actual=best||{ingredients:[],score:0,selection:variants[first],inBounds:false};
    const selection=actual.selection;
    // Never invent points for impossible authored bounds; diagnostics expose such recipes.
    return {id:'npc:'+seed,npcId:rec.id,owner:npcName(rec),dish:selection.name,
      label:npcName(rec)+"'s "+selection.name,icon:'🍲',ingredients:actual.ingredients.map(item=>({...item})),
      score:actual.score,cap:limits.max,minimum:limits.min,boundsMet:actual.inBounds,foodEffects:mealEffects(actual.ingredients,defs)};
  }
  function buildDays(records,year,defs) {
    const candidates=[...new Map((records||[]).filter(rec=>rec?.id&&!rec.dead&&!rec.deceased).map(rec=>[rec.id,rec])).values()]
      .sort((a,b)=>a.id.localeCompare(b.id));
    const result=[], appearances=new Map(), cache=new Map(); // Annual fairness and score cache.
    for(let d=0;d<DAYS;d++){
      const rotated=candidates.map(rec=>({rec,count:appearances.get(rec.id)||0,seed:hash(year+':'+d+':'+rec.id)}))
        .sort((a,b)=>a.count-b.count||a.seed-b.seed||a.rec.id.localeCompare(b.rec.id)).map(item=>item.rec);
      result.push(rotated.slice(0,6).map((rec,i)=>{
        appearances.set(rec.id,(appearances.get(rec.id)||0)+1);
        return mealFor(rec,year+':'+d+':'+rec.id+':'+i,defs,cache);
      }));
    }
    return result;
  }
  function validDays(days,rivalCount=6) {
    return Number.isInteger(rivalCount)&&rivalCount>=1&&rivalCount<=6&&Array.isArray(days)&&days.length===DAYS
      &&Array.from(days).every(row=>Array.isArray(row)&&row.length===rivalCount
        &&Array.from(row).every(meal=>meal&&typeof meal.npcId==='string'&&meal.npcId&&Number.isFinite(meal.score)&&meal.score>=0)
        &&new Set(row.map(meal=>meal.npcId)).size===rivalCount); // Duplicated contestants cannot substitute for missing rivals.
  }
  function winner(entry,days,rivalCount=6) {
    return !!entry&&Number.isFinite(entry.score)&&entry.score>=0&&validDays(days,rivalCount)
      &&entry.score>=Math.max(...days.flat().map(meal=>meal.score));
  }
  function registerRewardVisit(deps, getContests, markRewarded, worldDay) {
    rewardDeps = deps;
    window.DoorstepVisits?.registerProvider?.({
      id:'gorkunash-potluck-prize', priority:15,
      next() {
        const contests = getContests() || {};
        const pending = Object.entries(contests).filter(([key,data]) => {
          const match = /^(\d+):gorkunash$/.exec(key);
          return match && worldDay() >= dates(Number(match[1]),data).endDay
            && data?.entry && !data.rewarded && !window.DoorstepVisits?.isDone?.('gorkunash-potluck:' + key)
            && winner(data.entry, data.days, data.rivalCount);
        }).sort((a,b)=>Number(b[0].split(':')[0])-Number(a[0].split(':')[0]));
        if (!pending.length) return null;
        const [event,data] = pending[0];
        const lines = [
          "There you are! I have the results of the Gorkunash potluck.",
          "Your " + data.entry.label + " earned " + data.entry.score + " points. That's the highest total of the whole week.",
          "It's a replica, mind you, but it's a fine one. The Replica Helm of Bzabag is yours. Wear it proudly!",
        ];
        return { key:'gorkunash-potluck:' + event, npcId:'hreesh', tree:{
          id:'gorkunash_potluck_prize_' + event.replace(':','_'), label:'Gorkunash Potluck Champion',
          trigger:'interact', priority:100, entryNode:'line0',
          nodes:lines.map((line,index)=>({id:'line' + index,type:'text',text:line,next:index+1<lines.length?'line'+(index+1):null}))
        }, event };
      },
      onComplete(visit) {
        // Grant only after natural dialogue completion; a failed inventory grant leaves the visit pending.
        const current=getContests()?.[visit?.event]; // Revalidate the exact pending member prize.
        const match=/^(\d+):gorkunash$/.exec(visit?.event||'');
        if(!match||visit.key!=='gorkunash-potluck:'+visit.event||!current||current.rewarded
          ||window.DoorstepVisits?.isDone?.(visit.key)||worldDay()<dates(Number(match[1]),current).endDay
          ||!winner(current.entry,current.days,current.rivalCount))return false;
        if (!rewardDeps?.grantMask?.(HELM_ID)) return false;
        markRewarded(visit.event); // Mark before metal preparation can save the world containing the new item.
        window.MetalArmorSystem?.prepareFestivalHelmPrize?.(); // Convert the ordinary festival cosmetic reward into a metal faceguard + wool cap article, with town-gated chest alloy.
        window.HobunjiQuickSave?.recordFestivalMask?.(HELM_ID); // The potluck prize is awarded by this doorstep provider, not FestivalSystem.grantItem.
        rewardDeps.save?.();
        window.DoorstepVisits?.markDone?.(visit.key);
        return true;
      }
    });
  }
  window.FestivalPotluckContest = Object.freeze({ HELM_ID, DAYS, SPICES, profileFor, bounds, dates, processingDepth, processingMultiplier, validDays,
    ingredientRarity, ingredientPoints, scoreIngredients, scoreCooked, ingredientEffects, mealEffects, ingredientBreakdown, buildDays, winner, registerRewardVisit });
})();
