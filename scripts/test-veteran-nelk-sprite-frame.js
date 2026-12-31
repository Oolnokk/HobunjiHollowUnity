#!/usr/bin/env node
'use strict';
// Regression: a veteran nelk kept unloading to the raw sprite (no eyes or
// genotype patterns) during fights. The pounce frame lock requested the
// unscarred genotype, whose cache signature mismatched the scarred bound
// frame, defeating the anti-flash guard and unpinning the scarred composite.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// The veteran owner is the single source for which genotype frames request.
{
  const window = { TownMine: { getTownValue: () => 5 }, CreatureGenetics: { creatureSizeClass: () => 'medium' }, CreatureGeneticsRender: { SPECIES: { nelk: {} } } };
  vm.runInNewContext(fs.readFileSync('docs/js/veteran-wildlife.js', 'utf8'), { window, performance: { now: () => 0 } });
  const plain = { base: { color: '#775533' } };
  const scarred = { ...plain, veteranScars: { rank: 2, seed: 7 } };
  assert.equal(window.VeteranWildlife.renderGenotypeFor({ genotype: plain, _veteranRenderGenotype: scarred }), scarred,
    'frame requests use the scarred render genotype');
  assert.equal(window.VeteranWildlife.renderGenotypeFor({ genotype: plain }), plain, 'non-veterans use their genotype');
  assert.equal(window.VeteranWildlife.renderGenotypeFor(null), null);
}

// Every genotype-bearing setCreatureFrame call site routes through the owner;
// intentional plain binds (null genotype) are untouched.
for (const file of [
  'docs/js/combat/combat-animal-attacks.js',
  'docs/js/amphibious-fishing.js',
  'docs/js/amphibious-fish-corpse-cleanup.js',
  'docs/js/combat/combat-voorg-ass-rear-kick.js',
  'docs/js/player-body-attachment-bridge.js',
]) {
  const source = fs.readFileSync(file, 'utf8');
  assert.match(source, /renderGenotypeFor\?\.\(/, file + ' requests frames via renderGenotypeFor');
  assert.doesNotMatch(source, /setCreatureFrame(?:\?\.)?\([^)]*,\s*(?:c|creature|companion)\.genotype\s*[,)]/,
    file + ' never passes the plain genotype to setCreatureFrame');
}

// Execute the real setCreatureFrame slice from game.js with stubbed caches.
const gameSource = fs.readFileSync('docs/game.js', 'utf8');
const start = gameSource.indexOf('const renderGenotypeFor =');
const end = gameSource.indexOf('// Ground-anchor scan/offset now live in', start);
assert(start >= 0 && end > start, 'setCreatureFrame slice present');

function makeHarness() {
  const bound = new Map(); // avatarRef -> retained key
  const cacheFront = new Map();
  const retained = [];
  let genoTex = null; // What _getGenotypeTextures returns; tests set it.
  const window = {
    VeteranWildlife: { renderGenotypeFor: c => c?._veteranRenderGenotype || c?.genotype || null },
    CreatureGeneticsRender: {
      // Mirrors the real signature: scar suffix appended last.
      genotypeSignature: (kind, genotype) => {
        const base = genotype?.base?.color || '';
        const scar = genotype?.veteranScars;
        return scar ? `${base}|scar:${scar.rank}:${scar.seed}` : base;
      },
    },
    CreatureTextureCache: {
      isDisposed: () => false,
      genotypeFrameSetKey: key => {
        const parts = String(key).split('|');
        return parts.length >= 4 ? [parts[0], ...parts.slice(2, -1)].join('|') : key;
      },
    },
  };
  const context = {
    window,
    console,
    _genotypeTexCache: { front: cacheFront, back: new Map() },
    _genotypeTextureResidency: {
      keyFor: avatar => bound.get(avatar) ?? null,
      retain: (avatar, key) => { retained.push(key); if (key) bound.set(avatar, key); else bound.delete(avatar); },
    },
    _getGenotypeTextures: () => genoTex,
    _getCreatureFrontTexture: url => ({ plain: url }),
    _getCreatureBackTexture: url => ({ plainBack: url }),
  };
  vm.createContext(context);
  vm.runInContext(gameSource.slice(start, end), context);
  return {
    setCreatureFrame: context.setCreatureFrame,
    bound, cacheFront, retained,
    setGenoTex: value => { genoTex = value; },
  };
}

