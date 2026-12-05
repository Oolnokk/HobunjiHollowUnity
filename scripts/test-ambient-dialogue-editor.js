#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');
const hub = read('docs/tools/index.html');
const editor = read('docs/tools/ambient-dialogue-editor/index.html');
const simpleVoiceEditor = read('docs/js/animal-voice-simple-editor.js');
const runtime = read('docs/js/ambient-dialogue.js');
const vocalRuntime = read('docs/js/animal-vocalizations.js');
const playback = read('docs/js/animal-voice-independent-playback.js');
const config = JSON.parse(read('docs/config/dialogue/ambient-dialogue.json'));
const utteranceIndex = JSON.parse(read('docs/assets/audio/sfx/utterances/index.json'));

assert.doesNotThrow(() => new vm.Script(runtime), 'ambient dialogue runtime parses');
assert.doesNotThrow(() => new vm.Script(vocalRuntime), 'animal vocal runtime parses');
assert.doesNotThrow(() => new vm.Script(playback), 'fixed animal playback parses');
assert.doesNotThrow(() => new vm.Script(simpleVoiceEditor), 'simple animal voice editor parses');
assert(hub.includes('ambient-dialogue-editor/index.html'), 'tool hub links Ambient Dialogue editor');
assert(editor.includes('Greeting pool'), 'base editor still exposes NPC greeting settings');
assert(editor.includes('Audience reactions'), 'base editor still exposes crowd reactions');
assert(editor.includes('Nickname this NPC uses'), 'directional NPC nicknames remain authorable');
assert(editor.includes('ambient-dialogue.json'), 'editor imports/exports shared runtime config');
assert(editor.includes('animal-voice-independent-playback.js'), 'animal editor loads fixed voice playback helper');
assert.doesNotMatch(editor, /tempoMin|tempoMax|pitchMinSemitones|pitchMaxSemitones|tempoContour|pitchContourSemitones|frequency analysis|normalization/i, 'base editor no longer contains dead modulation UI');

