'use strict';
// Runs the real placement-turn functions and the real farmhouse button branch from game.js.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('docs/game.js', 'utf8');
const between = (start, end) => {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `game.js still contains ${start}`);
  return source.slice(from, to);
};

const context = {
  window: {}, currentArea: 'farm', armed: true,
  furnitureMoveArmedId: null, furniturePlacementArmedKey: 'table', furniturePlacementTurnDeg: 0,
  interiorFurnitureObjects: [{ id: 'd1', key: 'chair', area: 'farm', rotYDeg: 315 }],
  processingFurnitureById: () => null,
  getDecorativeFurnitureKeyByItemKey: key => (key === 'mill' ? null : key),
  getFurnitureKeyByItemKey: key => key,
  furniturePlacementModeArmed: () => context.armed,
  getReticleTile: () => ({ col: 1, row: 1 }),
  showFurniturePlacementGhost() {}, refreshActionBar() {},
};
vm.createContext(context);
vm.runInContext(between('function furniturePlacementSpec()', 'function rugRectangleAt('), context);
const facing = () => context.furniturePlacementSpec().rotYDeg;

assert.equal(facing(), 0);
assert.equal(context.turnArmedFurniture(), true);
assert.equal(facing(), 45, 'new furniture turns before it is placed');
context.furniturePlacementArmedKey = 'mill';
assert.equal(facing(), 45, 'processing furniture turns too');
context.furniturePlacementTurnDeg = 0;
context.furnitureMoveArmedId = 'd1';
assert.equal(facing(), 315, 'a moved piece keeps its own facing');
context.turnArmedFurniture(); context.turnArmedFurniture();
assert.equal(facing(), 45, 'and turns on from it, wrapping at 360');
assert.equal(context.interiorFurnitureObjects[0].rotYDeg, 315, 'the placed piece is untouched until commit');
context.furnitureMoveArmedId = null;
context.furniturePlacementArmedKey = 'rug';
assert.equal(context.turnArmedFurniture(), false, 'rugs are shaped by their two corners');
context.furniturePlacementArmedKey = 'table'; context.armed = false;
assert.equal(context.turnArmedFurniture(), false);

// The farmhouse must offer every button of an aimed object, or the meal pot on a hearth is unreachable.
const branch = between("if (iObj) btns.push(", '\n');
const btns = [];
vm.runInNewContext(branch, {
  btns, reticle: {}, context: null,
  iObj: { getButtons: () => [{ action: 'obj_cook' }, { action: 'obj_meal' }, { action: 'obj_door_toggle' }] },
  buttonsForWorldObject: object => object.getButtons(),
  isAreaNavigationAction: action => action === 'obj_door_toggle',
});
assert.equal(btns.map(button => button.action).join(), 'obj_cook,obj_meal');
console.log('furniture placement rotate: ok');
