#!/usr/bin/env node
'use strict';

// Exercises the real browser module and world-popup bridge with a small mobile-safe DOM stub.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

let now = 1000; // Deterministic shared clock for world reward lifetime and readout deadlines.
let timerId = 0; // Test timer handles ensure time advances without waiting nine real seconds.
const timers = new Map(); // Timer callbacks keyed by id with their due timestamps.
const listeners = new Map(); // Visibility listeners used to test tab-background reading pauses.
const microtasks = []; // Deferred world popup batches under explicit test control.
const drawnText = []; // Capture actual canvas fill operations and their shadow state.

class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.attributes = {};
    this.style = {};
    this.textContent = '';
    this.hidden = false;
    this.parentNode = null;
    this.isConnected = false;
    if (tag === 'canvas') this.getContext = () => ({
      measureText: text => ({ width: String(text).length * 10 }),
      strokeText() {}, fillText(text) { drawnText.push({ text, shadowColor: this.shadowColor, shadowBlur: this.shadowBlur }); },
    }); // Mimics only the text metrics and drawing needed to create actual popup planes.
  }
  setAttribute(key, value) { this.attributes[key] = value; }
  append(...elements) { for (const element of elements) this.appendChild(element); }
  appendChild(child) {
    this.children.push(child);
    child.parentNode = this;
    child.isConnected = this.isConnected;
    return child;
  }
  remove() {
    if (this.parentNode) this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1);
    this.parentNode = null;
    this.isConnected = false;
  }
}
const body = new Element('body'); // Mounted root of the test page.
body.isConnected = true;
const document = {
  body, hidden: false,
  createElement: tag => new Element(tag),
  addEventListener(type, listener) { listeners.set(type, listener); },
}; // Minimal DOM makes it possible to check exact row count and queue contents.
const FakeDate = class extends Date { static now() { return now; } }; // Lets both modules observe the same controllable elapsed time.
const setTimeoutFake = (fn, delay) => { const id = ++timerId; timers.set(id, { fn, due: now + delay }); return id; }; // Schedules test callbacks.
const clearTimeoutFake = id => timers.delete(id); // Allows the readout to reschedule its earliest expiration.

class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  setFromMatrixColumn(matrix, axis) { this.x = axis === 0 ? 1 : 0; this.y = axis === 1 ? 1 : 0; this.z = axis === 2 ? 1 : 0; return this; }
  copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
  normalize() { return this; }
  clone() { return new Vector3(this.x, this.y, this.z); }
  add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; }
  addScaledVector(v, scale) { this.x += v.x * scale; this.y += v.y * scale; this.z += v.z * scale; return this; }
}
class Disposable { dispose() {} }
class Plane {
  constructor(geometry, material) {
    this.geometry = geometry;
    this.material = material;
    this.position = new Vector3();
    this.quaternion = { copy() {} };
    this.scale = { setScalar() {} };
    this.userData = {};
    this.parent = null;
  }
}
const THREE = {
  Vector3, CanvasTexture: Disposable, PlaneGeometry: Disposable,
  MeshBasicMaterial: class extends Disposable { constructor() { super(); this.opacity = 1; } },
  Mesh: Plane, SRGBColorSpace: 'srgb', LinearFilter: 1, DoubleSide: 2,
}; // Three.js subset needed by the actual world reward renderer.
const scene = {
  add(plane) { plane.parent = this; },
  remove(plane) { plane.parent = null; },
}; // Scene stub owns and releases the popup planes like the live world.
const playerRoot = {
  updateWorldMatrix() {},
  getWorldPosition(out) { out.x = 0; out.y = 1; out.z = 0; },
}; // Avatar anchor used by WorldPopupText to place its five-row list.
const window = {}; // Both browser modules register their APIs on this shared global.
const context = vm.createContext({
  window, document, THREE, Date: FakeDate,
  performance: { now: () => now }, setTimeout: setTimeoutFake, clearTimeout: clearTimeoutFake,
  queueMicrotask: fn => microtasks.push(fn), console,
});
const execute = path => vm.runInContext(fs.readFileSync(path, 'utf8'), context, { filename: path }); // Runs the shipped source instead of a duplicated queue algorithm.
execute('docs/js/reward-readout.js');
const hud = window.RewardReadout; // Public queue and mobile debug snapshot under test.
const snapshot = () => hud.debugSnapshot(); // Convenience for assertions on displayed and waiting rows.
const advance = duration => {
  now += duration;
  for (let i = 0; i < 50; i++) {
    const due = [...timers].filter(([, timer]) => timer.due <= now).sort((a, b) => a[1].due - b[1].due)[0]; // Executes the earliest due timeout first.
    if (!due) return;
    timers.delete(due[0]);
    due[1].fn();
  }
  throw new Error('Timer callbacks did not settle');
};
const flushMicrotasks = () => { while (microtasks.length) microtasks.shift()(); }; // Runs one grouped reward burst.

