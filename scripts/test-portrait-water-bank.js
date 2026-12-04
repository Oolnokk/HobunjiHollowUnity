'use strict';
// Standing-tile mode remains a diagnostic override; bounds mode uses physical overlap.
// Execute both the live source selector and the production tint candidate filter.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const source = fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', 'held-object-render-order.js'), 'utf8');
const start = source.indexOf('function actorStandsInWater(');
assert.ok(start > 0, 'actorStandsInWater exists');
const end = source.indexOf('\n  }\n', start) + 4;
const footprintStart = source.indexOf('  function waterCoverFootprint(');
const footprintEnd = source.indexOf('  function tintCoverNearActor(', footprintStart);
const actorStandsInWater = new Function(source.slice(footprintStart, footprintEnd) + source.slice(start, end) + '\nreturn actorStandsInWater;')();

const pond = { userData: { hobunjiWaterTileFootprint: { bounds: [4, 3, 14, 6], tiles: new Set(['9,5', '9,4', '10,5']) } } };
assert.strictEqual(actorStandsInWater(pond, { col: 9, row: 6 }), false, 'on the bank just south of the pond: dry');
assert.strictEqual(actorStandsInWater(pond, { col: 8, row: 5 }), false, 'inside bounds but on a dry tile: dry');
assert.strictEqual(actorStandsInWater(pond, { col: 9, row: 5 }), true, 'on a wet tile: submerged');
const flood = { userData: { hobunjiWaterTileFootprint: { bounds: [0, 0, 10, 10] } } };
assert.strictEqual(actorStandsInWater(flood, { col: 3, row: 3 }), true, 'map-wide flood rectangle covers every tile');
assert.strictEqual(actorStandsInWater(flood, { col: 12, row: 3 }), false, 'outside the flood rectangle');
assert.strictEqual(actorStandsInWater({ userData: {} }, { col: 1, row: 1 }), true, 'footprint-less scenery water keeps the bounds test only');

const slush = { matrixWorld: { elements: [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1] },
  userData: { hobunjiWaterTileFootprint: { bounds: [-2,0,1,1], staticSlush: true,
    slushTileHeights: new Float32Array([.073,NaN,.5]) } } };
assert.strictEqual(actorStandsInWater(slush,{col:-2,row:0}),true);
assert.strictEqual(actorStandsInWater(slush,{col:-1,row:0}),false);
assert.strictEqual(actorStandsInWater(slush,{col:1,row:0}),false);
const submergedStart = source.indexOf('  function waterPortraitSources(');
const submergedEnd = source.indexOf('  function splitXrayGroupsForTint(', submergedStart);
assert.ok(submergedStart >= 0 && submergedEnd > submergedStart);
let rule = 'wet-tile'; // Exercise the legacy override and new default.
let pair = []; // Live paired cards supplied by the same bounded enumeration as the production mist helper.
const submergedPortraits = new Function('xrayRule', 'createLocalReplayFilter', 'filterOffscreenReplayMeshes',
  'tintCoverNearActor', 'actorStandsInWater', 'meshOverlapsWaterVolume', 'pairedShoulderDepthSources', 'getPresentedPet',
  'const previouslyPresentedPet = getPresentedPet();\n' + source.slice(submergedStart, submergedEnd) + '\nreturn submergedPortraits;')(
  () => rule, scene => portrait => scene.local.has(portrait), (_camera, meshes) => meshes,
  cover => cover.near !== false, actorStandsInWater, mesh => mesh.overlaps !== false, () => pair, () => ({ avatarRef: {} }));
const portraitAt = (x,z) => ({matrixWorld:{elements:[1,0,0,0,0,1,0,0,0,0,1,0,x,0,z,1]}});
const bank = portraitAt(9.5,6.5), wet = portraitAt(9.5,5.5), distantWet = portraitAt(10.5,5.5);
const scene = {local:new Set([bank,wet])};
assert.deepStrictEqual(submergedPortraits({},[pond],[bank,wet,distantWet],scene).portraits,[wet],
  'dry bank and distant wet portrait both stay out of special tint replay');
assert.deepStrictEqual(submergedPortraits({},[pond],[bank,wet,distantWet]).portraits,[wet,distantWet],
  'legacy no-scene path retains all wet portraits');
rule = 'bounds';
assert.deepStrictEqual(submergedPortraits({},[pond],[bank,wet,distantWet],scene).portraits,[bank,wet],
  'default accepts overlapping bank art, but not distant humanoids');
const roamingFront=portraitAt(10.5,5.5), roamingBack=portraitAt(10.5,5.5); // Outside the one-tile player ring.
roamingFront.userData={hobunjiPlaneFace:'front'};roamingBack.userData={hobunjiPlaneFace:'back'};
assert.deepStrictEqual(submergedPortraits({},[pond],[roamingFront,roamingBack],scene).portraits,[roamingFront,roamingBack],
  'both ordinary animal faces retain physical water tint outside the player gear ring');
roamingBack.overlaps=false;
assert.deepStrictEqual(submergedPortraits({},[pond],[roamingFront,roamingBack],scene).portraits,[roamingFront],
  'a rigid dry animal face stays clear even outside the ring');
bank.overlaps = false;
assert.deepStrictEqual(submergedPortraits({},[pond],[bank,wet],scene).portraits,[wet],
  'rigid dry art does not enter the stamp');
bank.isSkinnedMesh = true;
assert.deepStrictEqual(submergedPortraits({},[pond],[bank,wet],scene).portraits,[bank,wet],
  'rest-pose bounds must not reject animated art');
bank.isSkinnedMesh = false;
const split = portraitAt(9.5,5.5), dryPet = portraitAt(9.5,6.5);
dryPet.overlaps = false;
pair = [split,dryPet];
assert.deepStrictEqual(submergedPortraits({},[pond],[bank],scene).portraits,[split,dryPet],
  'attached split participates outside the local ring; its dry paired card protects depth');
split.overlaps = false;
assert.deepStrictEqual(submergedPortraits({},[pond],[bank],scene).portraits,[],
  'an entirely dry pair does not trigger a water pass');
rule = 'off';
assert.deepStrictEqual(submergedPortraits({},[pond],[wet],scene).portraits,[]);
console.log('portrait water bank: ok');
