#!/usr/bin/env node
'use strict';
// Babies and toddlers wear a Kenkari body, fitted per species (docs/js/portrait-young-body.js).
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '../docs'), read = file => fs.readFileSync(path.join(root, 'js', file), 'utf8');
const window = { PNGPlaneAvatar: { isChildAvatar: ({ npcRecord }) => npcRecord.role === 'child' } };
const parents = { longoran: ['tletingan'], rakakoan: ['kenkari'], mammakhbuur: ['mashtzarr'] };
window.getPortraitSpeciesParents = id => parents[id] || [];
vm.runInNewContext(read('portrait-young-body.js'), { window });
const api = window.PortraitYoungBody;

const child = stage => ({ role: 'child', childGrowthStage: stage });
for (const [record, young] of [[child('baby'), true], [child('toddler'), true], [child('child'), undefined], [{ role: 'smith', childGrowthStage: 'baby' }, undefined], [{ role: 'child' }, undefined]])
  assert.equal(api.mark({}, record).portraitYoungBody, young, JSON.stringify(record));
const grown = api.mark({}, child('toddler'));
assert.equal(api.mark(grown, child('child')).portraitYoungBody, undefined, 'growing up restores the species body');

const fighters = ['mao_ao', 'kenkari', 'mashtzarr', 'longoran', 'rakakoan', 'mammakhbuur'].flatMap(speciesId => ['male', 'female'].map(gender => ({ speciesId, gender })));
const find = (speciesId, gender) => fighters.find(f => f.speciesId === speciesId && f.gender === gender), young = { portraitYoungBody: true };
for (const fighter of fighters) {
  const male = fighter.gender === 'male' && ['kenkari', 'rakakoan', 'mashtzarr', 'mammakhbuur'].includes(fighter.speciesId);
  assert.equal(api.bodyFor(young, fighter, fighters), find('kenkari', male ? 'male' : 'female'), `${fighter.speciesId} ${fighter.gender}`);
}
assert.equal(api.bodyFor({}, find('mao_ao', 'male'), fighters), find('mao_ao', 'male'));
const helper = { speciesId: 'mao_ao', gender: 'male' };
assert.equal(api.bodyFor(young, helper, fighters), helper, 'one-off helper fighters keep their own torso');

const wearer = find('mao_ao', 'male'), body = find('kenkari', 'female'), fit = api.offsetFor('mao_ao', 'male');
const front = api.transformFor(young, wearer, body), back = api.transformFor(young, wearer, body, true);
const at = (t, x, y) => [t.a * x + t.e, t.d * y + t.f];
const near = (a, b) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-9, `${a} vs ${b}`));
near(at(front, api.PIVOT.x, api.PIVOT.y), [api.PIVOT.x + fit.x, api.PIVOT.y + fit.y]); // Scaling never moves the pivot.
near(at(back, 70, 150), [200 - at(front, 130, 150)[0], at(front, 130, 150)[1]]); // Mirrored rear art lines up with the front.
assert.equal(api.transformFor(young, body, body), null, 'Kenkari children are unchanged');
assert.equal(api.transformFor(young, find('rakakoan', 'male'), body), null, 'a species without an entry uses the body as painted');
assert.deepEqual({ ...api.offsetFor('longoran', 'female') }, { ...api.offsetFor('tletingan', 'female') }, 'subspecies share the fit of the torso they are drawn with');
api.setOffset('longoran', 'female', { y: 7 });
assert.equal(api.offsetFor('longoran', 'female').y, 7);
assert.notEqual(api.offsetFor('tletingan', 'female').y, 7, 'tuning a subspecies leaves its parent alone');

// Every body draw in the compositor goes through the fit, so clothing cannot drift off the torso.
const compositor = read('portrait-utils.js');
for (const list of ['baseLeftArmLayers', 'baseTorsoLayers', 'baseRightArmLayers', 'torsoClothingLayers', 'overwearLayers', 'pauldronLayers'])
  assert.doesNotMatch(compositor, new RegExp(`draw(Breathing|Emote)Layers\\(${list}\\)`), list);
console.log('Young body selection, fit and mirroring checks passed.');
