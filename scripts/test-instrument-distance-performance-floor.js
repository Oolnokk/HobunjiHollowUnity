const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = p => fs.readFileSync(p,'utf8');
const window = {};
vm.runInNewContext(read('docs/js/furniture-table-system.js'),{window});
const furniture = window.FurnitureTableSystem;
const part = (walkable, x=0, z=0, footstepSurface) => ({
  userData:{authoredPart:{walkableElevation:walkable,footstepSurface}},
  geometry:{boundingBox:{min:{x:-2,y:0,z:-1},max:{x:2,y:.1,z:1}}},
  matrixWorld:{elements:[0,0,-2,0, 0,1,0,0, 1,0,0,0, x,0,z,1]},
});
const root = {parent:{},userData:{meshById:new Map([['dance-surface',part(true,10,10,'gravel')]])}};
furniture.registerPlacement('town',{id:'dance',key:'festivalDanceFloor'},root);
assert.equal(furniture.footstepSurfaceAt('town',10.5,13),'gravel','rotated and scaled dance deck');
assert.equal(furniture.footstepSurfaceAt('town',11.5,10),null,'adjacent ground');
assert.equal(furniture.footstepSurfaceAt('farm',10.5,13),null,'isolated map');
furniture.unregisterPlacement('town','dance');
assert.equal(furniture.footstepSurfaceAt('town',10.5,13),null,'removed floor');
const stage = {parent:{},userData:{meshById:new Map([['deck',part(true,4,4)],['rail',part(false,12,12)]])}};
furniture.registerPlacement('town',{id:'stage',key:'festivalStage'},stage);
assert.equal(furniture.footstepSurfaceAt('town',4,4),'hard','stage deck');
assert.equal(furniture.footstepSurfaceAt('town',4,4,-1),null,'a deck overhead is not the actor contact');
assert.equal(furniture.footstepSurfaceAt('town',4,4,2),null,'a deck below another level is not the actor contact');
assert.equal(furniture.footstepSurfaceAt('town',4,4,.1),'hard','feet touching deck');
const upper=part(true,4,4,'snow');upper.matrixWorld.elements[13]=2;
stage.userData.meshById.set('upper',upper);
assert.equal(furniture.footstepSurfaceAt('town',4,4,.1),'hard','overlapping upper deck must not override lower deck');
assert.equal(furniture.footstepSurfaceAt('town',4,4,2.1),'snow','upper deck has its own sound');
assert.equal(furniture.footstepSurfaceAt('town',12,12),null,'decorative rail is not a walking surface');
const custom = {parent:{},userData:{meshById:new Map([['deck',part(true,20,20,'snow')],['invalid',part(true,30,30,'unknown')]])}};
furniture.registerPlacement('town',{id:'custom',key:'anyFurniture'},custom);
assert.equal(furniture.footstepSurfaceAt('town',20,20),'snow','any authored furniture can select a different sound');
assert.equal(furniture.footstepSurfaceAt('town',30,30),'hard','invalid or missing values use hardstep');
furniture.clearArea('town');
assert.equal(furniture.footstepSurfaceAt('town',4,4),null,'layout teardown');
const audio = read('docs/js/audio-system.js');
const engine = read('docs/assets/minigames/lyre-performance.html');
const host = read('docs/js/music-minigame.js');
for (const source of [audio,host,read('docs/js/furniture-table-system.js')]) new Function(source);
assert.match(audio,/footstepSurfaceKey\(area, tile\?\.type \?\? null, tile\)/);
assert.match(engine,/state\.masterVolume \* state\.ambientGain/);
assert.match(host,/bridge\.setAmbientGain\(gain\)/);
console.log('Performance floor geometry and instrument gain wiring passed.');
