#!/usr/bin/env node
// Bakes a reshaped parrot hand GLB with the same core the Parrot Wing Shaper tool uses (docs/js/parrot-wing-shaper-core.js).
//   node scripts/bake-parrot-wing.js --out docs/assets/models/hands/hand_parrot_shaped.glb [--in <glb>] [--settings settings.json]
//        [--axis x|z] [--zscale 2.8] [--G 1.5] [--ramp0 .8] [--ramp1 2.4] [--flat0 2] [--flat1 2.8] [--eps .06] [--D .8] [--R 1.8]
// "Copy settings" in the tool produces the settings JSON; "Copy bake command" produces a full command line.
// The GLB carries the scaled cap landmark and the original fit height in its scene extras (see the core header).
'use strict';
const fs = require('fs');
const path = require('path');
const Wing = require('../docs/js/parrot-wing-shaper-core.js');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error('Unexpected argument ' + a);
    const key = a.slice(2), value = argv[++i];
    if (value === undefined) throw new Error('Missing value for ' + a);
    args[key] = value;
  }
  return args;
}

function main(argv) {
  const args = parseArgs(argv);
  const input = args.in || path.join(__dirname, '..', 'docs/assets/models/hands/hand_parrot.glb');
  if (!args.out) throw new Error('--out <file.glb> is required');
  const settings = args.settings ? JSON.parse(fs.readFileSync(args.settings, 'utf8')) : {};
  for (const [key] of Wing.SPEC) if (args[key] !== undefined) settings[key] = Number(args[key]);
  if (args.axis) settings.axis = args.axis;
  const { glb, result } = Wing.shapeGlb(fs.readFileSync(input), settings);
  fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
  fs.writeFileSync(args.out, glb);
  console.log(`Wrote ${args.out} (${glb.length} bytes); cap landmark ${JSON.stringify(result.capLandmark)}; fit height ${result.fitHeight.toFixed(4)}`);
}

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exit(1); }
}
module.exports = { main };
