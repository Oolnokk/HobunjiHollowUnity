const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
const w={Combat:{}};
vm.runInNewContext(fs.readFileSync('docs/js/combat/combat-progression.js','utf8'),{window:w,document:{addEventListener(){}},console});
vm.runInNewContext(fs.readFileSync('docs/js/combat/npc-combat-profiles.js','utf8'),{window:w});
const api=w.NpcCombatProfiles, tools={hatchet:{slots:['weapon'],dmgType:'sharp'},fishingspear:{slots:['weapon'],dmgType:'sharp'},dagger_nativeCopper:{slots:['weapon'],dmgType:'sharp'},kylie_nativeCopper:{slots:['weapon'],dmgType:'blunt'},daggerSword_nativeCopper:{slots:['weapon'],dmgType:'sharp'},workhammer_nativeCopper:{slots:['weapon'],dmgType:'blunt'},pickshovel_nativeCopper:{slots:['weapon'],dmgType:'blunt'}};
const roster={"takua_ao_hakaru":"dagger_nativeCopper","namui_u_hakaru":"kylie_nativeCopper","furunji_funji":"daggerSword_nativeCopper","sloomi":"workhammer_nativeCopper","nashka_khibu":"pickshovel_nativeCopper"};
for(const [id,key] of Object.entries(roster)){const build=api.resolve({id},tools);assert.equal(build.weaponKey,key);assert(Object.keys(build.effects).length>=3);}
assert.notEqual(api.resolve({id:'takua_ao_hakaru'},tools).loadout.tap2,api.resolve({id:'namui_u_hakaru'},tools).loadout.tap2);
const p=api.resolve({id:'oddclaw_unumanuk'},tools);
assert.equal(p.weaponMastery,3);assert.equal(p.loadout.tap1,'swingCombo');assert.equal(p.effects.swingCombo.stats.rangeMul,.12);
assert.equal(api.scale({npcCombatMasteryEffects:p.effects},'swingCombo','rangeMul'),1.12);
assert.equal(api.resolve({id:'civilian'},tools),null);assert.equal(api.resolve({id:'furunji_funji',dead:true},tools),null);
assert.throws(()=>api.resolve({id:'oddclaw_unumanuk',combatProfile:{enabled:true,weaponKey:'hatchet',weaponMastery:9}},tools));
(async()=>{let removed=0;api.init({getArea:()=> 'town',spawnTarget:async(_,id)=>({npcId:id}),removeTarget:()=>removed++});const a=await api.spawn('oddclaw_unumanuk',{area:'town',c:1,r:2});assert(a);assert.equal(await api.spawn(a.npcId,{area:'town',c:1,r:2}),null);assert(api.activate(a));assert(a.combatTutorialHostile);let cancelled=0;w.BanditCombat={cancelLunge:()=>cancelled++};assert(api.activate(a,false));assert.equal(cancelled,1);assert.equal(a.combatTutorialHostile,false);assert(api.release(a));assert.equal(removed,1);assert.equal(api.diagnostics().active.length,0);console.log('NPC combat profile tests passed');})().catch(e=>{console.error(e);process.exitCode=1;});