function makeAvatar(map) {
  return {
    frontPlane: { name: 'x_front_plane', material: { map } },
    backPlane: { name: 'x_back_plane', material: { map } },
  };
}

const plainGenes = { base: { color: '#775533' } };
const scarredGenes = { ...plainGenes, veteranScars: { rank: 2, seed: 7 } };
const scarredKey = 'nelk|run1|#775533|scar:2:7|o';

// 1. Unscarred request while a scarred frame is bound: keep the colored
//    frame, never bind plain, never unpin the scarred composite.
{
  const h = makeHarness();
  const scarredTex = { scarred: true };
  const avatar = makeAvatar(scarredTex);
  h.cacheFront.set(scarredKey, scarredTex);
  h.bound.set(avatar, scarredKey);
  const applied = h.setCreatureFrame(avatar, 'nelk_run1.png', 'nelk', 'run1', plainGenes);
  assert.equal(applied, false, 'unscarred request defers to the bound scarred frame');
  assert.equal(avatar.frontPlane.material.map, scarredTex, 'raw sprite never replaces the scarred frame');
  assert.deepEqual(h.retained, [], 'scarred composite is not unpinned');
  assert.equal(avatar._genotypePlainFallback, undefined, 'no plain fallback was bound');
}

// 2. Plain fallback binds only when nothing colored is showing, and marks
//    the avatar so animation keeps retrying even if the frame was once ready.
{
  const h = makeHarness();
  const avatar = makeAvatar(null);
  const applied = h.setCreatureFrame(avatar, 'nelk_run1.png', 'nelk', 'run1', scarredGenes);
  assert.equal(applied, false, 'compose still pending');
  assert.equal(avatar.frontPlane.material.map.plain, 'nelk_run1.png', 'plain sprite is the first-appearance fallback');
  assert.equal(avatar._genotypePlainFallback, true, 'plain fallback invalidates frame readiness');
  // Composite lands: colored frame binds and the retry flag clears.
  const colored = { front: { colored: true }, back: { coloredBack: true }, key: scarredKey };
  h.setGenoTex(colored);
  assert.equal(h.setCreatureFrame(avatar, 'nelk_run1.png', 'nelk', 'run1', scarredGenes), true);
  assert.equal(avatar.frontPlane.material.map, colored.front);
  assert.equal(avatar._genotypePlainFallback, false, 'colored bind clears the fallback flag');
  assert.deepEqual(h.retained, [null, scarredKey]);
}

// 3. A different genotype's colored frame does not satisfy the guard.
{
  const h = makeHarness();
  const otherTex = { other: true };
  const avatar = makeAvatar(otherTex);
  const otherKey = 'nelk|run1|#112233|scar:1:3|o';
  h.cacheFront.set(otherKey, otherTex);
  h.bound.set(avatar, otherKey);
  const applied = h.setCreatureFrame(avatar, 'nelk_run1.png', 'nelk', 'run1', plainGenes);
  assert.equal(applied, false);
  assert.equal(avatar.frontPlane.material.map.plain, 'nelk_run1.png',
    'a different base genotype does not block the plain fallback');
  assert.equal(avatar._genotypePlainFallback, true);
}

// 4. A custom composite bind (voorg-ass kick pose) that asks to keep the
//    genotype pin binds its URL without unpinning the scarred composite.
{
  const h = makeHarness();
  const scarredTex = { scarred: true };
  const avatar = makeAvatar(scarredTex);
  h.cacheFront.set(scarredKey, scarredTex);
  h.bound.set(avatar, scarredKey);
  h.setCreatureFrame(avatar, 'data:image/png;base64,KICK', null, 'idle', null, false, { keepGenotypePin: true });
  assert.equal(avatar.frontPlane.material.map.plain, 'data:image/png;base64,KICK', 'kick composite binds');
  assert.equal(h.bound.get(avatar), scarredKey, 'scarred composite stays pinned during the kick pose');
  assert.deepEqual(h.retained, [scarredKey], 'retain re-asserts the bound key instead of null');
}