assert.equal(hud.enqueue('damage', '-10'), false, 'damage floaters never enter the found list');
assert.equal(hud.enqueue('skillXp', '-3 XP'), false, 'negative experience is not an acquisition');
for (let i = 1; i <= 5; i++) assert.equal(hud.enqueue('loot', '+' + i + ' item'), true);
assert.equal(snapshot().visible.length, 5);
assert.equal(body.children[0].children[1].children.length, 5, 'the DOM list contains exactly five reward rows');
hud.enqueue('skillXp', '+6 XP');
hud.enqueue('skillXp', '+6 XP');
assert.equal(snapshot().visible.length, 5, 'new rewards cannot evict a row early');
assert.equal(snapshot().waiting, 2);
assert.equal(snapshot().waitingGroups, 1, 'adjacent identical overflow rewards are coalesced without losing count');
advance(8999);
assert.equal(snapshot().waiting, 2, 'readable rows survive until their full lifetime');
advance(1);
assert.deepEqual(Array.from(snapshot().visible, entry => entry.text), ['+6 XP'], 'the next waiting batch appears once slots have expired');
assert.equal(snapshot().visible[0].count, 2);
assert.equal(body.children[0].children[1].children[0].textContent, '+6 XP ×2');
assert.equal(snapshot().waiting, 0);

hud.clear();
hud.enqueue('loot', '+7 leaf');
document.hidden = true;
listeners.get('visibilitychange')();
advance(25000);
assert.equal(snapshot().visible.length, 1, 'a backgrounded page does not consume reading time');
document.hidden = false;
listeners.get('visibilitychange')();
advance(8999);
assert.equal(snapshot().visible.length, 1, 'the remaining reading interval resumes when visible');
advance(1);
assert.equal(snapshot().visible.length, 0);
assert.equal(body.children[0].hidden, true, 'empty HUD never covers the gameplay view');

// The discovery feed must not consume an item row or require any item gains.
hud.enqueueDiscovery('Great Fey');
hud.enqueueDiscovery('Great Fey');
hud.enqueueDiscovery('Burning Health');
for (let i = 0; i < 5; i++) hud.enqueue('loot', '+1 item ' + i);
assert.equal(snapshot().visible.length, 5);
assert.equal(snapshot().discovery.text, 'Great Fey');
assert.equal(snapshot().discoveriesWaiting, 1);
assert.equal(body.children[0].children[2].children.length, 1, 'only one discovery row beneath Found');
assert.match(body.children[0].children[2].children[0].textContent, /Compendium updated: Great Fey/);
advance(9000);
assert.equal(snapshot().visible.length, 0);
assert.equal(snapshot().discovery.text, 'Burning Health');
assert.equal(body.children[0].hidden, false, 'discovery remains visible when Found is empty');
assert.equal(body.children[0].children[0].style.display, 'none');
document.hidden = true;
listeners.get('visibilitychange')();
advance(20000);
document.hidden = false;
listeners.get('visibilitychange')();
advance(8999);
assert.equal(snapshot().discovery.text, 'Burning Health', 'background time is excluded');
advance(1);
assert.equal(snapshot().discovery, null);
assert.equal(body.children[0].hidden, true);
hud.enqueue('loot', '+1 leaf');
hud.enqueueDiscovery('Northern Cliffs');
hud.enqueueDiscovery('Tothal');
hud.clearDiscoveries();
assert.equal(snapshot().discoveriesWaiting, 0);
assert.equal(snapshot().discovery, null);
assert.equal(snapshot().visible.length, 1, 'clearing discoveries does not clear Found');
hud.clear();

