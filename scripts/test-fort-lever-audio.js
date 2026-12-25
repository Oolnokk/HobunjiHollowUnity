// A fort lever clacks at the lever and its bar slides from the captain's door.
const assert = require('assert');
const played = [];
globalThis.AudioSystem = {
  objectSfxSourceAt: (x, z, areaId, worldY) => ({ x, y: z, areaId, worldY }),
  playObjectSfxKeyIndependentPitch: (key, pitch, volume, source) => { played.push({ key, pitch, source }); return true; },
};
globalThis.GridTileAccessors = { getCurrentArea: () => 'fort' };
const audio = require('../docs/js/ruin-interaction-audio.js');
audio.leverPull({ position: { x: 1, y: 0, z: 2 } }, { area: 'fort', x: 9.5, y: 0.6, z: 9.5 });
const [clack, slide] = played;
assert.equal(clack.key, 'beastTrapMechanism');
assert(clack.pitch < 0.6, 'crossbow load, far below its pitch');
assert.deepStrictEqual([clack.source.x, clack.source.y], [1, 2], 'clack at the lever');
assert.equal(slide.key, 'stoneMechanism');
assert(slide.pitch > 1.6, 'slide pitched up');
assert.deepStrictEqual([slide.source.x, slide.source.y], [9.5, 9.5], 'slide at the door');
assert(slide.source.earshotTiles > 12, 'still audible across the fort');
console.log('fort lever audio OK');