// 5. Voorg-ass rear kick: the split pose composes from the scarred render
//    genotype (scars persist through hold/recovery), its cache key separates
//    scar seeds, and applying it keeps the genotype pin.
async function testVoorgKick() {
  const composed = [];
  const frameCalls = [];
  let composeFails = false; // Transient compositor failure must not cache raw fallback art under the scarred key.
  let kickDef = null;
  const window = {
    VeteranWildlife: { renderGenotypeFor: c => c?._veteranRenderGenotype || c?.genotype || null },
    Combat: { animalAttacks: {
      register: (id, def) => { kickDef = def; },
      beginConeLunge: (creature, state) => { state.lungeAngle = 0; },
      advanceConeLunge: () => 'target',
    } },
    AnimalShoulderSpline: { separatorPolygon: (w, h, rest, right) => right
      ? [{ x: w / 2, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: w / 2, y: h }]
      : [{ x: 0, y: 0 }, { x: w / 2, y: 0 }, { x: w / 2, y: h }, { x: 0, y: h }] },
    CreatureGeneticsRender: {
      headRigForKind: () => ({ shoulderRest: { frameShiftX: 0.48, separatorRotationDeg: 0 } }),
      genotypeSignature: (kind, genotype) => {
        const base = genotype?.base?.color || '';
        const scar = genotype?.veteranScars;
        return scar ? `${base}|scar:${scar.rank}:${scar.seed}` : base;
      },
      composeFrame: async (kind, frame, genotype) => {
        composed.push([kind, frame, genotype]);
        if (composeFails) throw new Error('compositor unavailable');
        return { width: 128, height: 75 };
      },
    },
    __farmLog() {},
  };
  const ctx2d = { save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, clip() {}, drawImage() {}, rotate() {}, translate() {}, clearRect() {} };
  const sandbox = vm.createContext({
    window, console, Math, Map, Promise, queueMicrotask,
    document: { createElement: () => ({ getContext: () => ctx2d, toDataURL: () => 'data:image/png;base64,KICK' }) },
    performance: { now: () => 1000 },
    Image: class { set src(url) { this.width = 128; this.height = 75; queueMicrotask(() => this.onload()); } },
  });
  vm.runInContext(fs.readFileSync('docs/js/combat/combat-voorg-ass-rear-kick.js', 'utf8'), sandbox);
  assert.ok(kickDef, 'rear kick registers');
  const deps = { TILE: 32, setCreatureFrame: (...args) => frameCalls.push(args), renderGenotypeFor: window.VeteranWildlife.renderGenotypeFor };
  const makeVeteran = seed => ({
    id: 'vet-' + seed, creatureKey: 'voorg-ass', x: 0, y: 0, health: 80, facing: 0,
    def: { attackRangePx: 32, sprites: { idle: 'idle.png', run: ['run1.png'] } },
    genotype: plainGenes,
    _veteranRenderGenotype: { ...plainGenes, veteranScars: { rank: 2, seed } },
    avatarRef: {},
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));

  const vet = makeVeteran(7);
  const state = {};
  kickDef.start(vet, state, { target: { health: 10, x: 10, y: 0 } }, deps);
  await settle();
  assert.equal(composed.length, 2, 'kick composes idle + run1');
  for (const [kind, frame, genotype] of composed) {
    assert.equal(kind, 'voorg-ass');
    assert.equal(genotype, vet._veteranRenderGenotype, `kick ${frame} composes the scarred genotype, scars persist`);
  }
  state.stage = 'strike'; state.t = 0;
  kickDef.update(vet, state, 0.01, deps);
  const applied = frameCalls.find(args => String(args[1]).startsWith('data:image/png'));
  assert.ok(applied, 'kick composite applied');
  assert.equal(applied[6]?.keepGenotypePin, true, 'kick bind keeps the scarred composite pinned');

  // Same plain genotype, different scar seed: separate cache entry, recomposes.
  const vet2 = makeVeteran(9);
  kickDef.start(vet2, {}, { target: { health: 10, x: 10, y: 0 } }, deps);
  await settle();
  assert.equal(composed.length, 4, 'different scar seed does not reuse the first veteran kick cache');
  assert.equal(composed[2][2], vet2._veteranRenderGenotype);

  // Compositor failure: raw fallback frames are used for that kick but never
  // cached under the scarred key, so the next kick recomposes with scars.
  const vet3 = makeVeteran(11);
  composeFails = true;
  kickDef.start(vet3, {}, { target: { health: 10, x: 10, y: 0 } }, deps);
  await settle(); await settle();
  assert.equal(composed.length, 6, 'failed kick still attempted the scarred compose');
  composeFails = false;
  kickDef.start(vet3, {}, { target: { health: 10, x: 10, y: 0 } }, deps);
  await settle();
  assert.equal(composed.length, 8, 'fallback kick frames were not cached sticky under the scarred key');
  assert.equal(composed[6][2], vet3._veteranRenderGenotype, 'retry composes the scarred genotype again');
}

