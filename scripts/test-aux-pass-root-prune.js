#!/usr/bin/env node
'use strict';

// Executes docs/js/aux-pass-root-prune.js on a fake scene graph: which roots a depth/outline pass may skip, fail-open rules,
// restore, and the pipeline wiring.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { expandClassicScriptGroups } = require('./classic-script-group-index.js');

const source = fs.readFileSync(path.join(__dirname, '../docs/js/aux-pass-root-prune.js'), 'utf8');
const win = {};
vm.runInNewContext(source, { window: win, performance }, { filename: 'aux-pass-root-prune.js' });
const P = win.AuxPassRootPrune;

const PNG = 1 << 4, SHELL = 1 << 1, WORLD = 1;
const node = (mask = WORLD, children = [], extra = {}) => ({ layers: { mask }, children, visible: true, userData: {}, name: '', ...extra });
const chunk = (childMask, extra = {}) => node(WORLD, [node(WORLD, [node(childMask)])], { name: 'WildernessChunk_map_x_0_0', userData: { wildernessChunk: true }, ...extra });

// Scene: a chunk with only world geometry, a chunk with a shell-tagged tree, a batch group, an actor root (never pruned),
// an unknown static root and a hidden root.
const plainChunk = chunk(WORLD);
const treeChunk = chunk(WORLD | SHELL);
const batch = node(WORLD, [node(WORLD), node(WORLD)], { userData: { hobunjiStaticBatchGroup: true } });
const actor = node(WORLD, [node(PNG), node(SHELL)], { name: 'npc_walker_a' });
const hiddenChunk = chunk(WORLD, { visible: false });
const scene = { children: [plainChunk, treeChunk, batch, actor, hiddenChunk] };

// Nothing is pruned before unions exist (fail open).
let end = P.beginPass(scene, PNG);
assert.equal(scene.children.every(c => c === hiddenChunk || c.visible), true, 'roots without a cached union are drawn');
end();

assert.equal(P.measurementCounters().rootsTested, 0);
win.ProbePerformanceCapture = { active: true };
P.beginFrame(scene); // Revalidates every root (well under the node budget).
end = P.beginPass(scene, PNG);
assert.equal(plainChunk.visible, false, 'a static root with no PNG avatar is skipped for the PNG-depth pass');
assert.equal(treeChunk.visible, false, 'a shell-only tree does not keep its chunk in the PNG pass');
assert.equal(batch.visible, false);
assert.equal(P.measurementCounters().representedDescendants, 6);
assert.equal(P.measurementCounters().rootsTested, 3);
assert.equal(P.measurementCounters().rootsHidden, 3);
assert.equal(actor.visible, true, 'actor roots are never pruned, whatever their layers');
end();
assert.equal([plainChunk, treeChunk, batch, actor].every(c => c.visible), true, 'restore puts every pruned root back');
assert.equal(hiddenChunk.visible, false, 'a root that was already hidden stays hidden after restore');

end = P.beginPass(scene, SHELL);
assert.equal(treeChunk.visible, true, 'a chunk with a shell-tagged descendant stays in the outline pass');
assert.equal(plainChunk.visible, false, 'a chunk with nothing shell-tagged is skipped in the outline pass');
end();

// A transient perception layer added after union collection protects its
// exact scene root; unrelated static scenery can still be skipped.
{
  const selected = chunk(WORLD), unrelated = chunk(WORLD);
  const sc = {children:[selected,unrelated]};
  P.beginFrame(sc);
  selected.children[0].children[0].layers.mask |= (1<<25);
  const done = P.beginPass(sc, 1<<25, new Set([selected]));
  assert.equal(selected.visible,true,'transient selected mesh root stays visible');
  assert.equal(unrelated.visible,false,'unrelated cached static root pruned');
  done();
  assert.equal(unrelated.visible,true,'restore after mask');
}

// A changed direct child count fails open until the next revalidation sees the new content.
plainChunk.children.push(node(PNG));
end = P.beginPass(scene, PNG);
assert.equal(plainChunk.visible, true, 'a root whose child count changed is drawn (its cached union is stale)');
end();
P.beginFrame(scene);
end = P.beginPass(scene, PNG);
assert.equal(plainChunk.visible, true, 'after revalidation the new PNG descendant keeps the root in the PNG pass');
end();

// A deep layer change is picked up by the next revalidation (round-robin), not ignored forever.
batch.children[0].layers.mask |= SHELL;
P.beginFrame(scene);
end = P.beginPass(scene, SHELL);
assert.equal(batch.visible, true, 'a deep shell tag found by revalidation keeps the root in the outline pass');
end();

// A second beginPass without restore never leaves scenery hidden, and disabling restores.
P.beginPass(scene, PNG);
P.beginPass(scene, SHELL);
P.restore();
assert.equal([plainChunk, treeChunk, batch, actor].every(c => c.visible), true, 'nested begins cannot strand a hidden root');
P.beginPass(scene, PNG);
P.setEnabled(false);
assert.equal([plainChunk, treeChunk, batch, actor].every(c => c.visible), true, 'disabling restores immediately');
end = P.beginPass(scene, PNG);
assert.equal(plainChunk.visible && batch.visible, true, 'disabled: nothing is pruned');
end();
P.setEnabled(true);

// A root whose direct child was swapped (same count, different object) is not pruned on stale data.
{
  const plain = node(WORLD, [node(WORLD)], { userData: { backgroundScenery: true } });
  const sc2 = { children: [plain] };
  P.beginFrame(sc2);
  plain.children[0] = node(SHELL);
  const done = P.beginPass(sc2, SHELL);
  assert.equal(plain.visible, true, 'a root whose child was replaced is drawn');
  done();
  assert.ok(P.snapshot().childIdentityFailOpen >= 1);
}

