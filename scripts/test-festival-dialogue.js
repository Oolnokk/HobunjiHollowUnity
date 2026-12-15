#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = name => fs.readFileSync(`docs/js/${name}.js`, 'utf8');
const town = JSON.parse(fs.readFileSync('docs/config/maps/hobunji_hollow_town.map.json'));
const npcs = JSON.parse(fs.readFileSync('docs/config/npcs/hobunji-starter-npc-database.json')).npcs;
let hour = 17, civilDay = 120, species = 'mashtzarr';
const walkers = [];
const window = { CalendarSystem: { isInitialized: () => true, getHour: () => hour,
  monthNumber: () => Math.floor((civilDay - 1) / 28) + 1, dayOfMonth: () => (civilDay - 1) % 28 + 1,
  currentWeekdayName: () => 'Anan', aotYearNumber: () => 1155 } };
const context = vm.createContext({ window, console, document: { getElementById: () => null }, performance: { now: () => 0 } });
const load = name => vm.runInContext(read(name), context, { filename: name });
const documentStub = context.document; delete context.document;
load('condition-registry'); context.document = documentStub;
// Expose the real private selectors in this isolated test only; no WebGL/UI startup or duplicate selection logic.
vm.runInContext(read('dialogue-content').replace('  window.DialogueContent = {',
  '  window.DialogueContent = { testPick: _pickDialogueTree, testTokens: _resolveTokens, testChoices: _showDlgChoices,'), context);
load('npc-scheduling'); load('festival-calendar'); load('festival-system'); load('festival-dialogue');
vm.runInContext(read('ambient-dialogue').replace('  window.AmbientDialogue = api;',
  '  api.testTemplate = templateLine; window.AmbientDialogue = api;'), context);
const dialogue = window.DialogueContent, scheduling = window.NpcScheduling, festival = window.FestivalSystem;
scheduling.init({ normalizeNpcArea: area => area, npcWalkers: walkers, calendar: { get time01() { return hour / 24; } },
  getWorldNpcPaths: () => [], getSharedSchedules: () => [], isBuildingArea: () => false });
dialogue.init({ currentWeekdayName: () => 'Anan', currentSeason: () => ({ name: 'Stormtide' }), calendar: { weather: 'sunny' },
  fishingTimeOfDay: () => 'evening', getCurrentArea: () => 'town', getDialogueWalker: () => null,
  normalizeStationLabel: label => label, getPlayerData: () => ({ nickname: 'Tomo', appearance: { speciesId: species } }),
  canAccessContent: () => true });