// 6. Wandering veteran tzatzul shows scars: its flying rig body/wing art is
//    composited through the same VeteranWildlife.scarredCanvas owner (same
//    seed/rank determinism), eyes stay authored, non-veterans are untouched,
//    and remounts reuse the cached scarred canvas.
async function testTzatzulScars() {
  // Wiring: live visuals hand the actor's veteran record to the rig builder.
  const liveSource = fs.readFileSync('docs/js/tzatzul-live-visuals.js', 'utf8');
  assert.match(liveSource, /veteran:\s*actor\.veteran/, 'tzatzul rig appearance carries the veteran record');

  const W = 40, H = 40;
  function makePixels() {
    const data = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < data.length; i += 4) { data[i] = 200; data[i + 1] = 190; data[i + 2] = 180; data[i + 3] = 255; }
    return data;
  }
  class FakeCanvas {
    constructor() { this.width = W; this.height = H; this.pixels = new Uint8ClampedArray(W * H * 4); this.path = []; }
    getContext() {
      const canvas = this;
      return {
        drawImage(source) { canvas.pixels.set(source.pixels); },
        getImageData: () => ({ data: canvas.pixels }),
        putImageData(image) { canvas.pixels = image.data; },
        beginPath() { canvas.path = []; },
        moveTo(x, y) { canvas.path.push([x, y]); },
        lineTo(x, y) { canvas.path.push([x, y]); },
        stroke() { // Paint the scar stroke into the overlay buffer.
          const [r, g, b] = this.strokeStyle.includes('239') ? [239, 151, 166] : [101, 39, 57];
          for (let s = 0; s + 1 < canvas.path.length; s++) {
            const [x0, y0] = canvas.path[s], [x1, y1] = canvas.path[s + 1];
            for (let t = 0; t <= 1; t += 0.02) {
              const x = Math.round(x0 + (x1 - x0) * t), y = Math.round(y0 + (y1 - y0) * t);
              if (x < 0 || y < 0 || x >= W || y >= H) continue;
              const i = (y * W + x) * 4;
              canvas.pixels[i] = r; canvas.pixels[i + 1] = g; canvas.pixels[i + 2] = b; canvas.pixels[i + 3] = 230;
            }
          }
        },
      };
    }
  }
  const sources = {};
  class FakeImage {
    constructor() { this.width = W; this.height = H; this.pixels = makePixels(); }
    set src(url) { sources[url] = this; queueMicrotask(() => this.onload()); }
  }
  const rigImages = [];
  const window = {
    Combat: { animalAttacks: { register() {} } },
    TownMine: { getTownValue: () => 5 },
    CreatureGenetics: { creatureSizeClass: () => 'large' },
    CreatureGeneticsRender: { SPECIES: {} },
    FlyingAnimalRig: {
      normalize: settings => settings,
      create: (settings, images) => { rigImages.push(images); return { root: { traverse() {} }, dispose() {} }; },
    },
    __farmLog() {},
  };
  const sandbox = vm.createContext({
    window, console, Math, Map, Promise, WeakMap, queueMicrotask,
    document: { createElement: () => new FakeCanvas() },
    Image: FakeImage,
    fetch: async () => ({ ok: true, json: async () => ({ talonCarry: {} }) }),
    performance: { now: () => 0 },
  });
  vm.runInContext(fs.readFileSync('docs/js/veteran-wildlife.js', 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync('docs/js/tzatzul-registration.js', 'utf8'), sandbox);
  const registration = window.TzatzulRegistration;
  const identity = registration.identityFor('map_northern_cliffs', 3);

  await registration.createRig(identity);
  const plain = rigImages[0];
  assert.equal(plain.flying, sources[registration.SPRITES.flying], 'non-veteran flying art unchanged');
  assert.equal(plain.perched, sources[registration.SPRITES.perched], 'non-veteran perched art unchanged');
  assert.equal(plain.wings, sources[registration.SPRITES.wings], 'non-veteran wing art unchanged');

  const veteran = { rank: 2, seed: 7 };
  await registration.createRig({ ...identity, veteran });
  const scarred = rigImages[1];
  for (const slot of ['flying', 'perched', 'wings']) {
    assert.notEqual(scarred[slot], plain[slot], `veteran ${slot} art is a scarred composite`);
    assert.notDeepEqual([...scarred[slot].pixels], [...plain[slot].pixels], `veteran ${slot} art actually carries scar marks`);
  }
  assert.equal(scarred.eyes, plain.eyes, 'eyes stay authored');
  assert.equal(scarred.blink, plain.blink, 'blink stays authored');

  // Remount (streaming/corpse) reuses the cached scarred canvas: one
  // composite per veteran, no recompose, no raw flash.
  registration.createReadyRig({ ...identity, veteran });
  assert.equal(rigImages[2].flying, scarred.flying, 'remount reuses cached scarred flying canvas');
  assert.equal(rigImages[2].perched, scarred.perched, 'remount reuses cached scarred perched canvas');
}


