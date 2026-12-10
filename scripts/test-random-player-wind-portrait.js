// Run actual creator API without mounting the creator or touching storage.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const window={FarmWorldSettings:{normalize:()=>({})},SCRATCHBONES_CONFIG:{game:{appearanceEditor:{species:{ghost:{npcOnly:true,playerSelectable:false,genders:['male']}},bodyPalettes:{'mao-ao':{male:[{h:1,s:0,v:0},{h:2,s:0,v:0}]}}},account:{shopCatalog:[{id:'shirt',category:'torso',label:'Shirt',species:'mao-ao',gender:'male'},{id:'illegal',category:'torso',label:'Illegal',species:'mao-ao',smithOnly:true},{id:'other',category:'torso',label:'Other',species:'kenkari'},{id:'mask',category:'mask',label:'NPC',npcOnly:true}]},dyes:{catalog:[{id:'brown',label:'Brown',acquisition:'starter',color:{h:0}},{id:'rare',label:'Rare',acquisition:'loot',color:{h:99}}]}}},getPortraitFighters:()=>[{id:'M',speciesId:'mao-ao',gender:'male'},{id:'ghost_M',speciesId:'ghost',gender:'male'}],randomPortraitProfileSeeded:(rng,fighters)=>({fighter:fighters[0],bodyColors:{}})};
vm.runInNewContext(fs.readFileSync('docs/onboarding-core.js','utf8'),{window});
const optionCache=new Map(['shirt','illegal','other','mask'].map(id=>[id,{id,layers:[]}]));
for(let i=0;i<100;i++){
 const result=window.HobunjiOnboarding.randomPlayerPortrait({optionCache},()=>i/100);
 assert.equal(result.appearance.speciesId,'mao-ao');
 assert.equal(result.appearance.gender,'male');
 assert.equal(result.equippedCosmetics.join(),'shirt');
 assert.equal(result.profile.torsoCosmetic.id,'shirt');
 assert.equal(result.profile.bodyColors.TORSO.h,0);
 assert.notEqual(result.appearance.bodyColors.A.h,result.appearance.bodyColors.B.h);
 assert.equal(window.HobunjiOnboarding.creatorSessionInfo(),null);
}
console.log('Player-only randomized portrait options and read-only creator lifecycle passed');