execute('docs/js/world-popup-text.js');
const world = window.WorldPopupText; // Real five-row world list being integrated with the readout.
world.init({ THREE, playerRoot, camera: { matrixWorld: {}, quaternion: {} }, getActiveScene: () => scene });
hud.clear();
for (let i = 1; i <= 6; i++) world.queueReward('loot', '+' + i + ' rock');
flushMicrotasks();
assert.deepEqual(Array.from(snapshot().visible, entry => entry.text), ['+1 rock'], 'a sixth world reward forwards the evicted oldest entry');
world.update(now + 3201);
assert.deepEqual(Array.from(snapshot().visible, entry => entry.text), ['+1 rock', '+2 rock', '+3 rock', '+4 rock', '+5 rock'], 'expired world rewards retain their acquisition order');
assert.equal(snapshot().waiting, 1, 'the sixth reward waits instead of discarding the first row');
advance(9000);
assert.deepEqual(Array.from(snapshot().visible, entry => entry.text), ['+6 rock'], 'the last acquired reward eventually becomes readable');

hud.clear();
world.queueReward('skillXp', '+9 Mining XP');
flushMicrotasks();
assert.equal(world.releaseScene(scene), 1, 'zone disposal releases its active reward plane');
assert.deepEqual(Array.from(snapshot().visible, entry => entry.text), ['+9 Mining XP'], 'scene release preserves already displayed XP in the HUD');
world.clear();
hud.clear();
assert.equal(snapshot().visible.length, 0);
assert.equal(snapshot().waiting, 0, 'explicit clear drops all stale session rewards');

// Authoring an XP popup as Float+ must not silently disable its reward-history handoff.
world.showChange('masteryXp', 4, { text: '+4 Pick Mastery', mode: 'floatPlus' });
flushMicrotasks();
world.update(now + 1400);
assert.deepEqual(Array.from(snapshot().visible, entry => entry.text), ['+4 Pick Mastery'], 'Float+ XP also reaches the found list');
world.clear();
hud.clear();

// A destroyed/rebuilt HUD must retain active entries, not replace them with empty markup.
hud.enqueue('loot', '+1 Pine Cone');
const mountedHud = body.children[0]; // Original HUD node must survive a detach and reattach.
mountedHud.remove();
assert.equal(mountedHud.isConnected, false);
hud.enqueue('loot', '+2 Pine Cone');
assert.equal(body.children[0], mountedHud, 'recreated HUD reuses its existing rows');
assert.deepEqual(Array.from(snapshot().visible, entry => entry.text), ['+1 Pine Cone', '+2 Pine Cone']);
assert.equal(mountedHud.children[1].children.length, 2, 'reattached DOM still contains the visible rows');
hud.clear();

// Rewards gained before body creation should drain when the page becomes interactive.
const savedBody = document.body; // Restored after the pre-DOM-ready queue test.
document.body = null;
hud.enqueue('loot', '+3 Willow Leaf');
hud.enqueue('skillXp', '+5 Foraging XP');
assert.equal(snapshot().visible.length, 0);
assert.equal(snapshot().waiting, 2, 'pre-body rewards remain queued');
document.body = savedBody;
listeners.get('DOMContentLoaded')();
assert.deepEqual(Array.from(snapshot().visible, entry => entry.text), ['+3 Willow Leaf', '+5 Foraging XP']);
hud.clear();