// 7. Execute the real pounce frame lock (the original bug site): the leap
//    frame request must carry the scarred render genotype, not c.genotype.
function testPounceFrameLock() {
  const frameCalls = [];
  const window = {
    Combat: { deps: {
      TILE: 32,
      players: [{ health: 10, x: 64, y: 0, areaId: 'wild' }],
      companionObjects: [],
      hostileObjects: [],
      genotypeKindFor: () => 'nelk',
      renderGenotypeFor: c => c?._veteranRenderGenotype || c?.genotype || null,
      setCreatureFrame: (...args) => frameCalls.push(args),
    } },
    __farmLog() {},
  };
  const sandbox = vm.createContext({ window, console, Math, Map, Promise, performance: { now: () => 0 } });
  vm.runInContext(fs.readFileSync('docs/js/combat/combat-animal-attacks.js', 'utf8'), sandbox);
  const nelk = {
    id: 'vet-nelk', creatureKey: 'nelk', x: 0, y: 0, health: 80, areaId: 'wild', stamina: 100, maxStamina: 100,
    def: { attackRangePx: 64, attackHalfConeRad: 0.5, attackDamage: 5, sprites: { idle: 'idle.png', run: ['run1.png', 'run2.png'] } },
    genotype: plainGenes,
    _veteranRenderGenotype: scarredGenes,
    avatarRef: {},
  };
  const target = window.Combat.deps.players[0];
  assert.equal(window.Combat.animalAttacks.start(nelk, 'pounce', { target }), true, 'pounce starts');
  window.Combat.animalAttacks.update(nelk, 0.6); // windup -> uncrouch
  window.Combat.animalAttacks.update(nelk, 0.2); // uncrouch -> leap: frame lock fires
  assert.equal(frameCalls.length, 1, 'pounce locks one leap frame');
  assert.equal(frameCalls[0][3], 'run1');
  assert.equal(frameCalls[0][4], scarredGenes, 'pounce frame lock requests the scarred render genotype');
  window.Combat.animalAttacks.cancel(nelk);
}

