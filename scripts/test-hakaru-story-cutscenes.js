'use strict';
// Unlock rules and scene wiring for the Hakaru twins' friendship cutscenes.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
let hearts = 0, area = 'map_i_temple';
const npcAreas = { namui_u_hakaru: 'map_i_temple', takua_ao_hakaru: 'map_i_temple_basement' };
const seen = {}, played = [];
let poll = null;
const window = {
  __hobunjiGameStarted: true,
  __hobunjiPlayerProfile: { isWorldOwner: true, nickname: 'Tester' },
  NpcFavorBalance: { relationshipHeartsForNpc: id => (id === 'takua_ao_hakaru' ? hearts : 0) },
  OpeningStoryCutscene: { getStory: () => seen, updateStory: (_, fields) => Object.assign(seen, fields) },
  LocalDBOverrides: { loadDatabase: async () => JSON.parse(fs.readFileSync(path.join(root, 'docs/config/npcs/hobunji-starter-npc-database.json'), 'utf8')) },
  AuthoredCutsceneRuntime: { currentArea: () => area, npcArea: id => npcAreas[id], canStart: () => true, run: async scene => { played.push(scene); return { ok: true }; } },
  setInterval: fn => { poll = fn; },
};
const document = { body: { classList: { add() {}, remove() {} } } };
vm.runInNewContext(fs.readFileSync(path.join(root, 'docs/js/hakaru-story-cutscenes.js'), 'utf8'), { window, document, console });
const story = window.HakaruStory;
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
const revisit = async next => { area = 'town'; poll(); area = next; poll(); await settle(); };

(async () => {
  assert.strictEqual(story.dueScene('map_i_temple'), null, 'strangers see nothing');
  hearts = 4;
  assert.strictEqual(story.dueScene('map_i_watchhouse'), null, 'the paperwork scene waits for the argument');
  assert.strictEqual(story.dueScene('map_i_temple'), 'argument', 'twins in different temple rooms still count');
  npcAreas.namui_u_hakaru = 'map_i_watchhouse';
  assert.strictEqual(story.dueScene('map_i_temple'), null, 'both twins must be inside the temple');
  npcAreas.namui_u_hakaru = 'map_i_temple_basement_hunundi';
  seen.hakaruArgumentSeen = true; hearts = 3;
  assert.strictEqual(story.dueScene('map_i_watchhouse'), null, 'the paperwork scene needs four hearts');
  delete seen.hakaruArgumentSeen; hearts = 4;

  await revisit('map_i_temple');
  assert.strictEqual(played.length, 1);
  assert.strictEqual(played[0].mapId, 'map_i_temple_basement_twins');
  assert.strictEqual(seen.hakaruArgumentSeen, true);
  await revisit('map_i_temple');
  assert.strictEqual(played.length, 1, 'plays once');
  for (const id of Object.keys(npcAreas)) npcAreas[id] = 'town';
  await revisit('map_i_watchhouse'); // Spearhead's whereabouts are never consulted.
  assert.strictEqual(played.length, 2);
  assert.strictEqual(seen.hakaruPapersSeen, true);

  for (const scene of played) {
    const actors = new Set(scene.actors.map(actor => actor.id));
    for (const actor of scene.actors) assert(actor.isPlayer || actor.npcRecord, actor.id + ' has an authored record');
    for (const stage of scene.stages) {
      for (const id of [stage.actorId, stage.speakerId, stage.targetActorId]) if (id) assert(actors.has(id), stage.id + ' names a missing actor ' + id);
      if (stage.type === 'custom') assert.strictEqual(typeof window.CutsceneCustomStages[stage.action], 'function', stage.action);
    }
    assert.strictEqual(new Set(scene.stages.map(stage => stage.id)).size, scene.stages.length, 'stage ids are unique');
  }
  assert(played[1].hideNpcIds.includes('namui_u_hakaru'), "Namu'i is out of sight for the paperwork");
  const ids = played[1].stages.map(stage => stage.id);
  assert(ids.indexOf('papers_image') < ids.indexOf('papers_read'), 'the picture shows before the translation');

  // Every tile the office scene stands or walks on is authored floor.
  const map = JSON.parse(fs.readFileSync(path.join(root, 'docs/config/maps/map_i_watchhouse.json'), 'utf8'));
  const floor = new Set(map.floor.map(String));
  for (const actor of played[1].actors) assert(floor.has(actor.worldC + ',' + actor.worldR), actor.id + ' start tile');
  for (const stage of played[1].stages) if (stage.targetWorld) assert(floor.has(stage.targetWorld.c + ',' + stage.targetWorld.r), stage.id + ' target tile');
  assert(map.doorTiles.some(tile => String(tile) === '17,8'), 'the office has its door');

  const game = fs.readFileSync(path.join(root, 'docs/game.js'), 'utf8');
  assert(/CutsceneCustomStages\?\.\[stage\.action\]/.test(game), 'the runner dispatches custom beats');
  assert(/hakaru-story-cutscenes\.js\?v=[A-Za-z0-9_-]+/.test(fs.readFileSync(path.join(root, 'docs/index.html'), 'utf8')), 'module is loaded');
  console.log('hakaru story cutscenes: OK');
})().catch(error => { console.error(error); process.exit(1); });