festival.init({ getTownMap: () => town, getNpcs: () => npcs, getWalkers: () => walkers });
const npc = id => { const rec = npcs.find(npc => npc.id === id); assert(rec, id); return rec; };
const dzibim = npc('dzibim_khibu'), kinami = npc('kinami_kunji'), hunundi = npc('father_hunundi_hodu');
const pick = rec => dialogue.testPick(rec);
const text = tree => tree.nodes.map(node => node.text || '').join('\n');
for (const id of ['mashtzarr', 'mammakh', 'mammakhbuur', 'Mammakh']) {
  species = id;
  const tree = pick(dzibim);
  assert.match(text(tree), /our people took back/);
  assert.doesNotMatch(text(tree), /you folks are blessed too/);
  assert.match(text(tree), /Any Omgurku will tell you/);
}
for (const id of ['mao-ao', 'tletingan', 'nuhongan', '']) {
  species = id;
  assert.match(text(pick(dzibim)), /my people took back/);
  assert.match(text(pick(dzibim)), /you folks are blessed too/);
}
dialogue.getNpcDlgState(dzibim.id).localNickname = 'Little Sprout';
assert.match(dialogue.testTokens(text(pick(dzibim)), dzibim), /Little Sprout\. We should be helping them/);
assert(pick(dzibim).nodes.some(node => node.text === '*cries*' && node.expression === 'frown'));
for (const id of ['dzibim_khibu', 'foroji_funji', 'hreesh', 'kzubug', 'dzahiri_khibu', 'kinami_kunji', 'kaboku_kunji']) {
  const tree = pick(npc(id));
  assert(tree.id.startsWith('gorkunash_'), id);
  const ids = new Set(tree.nodes.map(node => node.id));
  for (const node of tree.nodes) {
    if (node.next) assert(ids.has(node.next));
    for (const choice of node.choices || []) if (choice.next) assert(ids.has(choice.next));
  }
}
const kinamiTree = pick(kinami), choice = kinamiTree.nodes.find(node => node.type === 'choice');
assert.equal(kinamiTree.nodes[0].text, '{{pool:Kinami Greetings}}');
assert.equal(choice.choices[0].label, "Why aren't you at the festival?");
assert.match(text(kinamiTree), /Omgurku Exodus/);
assert.match(text(pick(npc('kzubug'))), /Inishka/);
assert.match(text(pick(npc('foroji_funji'))), /5 to 1/);
assert(!pick(hunundi).id.startsWith('gorkunash_'));
const standard = { standardGreeting: 'Hello, Sprout!', targetName: 'Sprout', day: 1 };
for (const id of ['kinami_kunji', 'father_hunundi_hodu']) assert.equal(dialogue.contextGreeting(npc(id), standard), standard.standardGreeting);
const greetings = new Set();
for (let day = 0; day < 3; day++) {
  const greeting = dialogue.contextGreeting(dzibim, { ...standard, day });
  greetings.add(greeting); assert.match(greeting, /Gorkunash/); assert.match(greeting, /Sprout/);
  assert.doesNotMatch(dialogue.contextGreeting(dzibim, { ...standard, standardGreeting: 'Hello!', day, omitTargetName: true }), /Sprout/);
}
assert.equal(greetings.size, 3);
assert.match(window.AmbientDialogue.testTemplate('Sprout', dzibim.id, 'player', 1, { walker: { rec: dzibim } }), /Gorkunash/);
assert.doesNotMatch(window.AmbientDialogue.testTemplate('Sprout', dzibim.id, 'other_npc', 1, { walker: { rec: dzibim } }), /Gorkunash/);
// Queued cutscenes, feature quest providers and ordinary authored story trees retain priority.
const quest = { id: 'quest', entryNode: 'n0', nodes: [{ id: 'n0', text: 'Quest.' }] };
dialogue.queueConversationTree(dzibim.id, quest); assert.equal(pick(dzibim), quest);
dialogue.registerTreeProvider(dzibim.id, () => quest); assert.equal(pick(dzibim), quest);
dialogue.registerTreeProvider(dzibim.id, () => null);
assert.equal(pick({ ...dzibim, dialogueTrees: [quest] }), quest);
for (const boundary of [1, 8, 14.999]) {
  hour = boundary; assert.equal(window.FestivalDialogue.active(), false);
  assert.equal(pick(dzibim).id, dzibim.dialogueTrees[0].id);
  assert.equal(dialogue.contextGreeting(dzibim, standard), standard.standardGreeting);
}
for (const boundary of [0, 0.999, 15, 23.999]) { hour = boundary; assert.equal(window.FestivalDialogue.active(), true); }
for (const day of [119, 127]) {
  civilDay = day; assert.equal(window.FestivalDialogue.active(), false);
  assert.equal(dialogue.contextGreeting(dzibim, standard), standard.standardGreeting);
}
// Presence uses the same schedule authority as weekly visitors and only departs after a walker exists.
civilDay = 120; hour = 14;
window.FestivalDialogue.init({ getTownMap: () => town });
assert.equal(scheduling.getVisitorPresence(hunundi), null, 'normal startup keeps his normal schedule');
assert(scheduling.hasPresenceSchedule(hunundi));
hour = 17;
assert.equal(scheduling.resolveNpcScheduleTarget(hunundi), null, 'do not spawn an absent resident');
walkers.push({ rec: hunundi, area: 'town' });
const departure = scheduling.resolveNpcScheduleTarget(hunundi);
assert(departure.visitorDeparture); assert.equal(departure.c, 30); assert.equal(departure.r, 1);
walkers.length = 0; hour = 1;
assert(scheduling.resolveNpcScheduleTarget(hunundi).visitorArrival, 'return through the same exit');
hour = 17;
const home = scheduling.resolveNpcScheduleTarget(kinami);
assert.equal(home.area, kinami.scheduleHooks.defaultPosition.area);
assert(!home.visitorDeparture);
const shopMenus = [], shopToasts = []; // Observe real dialogue actions without opening UI panels.
const option = {classList:{add(){},remove(){},contains(){return false;}},querySelector:()=>null}; // Minimal actionable dialogue option.
context.document.getElementById = id => id === 'dlgOpt1' ? option : null;
dialogue.init({getDialogueOpen:()=>true,getWaresPools:()=>({generalStoreWares:{menuId:'generalStore'}}),
  closeNpcDialogue(){},openMenu:id=>shopMenus.push(id),showToast:message=>shopToasts.push(message)});
dialogue.beginSyntheticChoice(npc('kzubug'));
for (const type of ['openShop','openCraftMenu']) {
  hour=17;
  dialogue.testChoices({choices:[{label:'Shop',actions:[{type}]}]});
  option.onclick();
  assert.equal(shopMenus.length,0,`${type} cannot bypass festival closing through dialogue`);
}
assert.equal(shopToasts.length,2,'mobile players see why the shop is closed');
hour=1;
dialogue.testChoices({choices:[{label:'Shop',actions:[{type:'openShop'}]}]});
option.onclick();
assert.deepEqual(shopMenus,['generalStore'],'dialogue restriction releases when gathering ends');