// World-prop categories that never parent a character are recognised; actors and unmarked groups are not.
for (const [label, obj, expected] of [
  ['landmarks', node(WORLD, [], { name: 'wilderness-year-round-landmarks', userData: { wildernessLandmarkScenery: true } }), true],
  ['totems', node(WORLD, [], { name: 'rootTotemWorldVisuals' }), true],
  ['cliff door', node(WORLD, [], { name: 'puzzle-cave-cliff-door-puzzle_cliff_abc' }), true],
  ['campfire', node(WORLD, [], { name: 'authored_furniture_campfire', userData: { authoredFurnitureKey: 'campfire' } }), true],
  ['herb', node(WORLD, [], { userData: { miniCliffHerb: true } }), true],
  ['cover', node(WORLD, [], { userData: { projectileCoverKind: 'rock' } }), true],
  ['player', node(WORLD, [], { name: 'player_root' }), false],
  ['animal', node(WORLD, [], { name: 'dabinggi-hound_1_2_group', userData: { isPngPlane: true } }), false],
  ['plain group', node(WORLD, [], { name: 'Group' }), false],
]) assert.equal(P._isStaticSceneryRoot(obj), expected, label);

// Round-robin budget: a big scene is revalidated across frames, not all at once.
const many = { children: Array.from({ length: 40 }, () => node(WORLD, Array.from({ length: 99 }, () => node(WORLD)), { userData: { backgroundScenery: true } })) };
const before = P.snapshot().revalidatedNodes;
P.beginFrame(many);
const spent = P.snapshot().revalidatedNodes - before;
assert.ok(spent >= 1500 && spent < 1700, `one frame revalidates about the node budget (${spent})`);

// SW-04: unchanged roots reuse their union records and direct-child buffers,
 // while revalidation still detects replaced children and changed descendant layers.
{
  const leaf=node(WORLD), first=node(WORLD,[leaf],{userData:{backgroundScenery:true}});
  const other=node(WORLD,[node(PNG)],{userData:{backgroundScenery:true}});
  const sc={children:[first,other]};
  const before=P.snapshot();
  P.beginFrame(sc);
  for(let i=0;i<20;i++)P.beginFrame(sc);
  const after=P.snapshot();
  assert.equal(after.unionRecordsCreated-before.unionRecordsCreated,2);
  assert.equal(after.unionRecordsReused-before.unionRecordsReused,40);
  assert.equal(after.revalidatedNodes-before.revalidatedNodes,84,'no reduction in safety revalidation coverage');
  leaf.layers.mask|=SHELL;
  P.beginFrame(sc);
  let done=P.beginPass(sc,SHELL);
  assert.equal(first.visible,true);assert.equal(other.visible,false);
  done();
  first.children[0]=node(PNG);
  done=P.beginPass(sc,PNG);
  assert.equal(first.visible,true,'same-count replacement still fails open');
  done();
  P.beginFrame(sc);
  done=P.beginPass(sc,SHELL);
  assert.equal(first.visible,false,'revalidated replacement updates reused layer record');
  done();
  assert.equal(first.visible,true);
}
// Wiring: shipped before the pipeline, called around exactly the PNG-depth and outline passes.
const page = expandClassicScriptGroups();
assert.ok(page.indexOf('js/aux-pass-root-prune.js') > 0 && page.indexOf('js/aux-pass-root-prune.js') < page.indexOf('js/world-render-pipeline.js'));
const pipeline = fs.readFileSync(path.join(__dirname, '../docs/js/world-render-pipeline.js'), 'utf8');
assert.equal((pipeline.match(/AuxPassRootPrune\?\.beginPass\?\./g) || []).length, 3, 'PNG depth, shell outline and screen outline mask');
assert.match(pipeline, /AuxPassRootPrune\?\.beginFrame\?\.\(activeScene\)/);

// Held-gear-only and water-only replay draws reuse the prune: water (permanent WATER_REPLAY bit) keeps its root drawn,
// held gear never lives under static scenery, and a replay inside another pruned pass never nests.
{
  const HELD = 1 << 29, WATER = 1 << 27;
  const waterChunk = chunk(WORLD | WATER);
  const dry = chunk(WORLD);
  const s2 = { children: [waterChunk, dry, actor] };
  P.beginFrame(s2);
  assert.equal(P.passActive(), false);
  let end = P.beginPass(s2, WATER);
  assert.equal(waterChunk.visible, true, 'a root holding water stays in the water replay');
  assert.equal(dry.visible, false, 'a dry root is skipped by the water replay');
  assert.equal(P.passActive(), true);
  end();
  assert.equal(P.passActive(), false);
  end = P.beginPass(s2, HELD);
  assert.equal(waterChunk.visible, false, 'held-gear draws skip every static root');
  assert.equal(actor.visible, true, 'character roots are never pruned');
  end();
  assert.equal(waterChunk.visible, true);
  assert.equal(dry.visible, true);
}
const held = fs.readFileSync(path.join(__dirname, '../docs/js/held-object-render-order.js'), 'utf8');
assert.match(held, /prune\.passActive\?\.\(\) !== false\) return draw\(\)/, 'held replays never nest inside another pruned pass');
const pruned = held.match(/withReplayStaticRootPrune\(scene, ([A-Z_]+),/g) || [];
assert.ok(pruned.length >= 5, 'held overlay, gear depth and both water draws use the prune');
assert.ok(pruned.every(call => /HELD_OVERLAY_MASK|WATER_REPLAY_MASK/.test(call)), 'only gear-only and water-only masks are pruned, never the scenery depth rebuild');

console.log('Aux pass root prune test passed');
