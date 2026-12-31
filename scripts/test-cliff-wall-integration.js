#!/usr/bin/env node
'use strict';
// Integration wiring: creature/mount/wagon owners consume CliffWallTravel
// sessions (route-authoritative AI, entry probes, flush pitch, gates).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const read = f => fs.readFileSync(__dirname + '/../' + f, 'utf8');
const Travel = require('../docs/js/cliff-wall-travel.js');

// Route-shaped session: budget resets at handholds, slide catches downward.
{
  const route = { id: 7, normal: { x: -1, z: 0 }, tangent: { x: 0, z: 1 }, upperNode: 4,
    nodes: [0, 0.48, 0.96, 1.44, 1.92].map((y, id) => ({ id, x: 4, y, z: 4.5, links: [] })) };
  const s = Travel.createSession(route, { budget: 1.1, lateralPad: 0.6 });
  assert(s, 'route session');
  for (let i = 0; i < 40 && s.phase !== 'exitTop'; i++) Travel.step(s, { forward: 1 }, 0.1);
  assert.equal(s.phase, 'exitTop', 'handhold resets carry climber to top');
  assert(s.anchorY >= 1.44, 'anchor advanced by nodes, not creep');
}
const creature = read('docs/js/creature-cliff-climb.js');
assert(creature.includes('beginWallTravel') && creature.includes('WALL_MAX_ATTEMPTS'), 'creature anti-loop');
assert(creature.includes('feasibleForBudget'), 'creature route feasibility');
const mount = read('docs/js/mount-system.js');
assert(mount.includes('mountWallStep') && mount.includes('_cliffWallSurfaceY'), 'mount wall step');
assert(mount.includes('pitchBlend * 1.35'), 'mount flush pitch');
const wagon = read('docs/js/vehicles/wagon-prototype.js');
assert(wagon.includes('wagonWallStep') && wagon.includes('wallTravel'), 'wagon wall step');
assert(wagon.includes('!wallTravel && Math.abs(rig.sim.speed)'), 'settled excludes wall');
assert(wagon.includes('matrixWorld.elements'), 'seat world from matrix on wall');
console.log('cliff wall integration ok');