// End-to-end NPC resolver: the real FestivalSystem override must win over an old Hunundi presence return.
window.CalendarSystem.__civilMidnightBridgeInstalled = true; // This test's stub already supplies civil days; it lacks the full raw-calendar helpers that the live bridge wraps.
load('map-layout-system'); // Provide the authored live Five Blossoms layout instead of a hand-written bandstand coordinate.
let fiveBlossomsReady = true; // Simulates the five saved Key Item checks after the real quest has completed.
window.FestivalBlossomHunt = {menuStatus:()=>({ready:fiveBlossomsReady})};
civilDay = window.FestivalCalendar.ordinal(9,21); hour = 8; // Uung morning, before the evening gathering.
assert.equal(festival.festival()?.id,'five_blossoms');
const readyHost = scheduling.resolveNpcScheduleTarget(hunundi); // The real priority resolver, not FestivalSystem's provider in isolation.
assert.equal(readyHost?.overrideOwner,'festivals','the ready hunt owns Hunundi despite the older contextual presence provider');
assert.equal(readyHost?.area,'town','Hunundi is called out of his temple before gathering hours');
assert.equal(readyHost?.activity,'receiving the Five Blossoms');
fiveBlossomsReady = false;
assert.notEqual(scheduling.resolveNpcScheduleTarget(hunundi)?.overrideOwner,'festivals',
  'when no blossoms await delivery Hunundi returns to his regular schedule');
civilDay = window.FestivalCalendar.ordinal(9,22);
fiveBlossomsReady = true;
assert.notEqual(scheduling.resolveNpcScheduleTarget(hunundi)?.overrideOwner,'festivals',
  'the host override releases outside the Feast without trapping Hunundi in town');
window.FestivalBlossomHunt = null;
console.log('Festival dialogue: authored branches, Oliphanti ancestry, nickname tokens, choices, greeting hooks, quest priority, exact hours, home, departure/return and Uung host integration passed.');

// Hachutukara's nightly stage program runs even when the player isn't listening.
civilDay = window.FestivalCalendar.ordinal(1,22); hour = 14.5;
assert.equal(festival.festival()?.id,'hachutukara');
assert(festival.STORY.length > 50);
assert.match(festival.STORY.join(' '), /young Tanjiki/);
assert.match(festival.STORY.at(-1), /White Bronze City/);
const storytellerTarget = festival.storyTarget();
assert.equal(storytellerTarget?.area,'town');
assert.equal(storytellerTarget?.activity,'telling the Hachutukara story');
const stageLayout = window.MapLayoutSystem.getEffectiveMapData(town);
const stageSlot = stageLayout.npcStations.find(st=>st.festivalNpcId==='foroji_funji' && st.festivalLocaleKind==='bandstand');
assert.equal(storytellerTarget.c,stageSlot.col);
assert.equal(storytellerTarget.r,stageSlot.row);
assert(!storytellerTarget.toolKey);
assert.equal(scheduling.resolveNpcScheduleTarget(hunundi)?.activity,'telling the Hachutukara story','real schedule resolver grants Hunundi the stage during the advance call');
assert.equal(festival.storyPhase(),null,'advance call does not begin the speech');
hour=15;
assert.equal(festival.storyPhase().index,0);
// Exercise the real performer registry, including stale ordinary and authored festival duty.
const staleForoji = {rec:npc('foroji_funji'),area:'town',state:'idle',currentScheduleTarget:{label:'Playing Music in the Square',c:10,r:10},root:{position:{x:10.5,z:10.5}}};
const staleKaboku = {rec:npc('kaboku_kunji'),area:'town',state:'idle',currentScheduleTarget:{label:'Hachutukara bandstand music',c:12,r:10,toolKey:'kurraya',roles:['music-performance']},root:{position:{x:12.5,z:10.5}}};
const indoorPerformer = {rec:{id:'test_indoor_musician'},area:'inn',state:'idle',currentScheduleTarget:{label:'Indoor concert',c:1,r:1,toolKey:'kurraya',roles:['music-performance']},root:{position:{x:1.5,z:1.5}}};
walkers.push(staleForoji,staleKaboku,indoorPerformer);
assert.deepEqual(Array.from(scheduling.listInstrumentPerformers(),p=>p.npcId),['test_indoor_musician'],'both town music discovery paths are muted, other maps unaffected');
assert.equal(festival.musicPlaying(),false,'recital overrides stale music presentation');
scheduling.replaceMapNpcStations(stageLayout.npcStations,'town');
assert(!scheduling.resolveNpcScheduleTarget(staleKaboku.rec)?.toolKey,'fallback gathering does not assign an instrument during the recital');
// At the new 60-second hour, the same recital finishes before Kaboku's ordinary shift.
const recitalSeconds = festival.STORY.reduce((total, line) => total + Math.max(2.5, line.trim().split(/\s+/).length * 60 / 250 + .25), 0); // Authored pacing contract.
const recitalEnd = 15 + recitalSeconds / 60; // Expected civil-time handoff at 1×.
hour = recitalEnd - .001;
assert.equal(festival.storyPhase()?.index, festival.STORY.length - 1, 'last verse lasts until the authored real-time duration');
assert.equal(festival.musicPlaying(), false, 'band remains muted until the last verse ends');
hour = recitalEnd + .001;
assert.equal(festival.storyPhase(), null, 'handoff follows the 60-second hour');
assert.equal(festival.storyTarget(), null, 'stage is released immediately after the recital');
assert.equal(scheduling.resolveNpcScheduleTarget(staleForoji.rec)?.toolKey, 'kurraya', 'opening musician takes the stage after the earlier handoff');
hour = 19.5;
assert.equal(scheduling.resolveNpcScheduleTarget(staleKaboku.rec)?.toolKey, 'kurraya', 'Kaboku retains the ordinary 19:30 music call');
hour=15;
const storyteller = {rec:hunundi,area:'town',currentScheduleTarget:storytellerTarget,root:{position:{x:storytellerTarget.c+.5,z:storytellerTarget.r+.5}}};
const nearby = {x:storyteller.root.position.x+2,z:storyteller.root.position.z};
const realAmbient = window.AmbientDialogue;
let bubble=null, beats=[];
window.AmbientDialogue = {show(root,line,opts){assert.equal(root,storyteller.root);assert.equal(opts.vocabulary,false);assert.equal(opts.mode,'overhead');assert.equal(opts.instantText,true);assert.equal(opts.preserveLineBreaks,true);assert(!opts.directedAtPlayer);beats.push(line);return bubble={};},
  isActive:event=>!!event && bubble===event,hasSpeechFor:()=>!!bubble,dismiss:event=>{if(bubble===event)bubble=null;}};
