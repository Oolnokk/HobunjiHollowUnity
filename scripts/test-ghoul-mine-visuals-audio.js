#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ghoul = JSON.parse(fs.readFileSync('docs/config/species/ghoul.json', 'utf8'));
const mine = fs.readFileSync('docs/js/town-mine.js', 'utf8');
const music = fs.readFileSync('docs/js/music-system.js', 'utf8');
const game = fs.readFileSync('docs/game.js', 'utf8');
const npcPreview = fs.readFileSync('docs/js/npc-avatar-preview-utils.js', 'utf8');
const bandit = fs.readFileSync('docs/js/combat/combat-bandit.js', 'utf8');

assert.match(mine, /GHOUL_BGM_TRACK = \{[^}]*volumeMultiplier: 2/, 'Ghoul BGM requests 2x base volume');
assert.match(mine, /GHOUL_BGM_TRACK = \{[^}]*exclusiveSoundtrack: true/, 'Just Beyond the Torchlight reuses the existing exclusive soundtrack ownership during combat');
assert.match(music, /exclusiveSoundtrack === true/, 'music scheduler honors the existing exclusive soundtrack metadata generically');
assert.match(music, /baseVol \* trackVolMul/, 'music player consumes per-track volumeMultiplier');

for (const gender of ['male', 'female']) {
  const choices = ghoul[gender].bodyColorRanges.A.choices;
  assert.equal(choices.length, 4, `${gender} keeps four authored skin-tone families`);
  for (const choice of choices) {
    for (const stop of choice.range.stops) {
      assert.ok(stop.sMin > 0, `${gender} Ghoul skin no longer desaturates toward paper white`);
      assert.ok(stop.sMax >= 0.5, `${gender} Ghoul skin retains visible pink saturation`);
      assert.ok(stop.vMax <= 0, `${gender} Ghoul skin no longer receives a brightness boost toward white`);
    }
  }
}

assert.match(fs.readFileSync('docs/js/mine-floor-encounters.js', 'utf8'), /randomSeed: `mine-ghoul:\$\{mapData\.mineFloor\}:\$\{spawn\.col\}:\$\{spawn\.row\}`/, 'mine Ghoul spawns use deterministic palette variation');
assert.doesNotMatch(game, /speciesId: 'ghoul'[^\n]*s: -0\.82/, 'old paper-white body-color override is gone');
assert.match(npcPreview, /appearance\.randomSeed \|\| `npc-json:/, 'NPC portrait builder accepts non-visible deterministic appearance seeds');
assert.doesNotMatch(bandit, /makeGhoulAvatarMineLit|hobunjiMineLitGhoul|mineLitGhoul/, 'Ghouls retain canonical avatar materials rather than receiving real-light Lambert conversion');
assert.doesNotMatch(bandit, /hobunjiPantsLitNormals\s*=\s*true/, 'Ghouls no longer request unnecessary animated garment normals');
const pngAvatar = fs.readFileSync('docs/js/png-plane-avatar.js', 'utf8'); // Canonical portrait material owner.
const pantsRenderer = fs.readFileSync('docs/js/pants-garment-renderer.js', 'utf8'); // Canonical garment material owner.
assert.match(bandit, /window\.PNGPlaneAvatar\.buildSinglePlaneAvatarModel\(/, 'Ghoul spawn uses the same PNG avatar builder as other humanoids');
assert.match(bandit, /window\.PantsGarmentRenderer\.attachToLegs\(/, 'Ghoul garments use the shared deformable renderer');
assert.match(pngAvatar, /spritePngSurface\.makeMaterial\(THREE, texture, debugName\)/, 'Portrait uses the canonical sprite surface');
assert.match(pngAvatar, /new THREE\.MeshBasicMaterial\(/, 'Portrait fallback is also unlit');
assert.match(pantsRenderer, /new THREE\.MeshBasicMaterial\(/, 'Pants fallback is unlit as well');

console.log('Ghoul mine visual/audio tests passed');
