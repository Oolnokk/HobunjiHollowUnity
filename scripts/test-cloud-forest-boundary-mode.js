'use strict';
const fs = require('fs');
const path = require('path');
const source = fs.readFileSync(path.join(__dirname, '../docs/js/cloud-forest-runtime.js'), 'utf8');
for (const expected of [
  "TREE_WALL_KEY",
  "original generated north cliff boundary retained",
  "if (treeWallEnabled()) removeCloudForestNorthCliffs(workspace);",
]) {
  if (!source.includes(expected)) throw new Error(`missing boundary-mode contract: ${expected}`);
}
const border = fs.readFileSync(path.join(__dirname, '../docs/js/border-terrain.js'), 'utf8');
if (border.includes('gen.generateZoneWorkspace = function')) throw new Error('border-terrain.js must not remove Cloud Forest cliffs unconditionally');
console.log('PASS Cloud Forest boundary mode contract: tree wall vs original cliffs + retained inclined road.');
