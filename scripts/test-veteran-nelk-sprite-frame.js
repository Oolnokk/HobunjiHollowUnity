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

console.log('Veteran nelk sprite frame: scarred requests, anti-flash guard and fallback retry passed');