const uploadedOggNames = fs.readdirSync(path.join(root, 'docs/assets/audio/sfx/utterances')).filter(name => /\.ogg$/i.test(name)).sort(); // Manifest must include every supported uploaded utterance, including future uploads.
assert.deepEqual(utteranceIndex.clips.map(entry => entry.file).sort(), uploadedOggNames, 'utterance index exposes every uploaded .ogg sound');
assert.equal(new Set(utteranceIndex.clips.map(entry => entry.file)).size, uploadedOggNames.length, 'utterance library has no duplicate filenames');
for (const species of ['moot', 'pingdort', 'tzatzul', 'tzatzul-hatchling', 'skeeri-small', 'skeeri-medium', 'skeeri-large', 'honeyfuzzle']) assert(editor.includes(`id:'${species}'`), `new creature appears in animal editor: ${species}`);
assert.match(simpleVoiceEditor, /animal\.id === 'honeyfuzzle'/, 'buzz-only Honeyfuzzle does not offer nonfunctional utterance assignments');
assert.match(simpleVoiceEditor, /UTTERANCE_INDEX_URL = '\.\.\/\.\.\/assets\/audio\/sfx\/utterances\/index\.json'/, 'Animals tab reads the manifest rather than a hardcoded species pool');
assert.doesNotMatch(simpleVoiceEditor, /VOICE_CLIPS\[/, 'simple editor no longer depends on hardcoded voice pools');
assert.match(simpleVoiceEditor, /Simple voice model:/, 'Animals tab uses simple fixed voice model');
assert.match(simpleVoiceEditor, /Global recording base tuning/, 'each indexed source sound gets one global base tuning');
assert.match(simpleVoiceEditor, /Base speed ×/, 'recording base speed is authorable');
assert.match(simpleVoiceEditor, /Base pitch \(st\)/, 'recording base pitch is authorable');
assert.match(simpleVoiceEditor, /Global size pitch · shared by every species/, 'one global Small/Medium/Large pitch map is authorable');
assert.match(simpleVoiceEditor, /Passive chatter/);
assert.match(simpleVoiceEditor, /Warning \/ discovery/);
assert.match(simpleVoiceEditor, /Threat growl/);
assert.match(simpleVoiceEditor, /Choose any indexed recordings this response may use/, 'response-specific library selection is authorable');
assert.match(simpleVoiceEditor, /All library sounds/, 'author can rapidly experiment with the complete library');
assert.match(simpleVoiceEditor, /Filter utterance library/, 'utterance library is searchable by description/tag/filename');
assert.match(simpleVoiceEditor, /data-utterance-field="tempo"/, 'each utterance has exact tempo');
assert.match(simpleVoiceEditor, /data-utterance-field="pitchSemitones"/, 'each utterance has exact pitch');
assert.match(simpleVoiceEditor, /Add utterance/, 'response length is explicit instead of randomized repeat modulation');
assert.match(simpleVoiceEditor, /Discovery announcements/, 'treasure/den/camp text authoring remains available');
assert.doesNotMatch(simpleVoiceEditor, /frequency analysis|normalization|contour|tempo min|tempo max|pitch min|pitch max/i, 'old modulation/analyzer controls are gone');

assert.match(vocalRuntime, /utterances/, 'runtime consumes explicit fixed utterance lists');
assert.match(vocalRuntime, /clipTuning: \{ \.\.\.\(common\.clipTuning \|\| \{\}\) \}/, 'runtime uses global recording base tuning only');
assert.match(vocalRuntime, /globalSizePitchMap/, 'runtime has one global size-pitch source');
assert.doesNotMatch(vocalRuntime, /tempoMin|tempoMax|pitchMinSemitones|pitchMaxSemitones|tempoContour|pitchContourSemitones/, 'runtime no longer interprets modulation ranges/curves');
assert.match(playback, /UTTERANCE_BASE = 'assets\/audio\/sfx\/utterances\/'/, 'playback routes authored sounds to utterance folder');
assert.match(playback, /LEGACY_ALIASES/, 'renamed existing sounds remain backwards compatible');
assert.match(playback, /LEGACY_SPECIES_DEFAULTS/, 'missing allowlists retain each species old sounds');
assert.match(playback, /clipTuning\.tempo \* utteranceTempo/, 'playback combines base recording speed with exact utterance tempo');
assert.match(playback, /clipTuning\.pitchSemitones \+ utterancePitch \+ sizePitch/, 'playback combines only requested pitch layers');
assert.doesNotMatch(playback, /yinFrame|spectralCentroid|setNormalizationProfiles|spliceTempoChannels/, 'analysis/normalization/splice modulation code is removed');

const animalConfigText = JSON.stringify(config.animalVocalizations || {});
assert.doesNotMatch(animalConfigText, /tempoMin|tempoMax|pitchMinSemitones|pitchMaxSemitones|tempoContour|pitchContourSemitones/, 'saved config contains only fixed tuning');
assert.deepEqual(config.animalVocalizations?.default?.sizePitchSemitones, { small: 2.5, medium: 0, large: -2.5 }, 'size-class pitch is one global map');
assert.ok(Array.isArray(config.animalVocalizations?.drenkirra?.warning?.utterances), 'Drenkirra warning has explicit utterance rows');
assert.ok(Array.isArray(config.animalVocalizations?.grehlr?.growl?.utterances), 'Grehlr growl has explicit utterance rows');

const indexedNames = new Set(utteranceIndex.clips.map(entry => entry.file));
for (const entry of utteranceIndex.clips) {
  assert.ok(fs.existsSync(path.join(root, 'docs/assets/audio/sfx/utterances', entry.file)), `indexed file exists: ${entry.file}`);
}
for (const replacement of Object.values(utteranceIndex.legacyAliases || {})) assert.ok(indexedNames.has(replacement), `alias target is indexed: ${replacement}`);
for (const species of ['skeeri-small', 'tzatzul', 'pingdort']) {
  const authored = config.animalVocalizations?.[species]; // Imported editor assignment must remain in the shipped runtime config.
  assert.ok(authored, `authored animal voice profile exists: ${species}`);
  for (const response of ['chatter', 'warning', 'growl']) {
    const clips = authored[response]?.allowedClips; // Check that each imported response references shipped utterance audio.
    assert.ok(Array.isArray(clips) && clips.length, `authored ${species} ${response} has clips`);
    for (const clip of clips) assert.ok(indexedNames.has(clip), `authored ${species} ${response} clip is indexed: ${clip}`);
  }
}
for (const fileName of Object.keys(config.animalVocalizations?.default?.clipTuning || {})) {
  assert.ok(indexedNames.has(fileName), `global authored recording tuning points to indexed clip: ${fileName}`);
}


assert(runtime.includes('npcGreetings'), 'runtime consumes per-NPC greeting pools');
assert(runtime.includes('npcNicknames'), 'runtime consumes directional NPC nicknames');
assert(runtime.includes('firstNameWord'), 'NPC target-name fallback remains');
assert(runtime.includes('ConditionRegistry.pickBestEntry'), 'ambient nickname conditions still use main dialogue selector');
assert(runtime.includes('getWeekDay'), 'runtime resolves {weekDay} through calendar');
assert(runtime.includes('getDayPart'), 'runtime resolves {dayPart} through clock');
assert(Object.keys(config.npcGreetings || {}).length, 'sample NPC greeting data exists');
assert(Object.keys(config.companionTreasureLines || {}).length, 'sample animal treasure text exists');

const nick = config.npcNicknames || {};
assert.equal(nick.sloomi?.kzubug, 'Dad');
assert.equal(nick.nashka_khibu?.dzahiri_khibu, 'Mom');
assert.equal(nick.nashka_khibu?.dzibim_khibu, 'Dad');
assert.equal(nick.nashka_khibu?.kaboku_kunji, 'Grandpa');
assert.equal(nick.spearhead_unumanuk?.teacup_unumanuk, 'Mother');
assert.equal(nick.oddclaw_unumanuk?.spearhead_unumanuk, 'Father');
assert.equal(nick.oddclaw_unumanuk?.teacup_unumanuk, 'Grandmother');
assert.equal(nick.aliri_ginju?.gikali_ginju, 'Mama');
assert.equal(nick.aliri_ginju?.gorobi_ginju, 'Papa');
assert.equal(nick.gantami_ginju?.gikali_ginju, 'Mama');
assert.equal(nick.gantami_ginju?.gorobi_ginju, 'Papa');
assert.equal(nick.takua_ao_hakaru?.namui_u_hakaru, 'Sis');
assert.equal(nick.namui_u_hakaru?.takua_ao_hakaru, 'Tak');


const weekdayNames = ['Anan', 'Hronu', 'Kruru', 'Muunu', 'Naru', 'Tothu', 'Uung']; // Calendar order, starting on raw day 1.
assert.deepEqual(Object.keys(config.weekdayGreetings), weekdayNames);
for (const dayName of weekdayNames) {
  assert.equal(config.weekdayGreetings[dayName].length, 3);
  assert(config.weekdayGreetings[dayName].every(line => line.includes(dayName)), dayName + ': each remark teaches its own weekday');
}
const calendarWindow = {}; // Actual calendar classifier, not a duplicate formula.
vm.runInNewContext(read('docs/js/calendar-system.js'), { window: calendarWindow, THREE: { Color: class { setHSL() { return this; } } } });
const weekdayForDay = calendarWindow.CalendarSystem.weekdayNameForDay;
assert.deepEqual(weekdayNames, weekdayNames.map((_, i) => weekdayForDay(i + 1)));
const weekdayWindow = {}; // Isolated production selection and template helpers with real authored config.
const weekdayRuntime = runtime.replace('window.AmbientDialogue = api;', 'window.testWeekday = { state, weekdayGreetingFor, greetingLinesFor, templateLine, mergeSettings, tryGreeting, crowd, resolveAlcoholOffer, setShow: fn => { show = fn; } }; window.AmbientDialogue = api;');
vm.runInNewContext(weekdayRuntime, { window: weekdayWindow, localStorage: { setItem() {}, getItem() { return null; } } });
const weekdayHelpers = weekdayWindow.testWeekday;
weekdayHelpers.state.settings = weekdayHelpers.mergeSettings(config);
weekdayHelpers.state.deps = { getWeekDay: weekdayForDay };
for (const day of [...Array.from({ length: 14 }, (_, i) => i + 1), 28, 29, 335, 336, 337, 338]) {
  const expected = config.weekdayGreetings[weekdayForDay(day)];
  let selected = 0; // Count selected ordinary greetings to ensure the pool is occasional, not universal.
  const variants = new Set();
  for (let i = 0; i < 100; i++) {
    const walker = { rec: { id: 'weekday-test-' + i } };
    const line = weekdayHelpers.weekdayGreetingFor(walker, 'player', day);
    assert.equal(weekdayHelpers.weekdayGreetingFor(walker, 'player', day), line, 'same NPC/day is deterministic');
    assert.equal(weekdayHelpers.weekdayGreetingFor(walker, 'other-npc', day), null);
    assert.equal(weekdayHelpers.weekdayGreetingFor({ rec: { ...walker.rec, isChild: true } }, 'player', day), null);
    if (!line) continue;
    for (const excluded of [
      { rec: { ...walker.rec, role: 'child' } },
      { rec: { ...walker.rec, tags: ['villager', 'child'] } },
      { rec: { ...walker.rec, tags: ['porakaneki'] } },
      { rec: { ...walker.rec, tags: ['baruhi'] } },
      { rec: { ...walker.rec, species: 'Omgurku' } },
      { rec: { ...walker.rec, appearance: { speciesId: 'porakaneki' } } },
      { rec: { ...walker.rec }, isTribeHunter: true },
      { rec: { ...walker.rec }, isPorakanekiHunter: true },
      { rec: { ...walker.rec }, tribeId: 'omgurku' },
      { rec: { ...walker.rec }, isBarbarian: true },
    ]) {
      assert.equal(weekdayHelpers.weekdayGreetingFor(excluded, 'player', day), null, 'excluded speaker cannot use weekday pool even on an eligible roll');
    }
    selected++;
    variants.add(line);
    assert(expected.includes(line), 'only the current weekday can be selected');
    const selection = {}; // Source metadata follows rendered text.
    assert.equal(weekdayHelpers.templateLine('', walker.rec.id, 'player', day, { walker, weekdayLine: line, omitTargetName: true, selection }), line);
    assert.equal(selection.weekday, true);
    assert.equal(weekdayHelpers.templateLine('Player', walker.rec.id, 'player', day, { walker, weekdayLine: 'Happy {weekDay}, {targetName}!', selection }), 'Happy ' + weekdayForDay(day) + ', Player!');
    assert.equal(selection.weekday, true);
    weekdayWindow.RomanceSystem = { spouseDialogueFor: () => ({ greetings: ['Spouse greeting'] }) };
    assert.equal(weekdayHelpers.weekdayGreetingFor(walker, 'player', day), null, 'authored spouse greetings retain priority');
    delete weekdayWindow.RomanceSystem;
    weekdayWindow.DialogueContent = { contextGreeting: () => 'Context greeting' };
    assert.equal(weekdayHelpers.templateLine('', walker.rec.id, 'player', day, { walker, weekdayLine: line, selection }), 'Context greeting');
    assert.equal(selection.weekday, false);
    delete weekdayWindow.DialogueContent;
  }
  assert(selected >= 15 && selected <= 35, 'roughly a quarter of eligible daily greetings');
  assert.equal(variants.size, 3, 'every line is reachable');
}
const authoredNpcs = JSON.parse(read('docs/config/npcs/hobunji-starter-npc-database.json')).npcs; // Actual authored child and tribal records.
for (const id of ['gantami_ginju', 'porakaneki_chief', 'baruhi_chief']) {
  const rec = authoredNpcs.find(npc => npc.id === id);
  assert(rec, 'authored exclusion fixture exists: ' + id);
  for (let day = 1; day <= 28; day++) {
    assert.equal(weekdayHelpers.weekdayGreetingFor({ rec }, 'player', day), null, id + ' never receives shared weekday lines');
  }
}
for (const id of config.weekdayGreetingExcludedNpcIds) for (let day = 1; day <= 28; day++) {
  assert.equal(weekdayHelpers.weekdayGreetingFor({ rec: { id } }, 'player', day), null, id + ' retains the individual weekday opt-out');
}
assert.ok(config.npcGreetings.father_hunundi_hodu.player.includes('A blessed {weekDay}, {targetName}!'), 'authored calendar blessing is preserved');
assert.deepEqual(config.npcAlcoholOffers.leaf.acceptLines, ['Just one swig.'], 'Leaf has only the fitting inherited alcohol acceptance line');
assert.deepEqual(config.voicePools.porakaneki.alcohol.acceptLines, ['I take.', 'Thank you.']);
assert.deepEqual(config.voicePools.leaf.greetings, ['Hey...', 'Hello.']);
for (const id of ['porakaneki_chief','porakaneki_great_camp_shaman','porakaneki_great_camp_merchant','porakaneki_small_test:resident:0']) {
  for (let day = 1; day <= 28; day++) {
    assert.equal(weekdayHelpers.weekdayGreetingFor({rec:{id}},'player',day),null,'Tribal ID alone excludes weekday greetings');
    const spoken = weekdayHelpers.templateLine('Tester',id,'player',day);
    assert(config.voicePools.porakaneki.greetings.map(line=>line.replace('{targetName}','Tester')).includes(spoken),'Actual tribal greeting: '+spoken);
  }
  const offer = weekdayHelpers.resolveAlcoholOffer({rec:{id}});
  assert.equal(offer.accepted,true);
  assert(config.voicePools.porakaneki.alcohol.acceptLines.includes(offer.text),'Actual tribal alcohol response: '+offer.text);
}
assert.equal(weekdayHelpers.templateLine('Pahu','leaf','pahu',1).includes('Pahu') || config.npcGreetings.leaf.friends.pahu.includes(weekdayHelpers.templateLine('Pahu','leaf','pahu',1)),true,'Leaf retains his short named greeting');
assert(!config.voicePools.porakaneki.alcohol.acceptLines.includes(weekdayHelpers.resolveAlcoholOffer({rec:{id:'omgurku_chief'}}).text),'Omgurku retain normal alcohol responses');
for (const id of ['leaf','porakaneki_great_camp_merchant','ordinary_npc']) {
  const pool = config.voicePools[id==='leaf'?'leaf':id.startsWith('porakaneki')?'porakaneki':'']?.crowd || config.crowdLines;
  for (const tone of ['cheer','jeer']) {
    let event; weekdayHelpers.setShow((root,text,opts)=>{event={text,opts};return true});
    weekdayHelpers.crowd({},tone,{speakerId:id});
    assert(pool[tone].includes(event.text),'Crowd source follows voice: '+id);
    weekdayHelpers.crowd({},tone,{speakerId:id,text:'Scripted crowd line'});
    assert.equal(event.text,'Scripted crowd line','Explicit authored event line still wins');
  }
}
weekdayHelpers.state.deps.getWeekDay = () => 'Unknown';
assert.equal(weekdayHelpers.weekdayGreetingFor({ rec: { id: 'test' } }, 'player', 1), null);
assert.match(runtime, /const weekdayLine = override\?\.text \? null : weekdayGreetingFor/);


weekdayHelpers.state.deps = { getWeekDay: weekdayForDay, getCurrentArea: () => 'town', getPlayerName: () => 'Player' };
const greetingDay = 2; // Hronu, selected through the real calendar.
const eligibleId = Array.from({ length: 100 }, (_, i) => 'weekday-test-' + i).find(id => weekdayHelpers.weekdayGreetingFor({ rec: { id } }, 'player', greetingDay));
assert(eligibleId, 'find an eligible ordinary speaker');
const speaker = { rec: { id: eligibleId }, area: 'town', root: { position: { x: 0, z: 0 } } };
const target = { id: 'player', x: 1, z: 0 };
let spoken = null; // Capture actual tryGreeting output without constructing WebGL.
weekdayHelpers.setShow((root, text, options) => { spoken = { root, text, options }; return true; });
function greet(override = null) {
  weekdayHelpers.state.greeted.clear();
  weekdayHelpers.state.proximity.clear();
  weekdayHelpers.state.lastGreetingAt = 0;
  spoken = null;
  assert.equal(weekdayHelpers.tryGreeting(speaker, target, 2000, greetingDay, override), false, 'existing dwell gate');
  assert.equal(weekdayHelpers.tryGreeting(speaker, target, 2400, greetingDay, override), true);
  assert.equal(weekdayHelpers.tryGreeting(speaker, target, 5000, greetingDay, override), false, 'existing once-per-day greeting ledger');
  return spoken;
}
let event = greet();
assert(config.weekdayGreetings.Hronu.includes(event.text));
assert.equal(event.options.vocabulary, false);
assert.match(event.options.traceSource, /weekdayGreetings/);
speaker.rec.role = 'child';
event = greet();
assert.equal(event.options.vocabulary, undefined, 'excluded child falls back to ordinary greetings');
assert.doesNotMatch(event.options.traceSource, /weekdayGreetings/);
delete speaker.rec.role;
speaker.isTribeHunter = true;
event = greet();
assert.doesNotMatch(event.options.traceSource, /weekdayGreetings/, 'tribal speaker falls back to ordinary greetings');
delete speaker.isTribeHunter;
event = greet({ text: 'Quest call-over!' });
assert.equal(event.text, 'Quest call-over!');
assert.equal(event.options.tone, 'quest');
weekdayWindow.DialogueContent = { contextGreeting: () => 'Context greeting' };
event = greet();
assert.equal(event.text, 'Context greeting');
assert.equal(event.options.vocabulary, undefined);
delete weekdayWindow.DialogueContent;
weekdayHelpers.state.settings.weekdayGreetings.Hronu = [];
event = greet();
assert.equal(event.options.vocabulary, undefined, 'empty pools fall back');

assert.match(editor, /data-mode="weekday"/);
assert.match(editor, /state\.config\.weekdayGreetings\[day\]=lines/);
const editorScript = editor.match(/<script>\s*([\s\S]*?)<\/script>/)[1]; // Execute authoring helpers with a small DOM fixture.
const editorPrefix = editorScript.slice(0, editorScript.indexOf("document.querySelectorAll('[data-mode]')"));
const elements = { status: {}, weekdayLines: { value: 'Happy {weekDay}!' }, editor: { lastElementChild: { querySelector: () => elements.preview } }, preview: {} };
const authorWindow = {};
vm.runInNewContext(editorPrefix + '\nwindow.testWeekdayEditor={state, normalizeConfig, renderWeekday, effectiveAlcoholOffer, saveAlcoholOfferField, renderCrowd, WEEKDAYS};', { window: authorWindow, document: { getElementById: id => elements[id] } });
const author = authorWindow.testWeekdayEditor;
assert.deepEqual(Array.from(author.WEEKDAYS), weekdayNames);
author.state.config = author.normalizeConfig({});
author.state.selected = 'Naru';
author.renderWeekday();
assert.equal(elements.preview.textContent, 'Happy Naru!');
elements.weekdayLines.oninput();
assert.equal(author.state.config.weekdayGreetings.Naru[0], 'Happy {weekDay}!');
assert.equal(Object.keys(author.state.config.weekdayGreetings).length, 1);
elements.weekdayLines.value = '';
elements.weekdayLines.oninput();
assert.equal(author.state.config.weekdayGreetings.Naru.length, 0);

// Opening and exporting a dedicated voice must not materialize generic villager lines.
author.state.config = author.normalizeConfig(JSON.parse(JSON.stringify(config)));
const chiefId = 'porakaneki_chief';
const beforeOpen = JSON.stringify(author.state.config);
const chiefPreview = author.effectiveAlcoholOffer(chiefId);
assert.deepEqual(Array.from(chiefPreview.acceptLines), config.voicePools.porakaneki.alcohol.acceptLines);
assert.equal(JSON.stringify(author.state.config), beforeOpen, 'Browsing an inherited voice is non-mutating');
chiefPreview.acceptLines.push('Temporary preview');
assert.equal(JSON.stringify(author.state.config), beforeOpen, 'Preview is detached');
author.saveAlcoholOfferField(chiefId, 'acceptMode', 'never');
assert.deepEqual(Object.keys(author.state.config.npcAlcoholOffers[chiefId]), ['acceptMode'], 'Only the intentionally edited field is persisted');
assert.deepEqual(Array.from(author.effectiveAlcoholOffer(chiefId).refuseLines), config.voicePools.porakaneki.alcohol.refuseLines, 'Other fields still inherit the tribe voice');
const voiceInput={dataset:{voiceId:'porakaneki',voiceField:'cheer'},value:'Good!\nWe win!'};
elements.cheers={};elements.jeers={};elements.editor.querySelectorAll=()=>[voiceInput];
author.renderCrowd();
assert.match(elements.editor.innerHTML,/Porakaneki · ambient voice/);
assert.match(elements.editor.innerHTML,/Leaf · ambient voice/);
voiceInput.oninput();
assert.deepEqual(Array.from(author.state.config.voicePools.porakaneki.crowd.cheer),['Good!','We win!']);
assert.deepEqual(Array.from(author.state.config.crowdLines.cheer),config.crowdLines.cheer,'Voice edits never overwrite generic crowd');
assert.deepEqual(JSON.parse(JSON.stringify(author.state.config)).voicePools.porakaneki.crowd.cheer,['Good!','We win!'],'Dedicated pools survive export serialization');

console.log('Ambient Dialogue editor, weekday greetings, dedicated voices and indexed animal voice checks passed.');