// Popup text materials are pooled, not disposed: disposing the last one let three.js
// delete their shared shader program, so the next damage number recompiled it.
{
  const added = [];
  const realAdd = scene.add;
  scene.add = function (plane) { added.push(plane); return realAdd.call(this, plane); };
  world.clear();
  const pooledBefore = world.debugSnapshot().popupMaterials;
  world.showChange('damage', -7, { text: '-7', mode: 'floatPlus', root: playerRoot });
  flushMicrotasks();
  const first = added.at(-1);
  assert.ok(first?.material, 'a damage popup plane was added');
  const firstMap = first.material.map;
  world.update(now + 60000); // Long past its lifetime: disposed.
  world.showChange('damage', -9, { text: '-9', mode: 'floatPlus', root: playerRoot });
  flushMicrotasks();
  const second = added.at(-1);
  assert.notEqual(second, first, 'a new popup plane');
  assert.equal(second.material, first.material, 'the faded popup\'s material (and its compiled program) is reused');
  assert.ok(second.material.map && second.material.map !== firstMap, 'with the new popup\'s own texture');
  assert.equal(second.material.opacity, 1, 'opacity reset for the new popup');
  const pooled = world.debugSnapshot().popupMaterials;
  assert.ok(pooled.reused > pooledBefore.reused, 'reuse counted');
  assert.equal(pooled.disposed, 0, 'pooled materials are never disposed while the pool has room');
  world.clear();
  scene.add = realAdd;
}

// Earned and normal copies of the same item retain independent presentation through the world-to-HUD handoff.
world.clear();
hud.clear();
const earnedPlanes = []; // Actual planes added for this mixed reward burst.
const oldSceneAdd = scene.add;
scene.add = function (plane) { earnedPlanes.push(plane); return oldSceneAdd.call(this, plane); };
drawnText.length = 0;
world.queueReward('loot', '+1 Bronze Coin');
world.withBonusReward(() => world.queueReward('loot', '+1 Bronze Coin'));
assert.throws(() => world.withBonusReward(() => { throw Error('grant failed'); }));
world.queueReward('loot', '+1 Bronze Coin');
flushMicrotasks();
scene.add = oldSceneAdd;
assert.equal(drawnText.length, 3);
assert.deepEqual(drawnText.map(entry => entry.shadowColor), [undefined, '#ffcf58', undefined], 'only earned text is painted with a glow');
assert(drawnText[1].shadowBlur > 0);
world.update(now + 1);
const [firstY, bonusY, lastY] = earnedPlanes.map(plane => plane.position.y);
assert(firstY > bonusY && bonusY > lastY, 'bonus text stays in its intended row');
assert(Math.abs((firstY - bonusY) - (bonusY - lastY)) < 1e-9, 'bonus halo does not distort row spacing');
assert(Math.abs(earnedPlanes[0].position.x - earnedPlanes[1].position.x) < 1e-9, 'same-length glyphs retain the original left alignment');
world.update(now + 3201);
assert.deepEqual(Array.from(snapshot().visible, entry => entry.bonusReward), [false, true, false]);
const rewardRows = body.children[0].children[1].children; // The actual readout rows, not only their metadata.
assert.ok(rewardRows[1].style.textShadow.includes('#ffcf58'));
assert.ok(!rewardRows[0].style.textShadow && !rewardRows[2].style.textShadow);
hud.clear();
for (let i = 0; i < 5; i++) hud.enqueue('loot', '+1 item');
hud.enqueue('loot', '+1 Bronze Coin');
hud.enqueue('loot', '+1 Bronze Coin', { bonusReward: true });
hud.enqueue('loot', '+1 Bronze Coin', { bonusReward: true });
assert.equal(snapshot().waitingGroups, 2, 'bonus and ordinary items cannot share an overflow group');
advance(9000);
assert.deepEqual(Array.from(snapshot().visible, entry => [entry.bonusReward, entry.count]), [[false, 1], [true, 2]]);
hud.clear();

