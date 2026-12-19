#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');
const socialSource = read('docs/js/npc-social-relationship-bridge-v2.js');
const wardrobeSource = read('docs/js/npc-furniture-wardrobe-bridge-v5.js'); // Shipped wardrobe adapter uses physical furniture targeting.
const wardrobeEditorSource = read('docs/js/building-interior-npc-wardrobe-editor.js');
const dialogueSource = read('docs/js/dialogue-content.js');
const dialogueEditorState = read('docs/tools/dialogue-editor/dialogue-editor-state.js');
const panelUiSource = read('docs/js/panel-ui-core.js'); // Tool loaders live in panel-ui-core.js since #595 split PanelUI; panel-ui.js only bootstraps it.
const loaderSource = read('docs/js/combat/combat-config-loader.js');
const relationshipsSource = read('docs/js/relationships-panel.js');

for (const [name, source] of Object.entries({ socialSource, wardrobeSource, wardrobeEditorSource, dialogueSource, dialogueEditorState, panelUiSource, loaderSource, relationshipsSource })) {
  assert.doesNotThrow(() => new vm.Script(source, { filename: name }), `${name} must parse as JavaScript`);
}
assert.doesNotMatch(socialSource, /\b(?:requestAnimationFrame|setInterval)\s*\(/, 'loaded Rapport v2 must add no permanent tick/poll loop');
assert.doesNotMatch(wardrobeSource, /\b(?:requestAnimationFrame|setInterval)\s*\(/, 'loaded wardrobe v2 must add no permanent tick/poll loop');
assert.match(socialSource, /eventDriven:\s*true/, 'Rapport v2 identifies its event-driven runtime');
assert.match(wardrobeSource, /eventDriven:\s*true/, 'wardrobe v2 identifies its event-driven runtime');
assert.match(socialSource, /effectiveInhibition/, 'liquor gating reads the real inhibition runtime result field');
assert.match(socialSource, /mod\?\.key === 'player-dance-invitation'/, 'liquor gating reads the real inhibition modifier key');
assert.match(loaderSource, /npc-furniture-wardrobe-bridge-v5\.js[\s\S]*?npc-social-relationship-bridge-v2\.js/, 'bootstrap loads furniture-targeted wardrobe v5 before event-driven Rapport v2');
assert.doesNotMatch(loaderSource, /npc-furniture-wardrobe-bridge\.js\?v=/, 'bootstrap no longer executes polling wardrobe v1');
assert.doesNotMatch(loaderSource, /npc-social-relationship-bridge\.js\?v=/, 'bootstrap no longer executes polling Rapport v1');

let rawDay = 3; // Simulation-day index used to prove the social day still changes at midnight rather than 06:00.
let time01 = 0.50; // Normalized 24-hour simulation time used by the accepted-sip cooldown.
let clockHour = 18; // Player-facing full-day hour; Sky Dome wraps midnight from 23.xx to 0.xx.
let gameRandom = 0.49; // Seeded hidden roll source; 0.49 maps to d100 result 50.
let performanceNow = 0; // Monotonic real-time clock advanced explicitly by dance tests so Rapport-per-second behavior is deterministic.
let bottleRemaining = 4; // Bottle state used to detect a genuinely consumed NPC sip.
let restoredAlcoholSnapshot = null; // Captures what the legacy alcohol restore function actually receives.
let plannerTarget = { activity: 'wander' }; // Existing planner output changed by this test to simulate dance entry/exit events.
let activeStimuli = []; // Existing social stimuli changed by this test for dance/music and liquor context.
const relationshipStates = new Map(); // Existing DialogueContent relationship store extended by Rapport metadata.
const refusalLines = []; // Player-visible refusal feedback captured for assertions.

function relation(id) {
  if (!relationshipStates.has(id)) relationshipStates.set(id, { favor: 0, memory: [], visitedSeqSlots: {}, heardTrees: [], heardPoolEntries: [] });
  return relationshipStates.get(id);
}
const dialogueStub = {
  getNpcDlgState: relation,
  npcDlgState: relationshipStates,
  npcRelationshipsSnapshot() {
    return Object.fromEntries([...relationshipStates].map(([id, state]) => [id, { favor: state.favor || 0, memory: [...(state.memory || [])] }]));
  },
  loadNpcRelationships(playerData) {
    relationshipStates.clear();
    for (const [id, saved] of Object.entries(playerData?.npcRelationships || {})) relationshipStates.set(id, { favor: Number(saved.favor) || 0, memory: [...(saved.memory || [])], visitedSeqSlots: {}, heardTrees: [], heardPoolEntries: [] });
  },
  adjustNpcFavor(id, amount, reason) { const state = relation(id); state.favor += Number(amount) || 0; state.memory.push({ event: reason }); },
};
const giftingStub = {
  getNpcGiftOfferAction() { return { action: 'npc_offer_gift' }; },
  offerGift(walker) { dialogueStub.adjustNpcFavor(walker.rec.id, 8, 'gift_loved'); return true; },
};
const alcoholStub = {
  getNpcSwigOfferAction() { return { action: 'npc_offer_alcohol_swig' }; },
  offerNpcSwig() { bottleRemaining -= 1; return true; },
  serializeBottleSwigs() { return { testBottle: { remaining: bottleRemaining } }; },
  serializeNpcAlcoholState() { return { baseState: true }; },
  restoreNpcAlcoholState(snapshot) { restoredAlcoholSnapshot = snapshot; return true; },
};
const danceWalker = { rec:{id:'dance_npc'}, area:'town', root:{position:{x:.5,z:.5}}, currentScheduleTarget:null };
const plannerStub = { resolveNpcTarget() { return plannerTarget; }, walkerFor:()=>danceWalker, currentArea:()=>danceWalker.area };
const socialWindow = {
  SCRATCHBONES_CONFIG: { game: {} },
  CalendarSystem: { constants: { FULL_DAY_CYCLE: true, DAY_ROLLOVER_HOUR: 6 }, timeDebugSnapshot: () => ({ rawDay, time01 }), getHour: () => clockHour },
  DialogueContent: dialogueStub,
  NpcGifting: giftingStub,
  HobunjiDrunkGameplayBridge: alcoholStub,
  NpcActivityPlanner: plannerStub,
  NpcSocialStimuli: { getActive: () => activeStimuli },
  NpcSocialInhibition: {
    evaluate(rec, walker, context) {
      const invite = context?.stimulus?.type === 'dance' && context?.stimulus?.sourceIsPlayer;
      return { effectiveInhibition: invite ? 30 : 40, blocked: false, modifiers: invite ? [{ key: 'player-dance-invitation', amount: -10 }] : [] };
    },
  },
  AmbientDialogue: { showAlcoholOfferResponse(walker, response) { refusalLines.push(response.text || response.line); } },
  GameRandom: { random: () => gameRandom },
  performance: { now: () => performanceNow },
  __farmLog() {},
};
vm.runInNewContext(socialSource, { window: socialWindow, Math, console });
const rapport = socialWindow.NpcRapport;
assert.equal(rapport?.eventDriven, true, 'Rapport v2 installs without any timer API in its VM');
assert.equal(rapport.config.representedMinutesPerDay, 1440, 'cooldowns use 24 displayed hours');
assert.equal(rapport.config.drinkAcceptedCooldownMinutes, 30, 'accepted-sip cooldown defaults to configurable 30 minutes');

rapport.adjust('midnight_npc', 50, 'test_before_midnight');
rapport.adjust('getter_npc', 40, 'test_relationship_getter');
assert.equal(relation('midnight_npc').favor, 0, 'Rapport remains temporary before midnight');
clockHour = 0.01;
time01 = 18.01 / 24;
assert.equal(rapport.currentGameDay(), 4, 'social day advances at wrapped midnight while raw simulation day is still 3');
assert.equal(dialogueStub.getNpcDlgState('getter_npc').favor, 4, 'ordinary relationship reads settle midnight conversion without a timer');
assert.equal(dialogueStub.getNpcDlgState('getter_npc').rapport, 0, 'ordinary relationship reads reset prior-day Rapport before returning state');
assert.equal(rapport.get('midnight_npc'), 0, 'first Rapport access after midnight settles and resets Rapport');
assert.equal(relation('midnight_npc').favor, 5, '50 Rapport converts using the configurable 10% exchange rate');

clockHour = 10;
rawDay = 4;
time01 = 4 / 24;
assert.equal(giftingStub.offerGift({ rec: { id: 'gift_npc', name: 'Gift NPC' } }), true, 'first gift is accepted');
assert.equal(rapport.get('gift_npc'), 0, 'gift reactions do not get diverted into temporary Rapport');
assert.equal(relation('gift_npc').favor, 8, 'gift keeps the authored immediate permanent Favor delta');
assert.equal(giftingStub.getNpcGiftOfferAction({ rec: { id: 'gift_npc' } }), null, 'gift action hides after one gift that social day');
assert.equal(giftingStub.offerGift({ rec: { id: 'gift_npc', name: 'Gift NPC' } }), false, 'execution independently blocks a second same-day gift');
clockHour = 0.1;
time01 = 18.1 / 24;
assert.equal(rapport.canGiftToday('gift_npc'), true, 'gift eligibility resets at wrapped midnight');

clockHour = 12;
rawDay = 5;
time01 = 6 / 24;
bottleRemaining = 4;
gameRandom = 0.49;
const drinkWalker = { rec: { id: 'drink_npc', name: 'Drink NPC' }, root: { position: { x: 0, z: 0 } }, currentScheduleTarget: null };
assert.equal(alcoholStub.offerNpcSwig(drinkWalker), true, 'd100 50 accepts against effective inhibition 30');
assert.equal(bottleRemaining, 3, 'accepted check delegates actual consumption to established alcohol code');
assert.equal(rapport.get('drink_npc'), 4, 'accepted consumed sip awards temporary Rapport');
const drinkDebug = rapport.getDebug().drink.drink_npc;
assert.equal(drinkDebug.lastCheck.draw, 50, 'debug records seeded d100 result');
assert.equal(drinkDebug.lastCheck.effective, 30, 'debug records real evaluator inhibition plus exact player-invitation modifier');
assert(rapport.drinkCooldownRemaining('drink_npc') > 29.9, 'accepted sip starts 30-minute cooldown');
time01 += 31 / 1440;
assert.equal(rapport.drinkCooldownRemaining('drink_npc'), 0, 'cooldown expires after 30 displayed minutes without a timer');
gameRandom = 0.10;
const beforeRefusal = bottleRemaining;
assert.equal(alcoholStub.offerNpcSwig({ ...drinkWalker, rec: { id: 'refuse_npc', name: 'Refuse NPC' } }), false, 'low d100 can refuse off cooldown');
assert.equal(bottleRemaining, beforeRefusal, 'refusal consumes no alcohol');
assert.equal(rapport.drinkCooldownRemaining('refuse_npc'), 0, 'refusal starts no cooldown');
assert(refusalLines.length > 0, 'refusal remains player-visible');

const alcoholSnapshot = alcoholStub.serializeNpcAlcoholState();
alcoholStub.restoreNpcAlcoholState(alcoholSnapshot);
assert.equal(restoredAlcoholSnapshot.__socialSipCooldowns, undefined, 'social cooldown extension is stripped before legacy alcohol restore');
assert.equal(rapport.drinkCooldownRemaining('drink_npc'), 0, 'serialized expired cooldown restores as expired');

clockHour = 13;
activeStimuli = [{ id: 'player-dance-1', type: 'dance', sourceIsPlayer: true, x: 0, z: 0, radius: 8, strength: 1 }];
plannerTarget = { c:0,r:0,socialDance: { stimulusId: 'player-dance-1', sourceIsPlayer: true } };
performanceNow = 0;
danceWalker.currentScheduleTarget = plannerTarget;
plannerStub.resolveNpcTarget({ id: 'dance_npc' }, {hasExistingWalker:true});
assert.equal(rapport.get('dance_npc'), 0, 'entering an accepted player-dance target starts continuous Rapport timing without the old one-time +3');
performanceNow = 999;
danceWalker.currentScheduleTarget = plannerTarget;
plannerStub.resolveNpcTarget({ id: 'dance_npc' }, {hasExistingWalker:true});
assert.equal(rapport.get('dance_npc'), 0, 'less than one completed second awards no Rapport yet');
performanceNow = 1000;
danceWalker.currentScheduleTarget = plannerTarget;
plannerStub.resolveNpcTarget({ id: 'dance_npc' }, {hasExistingWalker:true});
assert.equal(rapport.get('dance_npc'), 1, 'neutral player dancing awards exactly 1 Rapport per completed second');
relation('dance_npc').favor = 2;
danceWalker.currentScheduleTarget = plannerTarget;
plannerStub.resolveNpcTarget({ id: 'dance_npc' }, {hasExistingWalker:true});
assert.equal(rapport.danceRapportPerSecond('dance_npc'), 3, 'two positive Favor hearts raise the dance rate to 3 Rapport per second');
performanceNow = 2000;
danceWalker.currentScheduleTarget = plannerTarget;
plannerStub.resolveNpcTarget({ id: 'dance_npc' }, {hasExistingWalker:true});
assert.equal(rapport.get('dance_npc'), 4, 'each completed positive heart adds another Rapport per second');
relation('dance_npc').favor = -2;
danceWalker.currentScheduleTarget = plannerTarget;
plannerStub.resolveNpcTarget({ id: 'dance_npc' }, {hasExistingWalker:true});
assert.equal(rapport.danceRapportPerSecond('dance_npc'), 1, 'negative hearts never reduce dancing below the neutral 1 Rapport per second base');
performanceNow = 3000;
danceWalker.currentScheduleTarget = plannerTarget;
plannerStub.resolveNpcTarget({ id: 'dance_npc' }, {hasExistingWalker:true});
assert.equal(rapport.get('dance_npc'), 5, 'negative Favor still earns the neutral base rate while the NPC is willing to dance');
relation('dance_npc').favor = 12;
danceWalker.currentScheduleTarget = plannerTarget;
plannerStub.resolveNpcTarget({ id: 'dance_npc' }, {hasExistingWalker:true});
assert.equal(rapport.danceRapportPerSecond('dance_npc'), 11, 'heart bonus is capped to the existing ten positive relationship hearts');
plannerTarget = { activity: 'wander' };
danceWalker.currentScheduleTarget = plannerTarget;
plannerStub.resolveNpcTarget({ id: 'dance_npc' }, {hasExistingWalker:true});
activeStimuli = [{ id: 'player-music-1', type: 'music', sourceIsPlayer: true, x: 0, z: 0, radius: 8, strength: 1 }];
plannerTarget = { c:0,r:0,socialDance: { stimulusId: 'player-music-1', sourceIsPlayer: true } };
danceWalker.currentScheduleTarget = plannerTarget;
plannerStub.resolveNpcTarget({ id: 'dance_npc' }, {hasExistingWalker:true});
assert.equal(rapport.get('dance_npc'), 7, 'player-music dancing keeps its separate one-time configured +2 Rapport behavior');
danceWalker.currentScheduleTarget = plannerTarget;
plannerStub.resolveNpcTarget({ id: 'dance_npc' }, {hasExistingWalker:true});
assert.equal(rapport.get('dance_npc'), 7, 're-resolving the same player-music dance still cannot farm its one-time Rapport award');
// A move toward a destination is not a dance, and a long unobserved gap cannot award Rapport.
activeStimuli = [{ id:'arrival-dance', type:'dance', sourceIsPlayer:true, area:'town' }];
plannerTarget = {c:0,r:0,socialDance:{stimulusId:'arrival-dance',sourceIsPlayer:true}};
danceWalker.currentScheduleTarget = plannerTarget;
danceWalker.root.position.x = 5;
performanceNow = 4000;
plannerStub.resolveNpcTarget({id:'dance_npc'},{hasExistingWalker:true});
performanceNow = 5000;
plannerStub.resolveNpcTarget({id:'dance_npc'},{hasExistingWalker:true});
assert.equal(rapport.get('dance_npc'),7,'walking does not accrue Rapport');
danceWalker.root.position.x = .5;
plannerStub.resolveNpcTarget({id:'dance_npc'},{hasExistingWalker:true});
performanceNow = 65000;
plannerStub.resolveNpcTarget({id:'dance_npc'},{hasExistingWalker:true});
assert.equal(rapport.get('dance_npc'),7,'a suspended interval is discarded');
plannerTarget = null;
plannerStub.resolveNpcTarget({id:'dance_npc'},{hasExistingWalker:true});
const danceDebug = rapport.getDebug().danceRapportByNpc;
assert.equal(Object.keys(danceDebug).length, 0, 'dance debug reports no continuous player-dance session after switching to music');

assert.match(dialogueEditorState, /type:'adjustRapport'[\s\S]*?field:'amount'/, 'Dialogue Editor exposes positive/negative Rapport actions');
assert.match(dialogueSource, /act\.type === 'adjustRapport'[\s\S]*?NpcRapport\?\.adjust/, 'dialogue runtime applies authored Rapport changes');
assert.match(relationshipsSource, /NpcRapport\?\.get\?\.\(npcId\)/, 'Relationships panel reads temporary Rapport');
assert.match(wardrobeEditorSource, /METADATA_KEY = 'npcWardrobeFor'/, 'Interior Author stores wardrobe ownership on a furniture instance');
assert.match(wardrobeEditorSource, /other === piece[\s\S]*?delete other\[METADATA_KEY\]/, 'assigning an NPC clears their previous wardrobe in that interior');
assert.match(panelUiSource, /building-interior-author[\s\S]*?building-interior-npc-wardrobe-editor\.js/, 'Interior Author loads the wardrobe assignment extension');

const wardrobeWindow = {
  SCRATCHBONES_CONFIG: { game: {} },
  NpcWardrobe: { openWardrobePanel() { return true; } },
}; // The wardrobe bridge no longer needs an NPC proxy, DOM prompt observer or fabricated aiming state.
vm.runInNewContext(wardrobeSource, { window: wardrobeWindow, fetch: async () => ({ ok: false, json: async () => ({}) }), Math, console });
const furnitureWardrobes = wardrobeWindow.NpcFurnitureWardrobes;
assert.equal(furnitureWardrobes?.version, 5, 'furniture-targeted wardrobe v5 is active');
assert.equal(furnitureWardrobes?.eventDriven, true, 'wardrobes add no permanent timer/poll loop');
const authoredMap = { cols: 10, rows: 10, furniture: [{ id: 'cabinet_1', itemKey: 'cabinetFurniture', col: 4, row: 2, npcWardrobeFor: 'gorobi_ginju' }, { id: 'chair_1', itemKey: 'chairFurniture', col: 1, row: 1 }] };
assert.deepEqual(JSON.parse(JSON.stringify(furnitureWardrobes.wardrobeBindings(authoredMap))), [{ id: 'cabinet_1', itemKey: 'cabinetFurniture', col: 4, row: 2, npcId: 'gorobi_ginju', interactionRadiusTiles: 0.82, source: 'authored' }], 'the authored interior still stores furniture-specific wardrobe owners');
assert.equal(furnitureWardrobes.ownerForPlacement('map_i_test_house', authoredMap.furniture[0])?.npcId, 'gorobi_ginju', 'authored cabinet ownership resolves by furniture record, not approximate aim');
assert.equal(furnitureWardrobes.ownerForPlacement('map_i_test_house', authoredMap.furniture[1]), null, 'nearby ordinary furniture has no wardrobe prompt');
assert.doesNotMatch(wardrobeSource, /new MutationObserver/, 'v5 must not replace or hide the native input prompt buttons');
assert.match(wardrobeSource, /__npcFurnitureWardrobeDebug/, 'physical wardrobe targeting remains mobile-debuggable');

console.log('Event-driven NPC Rapport, social gates, dialogue, and furniture wardrobe regression checks passed.');