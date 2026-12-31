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
  assert.doesNotMatch(source, /setCreatureFrame\?\.\([^)]*,\s*(?:c|creature|companion)\.genotype\s*[,)]/,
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
        return { width: 128, height: 75 };
      },
    },
    __farmLog() {},
  };
  const ctx2d = { save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, clip() {}, drawImage() {}, rotate() {}, translate() {}, clearRect() {} };
  const sandbox = vm.createContext({
    window, console, Math, Map, Promise,
    document: { createElement: () => ({ getContext: () => ctx2d, toDataURL: () => 'data:image/png;base64,KICK' }) },
    performance: { now: () => 1000 },
    Image: class {},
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

Promise.all([testVoorgKick(), testTzatzulScars()]).then(() => {
  console.log('Veteran nelk sprite frame: scarred requests, anti-flash guard, fallback retry, voorg kick and tzatzul scars passed');
}).catch(error => { console.error(error); process.exit(1); });