// 8. Sleeping veterans keep scars: the sleep presenter composes its
//    closed-eye frame from the scarred render genotype.
async function testSleepingVeteranScars() {
  const composeCalls = [];
  class Vec3 { constructor(x=0,y=0,z=0){this.x=x;this.y=y;this.z=z;} set(x,y,z){this.x=x;this.y=y;this.z=z;return this;} copy(v){return this.set(v.x,v.y,v.z);} clone(){return new Vec3(this.x,this.y,this.z);} }
  class Box3 { constructor(){this.min={y:0};} setFromObject(g){this.min.y=Number(g.position?.y||0)-Number(g.scale?.y||1);return this;} }
  class CanvasTexture { constructor(canvas){this.canvas=canvas;this.repeat={set(){}};this.offset={set(){}};} dispose(){this.disposed=true;} }
  const front = { name: 'nelk_front_plane', material: { map: { id: 'awake' } } };
  const back = { name: 'nelk_back_plane', material: { map: { id: 'awake' } } };
  const group = {
    name: 'wild_nelk_1', userData: {}, visible: true,
    parent: { getWorldScale(t){ t.set(1,1,1); return t; } },
    scale: new Vec3(1,1,1), position: new Vec3(0,1,0), children: [front, back],
    traverse(fn){ fn(this); for (const c of this.children) fn(c); },
    updateMatrixWorld() {},
  };
  const window = {
    THREE: { Box3, Vector3: Vec3, CanvasTexture, RepeatWrapping: 1000, SRGBColorSpace: 'srgb' },
    VeteranWildlife: { renderGenotypeFor: c => c?._veteranRenderGenotype || c?.genotype || null },
    CreatureGeneticsRender: {
      SPECIES: { nelk: { base: { idle: 'idle.png', run2: 'run2.png' } } },
      genotypeSignature: (kind, g) => g?.veteranScars ? `base|scar:${g.veteranScars.rank}:${g.veteranScars.seed}` : 'base',
      composeFrame: async (kind, frame, genotype, eyesClosed) => { composeCalls.push([kind, frame, genotype, eyesClosed]); return { kind, frame }; },
    },
    RuntimeFrameScheduler: { register() {}, unregister() {} },
  };
  window.window = window;
  const sandbox = vm.createContext({ window, globalThis: window, console, Math, Number, Object, Array, Set, Map, WeakMap, WeakSet, String, Date, Promise, performance: { now: () => 1000 } });
  vm.runInContext(fs.readFileSync('docs/js/rig-transform-layers.js', 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync('docs/js/animal-sleep-presentation.js', 'utf8'), sandbox);
  const nelk = { id: 'vet-nelk', creatureKey: 'nelk', genotype: plainGenes, _veteranRenderGenotype: scarredGenes, avatarRef: { group } };
  window.AnimalSleepPresentation.registerExternalSleeper(nelk, {
    avatarRef: nelk.avatarRef, kind: 'nelk', genotype: plainGenes, sleeping: true,
  });
  window.AnimalSleepPresentation.beginExternalRenderScope('test');
  await new Promise(resolve => setImmediate(resolve));
  window.AnimalSleepPresentation.endExternalRenderScope();
  assert.equal(composeCalls.length, 1, 'sleep frame composed once');
  assert.equal(composeCalls[0][2], scarredGenes, 'sleeping veteran composes the scarred genotype, scars stay all night');
  assert.ok(window.AnimalSleepPresentation.getDebug().cachedSleepFrames <= 96, 'sleep frame cache is bounded');
}

// 9. Veteran chathead portrait carries scars like the body.
function testChatheadScars() {
  const shown = [];
  const window = {
    VeteranWildlife: { renderGenotypeFor: c => c?._veteranRenderGenotype || c?.genotype || null },
    AmbientDialogue: { show: (group, line, opts) => shown.push(opts) },
  };
  const sandbox = vm.createContext({ window, console, Math, Map, WeakMap, Set, Promise, Date, performance: { now: () => 0 } });
  vm.runInContext(fs.readFileSync('docs/js/animal-vocalizations.js', 'utf8'), sandbox);
  window.AnimalVocalizations.init({
    random: () => 0,
    hasVoice: () => true,
    renderUtterance: (c, opts) => { opts.onStarted(); return true; },
  });
  window.AnimalVocalizations.setAuthoredProfiles({ nelk: { growl: { textLines: ['Grr.'] } } });
  const nelk = { id: 'vet-nelk', creatureKey: 'nelk', health: 80, genotype: plainGenes, _veteranRenderGenotype: scarredGenes, avatarRef: { group: {} } };
  assert.equal(window.AnimalVocalizations.threatGrowl(nelk, 'test'), true);
  assert.equal(shown.length, 1, 'chathead shown');
  assert.equal(shown[0].profile.creatureGenotype, scarredGenes, 'chathead genotype is scarred like the body');
}

// 10. Tzatzul scar canvases: painted at the display bound and LRU-capped per
//     source, so daily wandering veterans cannot accumulate native-size art.
function testScarCanvasBound() {
  class FakeCanvas {
    constructor(){ this.width = 0; this.height = 0; }
    getContext(){ const canvas = this; return {
      drawImage(){}, beginPath(){}, moveTo(){}, lineTo(){}, stroke(){},
      getImageData: () => { const data = new Uint8ClampedArray(canvas.width * canvas.height * 4);
        for (let i = 0; i < data.length; i += 4) { data[i] = 200; data[i+1] = 190; data[i+2] = 180; data[i+3] = 255; }
        return { data }; },
      putImageData(){},
    }; }
  }
  const window = { TownMine: { getTownValue: () => 5 }, CreatureGenetics: { creatureSizeClass: () => 'large' }, CreatureGeneticsRender: { SPECIES: {} } };
  const sandbox = vm.createContext({ window, console, Math, Map, WeakMap, document: { createElement: () => new FakeCanvas() }, performance: { now: () => 0 } });
  vm.runInContext(fs.readFileSync('docs/js/veteran-wildlife.js', 'utf8'), sandbox);
  const source = { width: 1617, height: 1000, naturalWidth: 1617, naturalHeight: 1000 };
  const first = window.VeteranWildlife.scarredCanvas(source, { rank: 2, seed: 1 }, 'body');
  assert.ok(first.width <= 1024 && first.height <= 1024, 'scar canvas painted at display bound, not native 1617x1000');
  assert.equal(window.VeteranWildlife.scarredCanvas(source, { rank: 2, seed: 1 }, 'body'), first, 'remount reuses cached canvas');
  window.VeteranWildlife.scarredCanvas(source, { rank: 2, seed: 2 }, 'body');
  window.VeteranWildlife.scarredCanvas(source, { rank: 2, seed: 3 }, 'body');
  const paintedBefore = window.VeteranWildlife.debugSnapshot().painted;
  window.VeteranWildlife.scarredCanvas(source, { rank: 2, seed: 1 }, 'body');
  assert.equal(window.VeteranWildlife.debugSnapshot().painted, paintedBefore + 1,
    'oldest scar canvas evicted beyond the per-source LRU cap');
}

testPounceFrameLock();
testChatheadScars();
testScarCanvasBound();
Promise.all([testVoorgKick(), testTzatzulScars(), testSleepingVeteranScars()]).then(() => {
  console.log('Veteran nelk sprite frame: scarred requests, anti-flash guard, fallback retry, voorg kick, tzatzul scars, pounce lock, sleep/chathead scars passed');
}).catch(error => { console.error(error); process.exit(1); });
