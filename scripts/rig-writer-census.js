#!/usr/bin/env node
'use strict';

// Report-only triage census of direct Object3D transform writes in the runtime (docs/game.js, docs/js/**).
// It is NOT a test (not named test-*.js, always exits 0) and NOT an AST analysis: it is a line-based regex scan
// that over-counts on purpose (VFX particles, construction-time binds, ruin/dev tooling all match). Its job is to
// point an audit at the two shapes the ActorRigCompositor exists to prevent:
//
//   cumulative   `node.rotation.y += ...`, `quaternion.multiply(...)`, `scale *= ...`: the write assumes some other
//                owner resets the node before the next frame.
//   snapshot     `const saved = node.rotation.clone()` ... later `node.rotation.copy(saved)`: a teardown that restores
//                a historical value over whatever newer owner now holds the node.
//
// A file that mentions ActorRigCompositor / RigTransformLayers is "aware" (it routes at least some writes through
// the shared ledger); aware files can still contain hazard signatures. Usage:
//   node scripts/rig-writer-census.js                 summary + hazard-signature files (actor-facing modules)
//   node scripts/rig-writer-census.js --all           include every module, not just actor-facing ones
//   node scripts/rig-writer-census.js --show <frag>   print the matching lines of files whose path contains <frag>
//   node scripts/rig-writer-census.js --json          machine-readable rows
// Classification of what it found lives in docs/architecture/rig-transform-ownership-audit.md.
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const flag = name => args.includes(name);
const showFragment = flag('--show') ? args[args.indexOf('--show') + 1] : null;

const ACTOR_FACING = /combat\/|creature|animal|avatar|npc-|family-|honeyfuzzle|swarm|tzatzul|skeeri|pingdort|mount|character-|bandit|barbarian|lich|ghoul|grehlr|omgurku|puktuk|root-snare|burrow|den-|livestock|hand-|leg-|pose|dance|kiss|bed-|sleep|gaze|head|neck|spine|shoulder|pet|held-|weapon-tool|player-|game\.js/i;
const NOT_RIG = /dev-|editor|tools\/|preview/;
const CUMULATIVE = [
  /\b[\w.?[\]]+\.rotation\.(?:x|y|z)\s*(?:\+|-|\*)=/,
  /\b[\w.?[\]]+\.position\.(?:x|y|z)\s*(?:\+|-|\*)=/,
  /\b[\w.?[\]]+\.quaternion\.(?:multiply|premultiply)\(/,
  /\b[\w.?[\]]+\.scale\.(?:x|y|z)\s*\*=/,
  /\b[\w.?[\]]+\.scale\.multiply(?:Scalar)?\(/,
];
const SNAPSHOT = /(?:const|let|var)\s+(\w+)\s*=\s*[\w.?[\]]+\.(?:rotation|quaternion|position|scale)\.clone\(\)/g;
const AWARE = /ActorRigCompositor|RigTransformLayers/;

function listFiles() {
  const files = [path.join(root, 'docs/game.js')];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) files.push(full);
    }
  })(path.join(root, 'docs/js'));
  return files;
}

const rows = [];
for (const file of listFiles()) {
  const rel = path.relative(root, file);
  if (!flag('--all') && (!ACTOR_FACING.test(rel) || NOT_RIG.test(rel))) continue;
  const source = fs.readFileSync(file, 'utf8');
  const lines = source.split('\n');
  const hits = [];
  lines.forEach((line, index) => {
    if (/^\s*(\/\/|\*)/.test(line)) return;
    if (CUMULATIVE.some(re => re.test(line))) hits.push(`${index + 1}: ${line.trim().slice(0, 120)}`);
  });
  let snapshots = 0;
  for (const match of source.matchAll(SNAPSHOT)) {
    const name = match[1];
    if (new RegExp(`\\.(?:copy|set)\\(\\s*${name}\\b`).test(source) || new RegExp(`=\\s*${name}\\.[xyzw]\\b`).test(source)) snapshots++;
  }
  if (hits.length || snapshots) rows.push({ file: rel, aware: AWARE.test(source), cumulative: hits.length, snapshotRestores: snapshots, lines: hits });
}
rows.sort((a, b) => (b.cumulative + 2 * b.snapshotRestores) - (a.cumulative + 2 * a.snapshotRestores));

if (flag('--json')) { console.log(JSON.stringify(rows, null, 2)); process.exit(0); }
if (showFragment) {
  for (const row of rows.filter(r => r.file.includes(showFragment))) {
    console.log(`${row.file}  (${row.aware ? 'aware' : 'unaware'}, ${row.cumulative} cumulative, ${row.snapshotRestores} snapshot-restore)`);
    row.lines.forEach(line => console.log('   ' + line));
  }
  process.exit(0);
}
const unaware = rows.filter(r => !r.aware), aware = rows.filter(r => r.aware);
console.log(`hazard-signature files: ${rows.length} (unaware ${unaware.length}, aware ${aware.length})${flag('--all') ? '' : '  [actor-facing modules only; --all for everything]'}`);
const print = list => list.forEach(r => console.log(`${String(r.cumulative).padStart(4)} cumulative ${String(r.snapshotRestores).padStart(2)} snapshot-restore  ${r.file}`));
console.log('\nNot yet routed through the compositor:'); print(unaware);
console.log('\nCompositor-aware but still carrying hazard signatures:'); print(aware);
