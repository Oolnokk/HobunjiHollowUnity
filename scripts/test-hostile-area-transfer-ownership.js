#!/usr/bin/env node
'use strict';
// Runtime source-policy guard. Not a general JS alias/dataflow analysis.
// New literal area writes must use the owner or have a narrowly reviewed
// non-hostile exception; construction-time object fields are not mutations.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Each exact fragment is removed at most once, so an additional mutation in
// the same file is not silently excused. Players and proxy objects are not
// enrolled in the hostile roster and keep their own existing lifecycle.
const EXCEPTIONS = {
  'docs/js/actor-registry.js': [['actor.areaId = areaId;', 'the transfer authority itself']],
  'docs/js/shared-cutscene.js': [
    ['player.areaId = area || session.area;', 'registered player crowd placement'],
    ['player.areaId = prior.areaId;', 'registered player crowd restoration'],
  ],
  'docs/js/remote-player-state.js': [['player.areaId = spot.areaId;', 'remote player revival']],
  'docs/js/dev-dummy-player.js': [['dummy.areaId = areaId;', 'registered developer dummy player']],
  'docs/js/farm-animals.js': [['actor.areaId = deps.getCurrentArea?.() || window.GridTileAccessors?.getCurrentArea?.() || null;', 'livestock voice proxy, not a hostile']],
  'docs/js/jubmir-dabinggi-hounds.js': [['master.areaId = walker.area || null;', 'walker master proxy']],
  'docs/js/nohuknuk-wilderness.js': [['proxy.areaId = walker.area;', 'NPC target proxy']],
  'docs/js/boney-shinjimi-wilderness.js': [['proxy.areaId=w.area||state.zone;', 'NPC target proxy']],
  'docs/js/ruin-encounters.js': [['enc.proxy.areaId = enc.mapId;', 'encounter proxy']],
};

// Existing standalone modules can be used by isolated tests/editors without
// the registry. Both branches must use the exact same actor and destination;
// only the registry-absent branch may perform the ordinary assignment.
const FALLBACK = /\b(window|root)\.ActorRegistry\?\.setActorArea\s*\?\s*\1\.ActorRegistry\.setActorArea\(\s*([\w$.]+)\s*,\s*([^\n]+?)\)\s*:\s*\(\s*\2\.areaId\s*=\s*\3\s*\)/g;
const WRITES = /(?:\.\s*areaId\b|\[\s*['"]areaId['"]\s*\])\s*(?:\+\+|--|(?:\?\?|\|\||&&|>>>|>>|<<|\*\*|[+\-*/%&|^])?=(?!=|>))|(?:\bdelete\s+|\+\+\s*|--\s*)[\w$.]+(?:\.areaId\b|\[\s*['"]areaId['"]\s*\])|(?:Object\.defineProperty|Reflect\.(?:set|defineProperty|deleteProperty))\s*\([^,]+,\s*['"]areaId['"]|Object\.(?:assign|defineProperties)\s*\(\s*[\w$.]+\s*,\s*\{[^}]{0,2500}?(?:\bareaId|['"]areaId['"])\s*:|Set\.prototype\.(?:add|delete|clear)\.(?:call|apply)\s*\(\s*[\w$.]*hostileObjects\b/g;
const GRANT = /\b(?:areaIndexOwned|markHostileAreaIndexable)\b/g;
const GRANT_FILES = new Set(['docs/game.js','docs/js/actor-registry.js','docs/js/wildlife-spawn.js']);

const mask = s => s.replace(/[^\n]/g, ' '); // Keep useful source line locations.
function stripComments(source) {
  // Match the existing runtime-frame ownership guard's convention. The
  // literal-key source policy does not pretend to parse arbitrary JS.
  return source.split('\n').map(line => line.replace(/(?<!:)\/\/.*$/, mask))
    .join('\n').replace(/\/\*[\s\S]*?\*\//g, mask);
}
function scan(file, source) {
  let code = stripComments(source).replace(FALLBACK, mask);
  const findings = [];
  for (const [fragment, reason] of EXCEPTIONS[file] || []) {
    const pos = code.indexOf(fragment);
    if (pos < 0) findings.push({file, line: 0, reason: 'stale exception: ' + reason + ': ' + fragment});
    else code = code.slice(0, pos) + mask(fragment) + code.slice(pos + fragment.length);
  }
  function report(pattern, reason) {
    for (const match of code.matchAll(pattern)) {
      const line = code.slice(0, match.index).split('\n').length;
      findings.push({file, line, reason: reason + ': ' + match[0].slice(0, 160)});
    }
  }
  report(WRITES, 'use ActorRegistry.setActorArea / native roster owner');
  if (!GRANT_FILES.has(file)) report(GRANT, 'new index provenance needs an audited producer');
  return findings;
}
function listJs(dir) {
  const result = [];
  for (const entry of fs.readdirSync(dir, {withFileTypes:true})) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...listJs(file));
    else if (entry.name.endsWith('.js')) result.push(file.split(path.sep).join('/'));
  }
  return result;
}

// Verify that the guard rejects common bypasses and doesn't confuse equality,
// initialization or the sanctioned standalone transfer fallback with a write.
for (const source of [
  'c.areaId = next;', 'c.areaId ??= next;', "c['areaId'] = next;", 'delete c.areaId;',
  '++c.areaId;', 'c.areaId++;', 'Object.assign(c, { x: 1, areaId: next });',
  "Object.defineProperty(c, 'areaId', {value: next});", "Reflect.set(c, 'areaId', next);",
  'Set.prototype.add.call(deps.hostileObjects,c);', 'const opts={areaIndexOwned:true};',
  '(window.ActorRegistry?.setActorArea ? window.ActorRegistry.setActorArea(c, next) : (c.areaId = other));',
]) assert(scan('docs/js/new-producer.js',source).length > 0, 'missed forbidden write: '+source);
for (const source of [
  'const c = {areaId: next}; if(c.areaId === next) move(c);',
  'window.ActorRegistry.setActorArea(c,next);',
  '(window.ActorRegistry?.setActorArea ? window.ActorRegistry.setActorArea(c, next) : (c.areaId = next));',
  '// c.areaId = next;\n/* c.areaId = next; */',
]) assert.deepEqual(scan('docs/js/new-producer.js',source), [], 'false positive: '+source);

if (require.main === module) {
  const root = path.resolve(__dirname, '..');
  process.chdir(root);
  const runtime = ['docs/game.js', ...listJs('docs/js')];
  assert(runtime.length > 500, 'runtime census must not silently miss the shipped source tree');
  const failures = runtime.flatMap(file => scan(file,fs.readFileSync(file,'utf8')));
  assert.deepEqual(failures, [], 'unclassified live area writes/provenance:\n'+failures.map(f=>f.file+':'+f.line+' '+f.reason).join('\n'));
  console.log('Hostile area transfer ownership: '+runtime.length+' runtime sources checked');
}
module.exports = { scan };