const tick=(player=nearby,paused=false,area='town')=>window.FestivalDialogue.updateStory(0,{area,walkers:[storyteller],player,paused});
tick(); assert.equal(beats[0],festival.STORY[0]);
tick(); assert.equal(beats.length,1,'same beat is not repeated each scan');
bubble=null; tick(); assert.equal(beats.at(-1),festival.STORY[0],'expired bubble at slower time rate re-presents current beat');
beats.pop();
hour=festival.storyPhase().endHour+.00001;
tick({x:nearby.x+100,z:nearby.z}); assert.equal(bubble,null,'leave hearing range');
tick(); assert.equal(beats[1],festival.STORY[1],'return joins the current beat, not the beginning');
tick(nearby,true); assert.equal(bubble,null);
tick(); assert.equal(beats[2],festival.STORY[1],'resume the current civil-time beat');
window.FestivalDialogue.resetStory(); // Scene reset/reload must not rewind the program.
tick(); assert.equal(beats[3],festival.STORY[1]);
let seen = new Set(); // All beats have one contiguous civil-time slot, with time remaining for music.
for(hour=15;hour<22;hour+=.001) { const p=festival.storyPhase(); if(p) seen.add(p.index); }
assert.equal(seen.size,festival.STORY.length);
hour=21; tick(); assert.equal(bubble,null); assert.equal(festival.storyTarget(),null);
assert.equal(festival.storyStagePending(),false,'release the bandstand before closing');
assert.equal(festival.musicPlaying(),true,'music resumes after the final beat');
assert(scheduling.listInstrumentPerformers().some(p=>p.npcId==='foroji_funji'),'ordinary town music registry is released');
assert(scheduling.listInstrumentPerformers().some(p=>p.npcId==='kaboku_kunji'),'authored stage music registry is released');
assert.equal(scheduling.resolveNpcScheduleTarget(staleKaboku.rec)?.toolKey,'kurraya','real scheduler assigns the instrument immediately at handoff');
hour=22; tick(); assert.equal(bubble,null);
assert.equal(festival.storyPhase(),null,'closing cancels presentation');
civilDay++; hour=15; tick(); assert.equal(beats.at(-1),festival.STORY[0],'next night starts a new program');
hour=21; tick();
window.AmbientDialogue=realAmbient;
walkers.length=0;
console.log('Hachutukara nightly ballad: authored stage, civil-time pacing, no proximity replay, nightly reset and handoff passed.');