const html = fs.readFileSync('docs/index.html', 'utf8'); // Ensures the browser loads the HUD before the world popup calls it.
assert(html.indexOf('js/reward-readout.js?') < html.indexOf('js/world-popup-text.js?'));
const css = fs.readFileSync('docs/style.css', 'utf8'); // Ensures missing HUD styling cannot silently ship.
assert(css.includes('#rewardReadout[hidden]'));
assert(css.includes('pointer-events: none; /* Never steals mobile movement'));
// Connect actual discoveries to the actual HUD, including persistence and character isolation.
const discoveryNotices = []; // Captures character save patches and allows rehydration checks.
const player = {}; // The local actor is the only valid recipient of experience-based effects.
Object.assign(window, {
  __hobunjiPlayerProfile: { characterId: 'compendium-test-a' },
  __hobunjiGameStarted: true,
  Combat: { deps: { player } },
  ResourceSystem: { AFFLICTIONS: { burningHealth: { name: 'Burning Health' }, frostbittenStamina: {name:'Frostbitten Stamina'} }, TIMED_DEBUFFS: { heavy: { name: 'Heavy' } } },
  CharacterMetaSave: { schedule: patch => discoveryNotices.push(patch) },
  CreatureGenetics: {
    PATTERN_DEFS: { wolf: [] },
    genotypeTraits: () => ({ colors:[{id:'base',color:'#AABBCC'},{id:'secondary',color:'#112233'}], patterns:[{enabled:true,label:'Stripe',color:'#112233'},{enabled:false,label:'Carrier only',color:'#998877'}] }),
  },
  EnchantmentSystem: { DEFINITIONS: { burning: {}, frostbitten:{} } },
});
execute('docs/js/compendium-lore-data.js');
execute('docs/js/compendium-discovery.js');
const discoveries = window.CompendiumDiscovery;
discoveries.playerEffect({}, 'burningHealth');
assert.equal(discoveries.hasEffect('burningHealth'),false,'an enemy application does not unlock player knowledge');
discoveries.playerEffect(player,'burningHealth');
discoveries.playerEffect(player,'burningHealth');
assert.equal(snapshot().discovery.text,'Burning Health');
assert.equal(snapshot().discoveriesWaiting,0,'reapplication does not announce a discovery');
discoveries.gearChanged({ tools:{sword:true}, weaponEnchantments:{sword:{base:['frostbitten']}, enemy:{base:['burning']}} });
assert.equal(discoveries.hasEffect('frostbittenStamina'),true,'owned enchantments teach the produced status');
discoveries.dialogue('My tooth hurts in this hollow.');
assert.equal(discoveries.loreEntries().length,0,'common lowercase words do not reveal proper names');
discoveries.dialogue('Hobunji Hollow and the Great Fey.');
assert.ok(discoveries.loreEntries().some(row=>row.title==='Hobunji Hollow'));
assert.ok(discoveries.loreEntries().every(row=>row.description===window.CompendiumLoreData.find(def=>def.title===row.title).description));
const wolf = {creatureKey:'wolf',def:{label:'Wolf',diet:'carnivore'},genotype:{},areaId:'here',health:1,x:1,y:1,avatarRef:{group:{visible:true}}};
discoveries.wildlifeCombat(wolf, {});
assert.equal(discoveries.wildlifeEntries().length,0,'unrelated AI combat does not teach wildlife');
discoveries.wildlifeCombat(wolf, player);
assert.equal(discoveries.wildlifeEntries().length,1);
assert.deepEqual(Array.from(discoveries.wildlifeEntries()[0].patterns),['Stripe'],'unexpressed carrier genes remain unknown');
assert.deepEqual(Array.from(discoveries.wildlifeEntries()[0].primary),['#aabbcc']);
assert.deepEqual(Array.from(discoveries.wildlifeEntries()[0].secondary),['#112233']);
const before = snapshot().discoveriesWaiting;
discoveries.wildlifeCombat(player,wolf);
discoveries.wildlifeLoot(wolf);
assert.equal(snapshot().discoveriesWaiting,before,'repeated interaction cannot fill the HUD queue');
const savedDiscoveryProfile = window.__hobunjiPlayerProfile;
assert.ok(discoveryNotices.length>0);
window.__hobunjiPlayerProfile = {characterId:'compendium-test-b'};
assert.equal(discoveries.hasEffect('burningHealth'),false);
assert.equal(discoveries.wildlifeEntries().length,0);
assert.equal(snapshot().discovery,null,'previous character notifications are cleared');
window.__hobunjiPlayerProfile = savedDiscoveryProfile;
assert.equal(discoveries.hasEffect('burningHealth'),true,'discovered knowledge is restored from the character save');
assert.equal(snapshot().discovery,null,'rehydration does not replay notifications');
hud.clear();
console.log('Timed five-row loot/XP readout, single-row Compendium discoveries, character persistence and isolation, FIFO overflow, background pause, world expiry, and zone release: ok');
