#!/usr/bin/env node
'use strict';
// The real flying visual owner must preserve each Skeeri's palette when the body becomes lootable,
// and release those GPU resources as soon as the corpse leaves the authoritative death registry.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const seen = { created: 0, poses: [], disposals: 0 }; // Visible checks of rig lifetime, including corpse-only frames.
const hostiles = new Set(); // Live hostile roster is normally cleared as soon as death begins.
const corpses = new Set(); // CreatureDeath, not the enemy roster, owns the lootable corpse lifetime.
const camera = { getWorldPosition() {} }; // Minimal perspective contract used by the authored renderer.
let latePresentation; // Capture the real scheduler registration so native writes can be simulated between tick and render.
const world = {
  window: {
    RuntimeFrameScheduler: { register(id, callback, options) { assert.equal(id,'ruin-skeeri-presentation'); assert.equal(options.phase,'pre-render'); latePresentation=callback; } },
    SkeeriRuins: {
      SPECIES: { small: { key: 'skeeri-small' } },
      createRig() { return Promise.resolve(world.window.SkeeriRuins.createReadyRig()); },
      createReadyRig() {
        seen.created++;
        const rig = {
          root: { parent: null, visible: true, rotation: { y: 0, z: 0 }, scale: { setScalar() {} } },
          update(_camera, pose) { seen.poses.push(pose); },
          restoreTint() { return false; },
          dispose() { seen.disposals++; this.root.parent?.remove(this.root); },
        }; // Represents a separately colored live Skeeri, without mocking the owner under test.
        return rig;
      },
    },
    TzatzulRegistration: { KIND: 'tzatzul', HATCHLING_KIND: 'tzatzul-hatchling' },
    CreatureDeath: { getCorpseObjects: () => corpses },
    Combat: { deps: { getActiveCamera: () => camera } },
    __farmLog() {},
  },
  console, Date, Math, Map, Set, Promise, performance: { now: () => 1000 },
};
vm.runInNewContext(fs.readFileSync('docs/js/tzatzul-live-visuals.js', 'utf8'), world);

let group = { parent: {}, children: [], userData: {},
  add(node) { this.children.push(node); node.parent = this; },
  remove(node) { this.children = this.children.filter(child => child !== node); node.parent = null; } }; // The real avatar group holds both original planes and custom rig.
const makePlane = side => ({
  isMesh: true, name: 'skeeri_' + side + '_plane', userData: { hobunjiPlaneFace: side },
  parent: group, visible: true, geometry: { parameters: { height: 1.4 } },
}); // Native default green planes must remain hidden while the colored corpse is visible.
let front = makePlane('front'), back = makePlane('back');group.children.push(front, back);
const bird = {
  id: 'dying-skeeri', creatureKey: 'skeeri-small', isRuinSkeeri: true,
  areaId: 'map_i_dev_random_ruin', avatarRef: { group, frontPlane: front, backPlane: back },
  health: 18, state: 'idle', skeeriFlightPose: 'flap', skeeriDivePitchRad: -.5,
  x: 64, y: 64, def: { modelWidth: 1.4 }, skeeriPalette: { body: '#697a83', pattern: '#486371', eyes: '#30f0ff' },
}; // An ordinary registered ruin bird with a distinct palette that must survive to corpse loot.
const visuals = world.window.TzatzulLiveVisuals;
visuals.init({ hostileObjects: hostiles, getCurrentArea: () => bird.areaId });

(async () => {
  visuals.tick(.016, bird.areaId); // Initial empty scan; a new hatch opens after this tick.
  hostiles.add(bird);
  assert.equal(visuals.trackRuinSkeeri(bird),true);
  assert.equal(seen.created,1,'prewarmed hatch bird mounts immediately, without waiting for the periodic scan');
  assert.equal(seen.poses.at(-1),'flap','first visible frame already uses the current pose');
  assert.equal(front.visible,false,'no native-color flash while mounting a prewarmed bird');
  assert.equal(visuals.trackRuinSkeeri(bird),true);
  assert.equal(seen.created,1,'direct registration is idempotent');
  front.visible=true; back.visible=true; // Native animation may re-enable the source planes after the wildlife tick.
  latePresentation();
  assert.equal(back.visible,false,'late presentation hides the native rear plane as well');
  assert.equal(seen.created, 1);
  assert.equal(visuals.snapshot().liveRigs, 1);
  assert.equal(front.visible, false, 'native green sprite is hidden while the Skeeri is alive');

  const oldFront=front; // Native streaming promotes the avatar after wildlife tick, but before draw.
  group={...group,children:[],userData:{}};
  front=makePlane('front'); back=makePlane('back'); group.children.push(front,back);
  bird.avatarRef={group,frontPlane:front,backPlane:back};
  latePresentation();
  assert.equal(seen.created,2,'pre-render promotes the colored rig to the replacement avatar immediately');
  assert.equal(seen.disposals,1,'obsolete rig disposed once');
  assert.equal(oldFront.visible,true,'old native sprite restored for its owner');
  assert.equal(front.visible,false,'replacement native sprite never draws over the palette');
  bird.health = 0; bird.state = 'dying';
  hostiles.delete(bird); corpses.add(bird); // CreatureDeath takes ownership before hostile AI removes the creature.
  latePresentation(); // Death also happens after a wildlife tick.
  assert.equal(seen.disposals, 1, 'dying Skeeri retain the colored rig instead of exposing an uncolored corpse');
  assert.equal(seen.poses.at(-1), 'perched', 'corpse is rendered with folded wings');
  assert.equal(front.visible, false);
  assert.equal(bird.skeeriDivePitchRad, 0);
  bird.state = 'corpse';
  visuals.tick(.016, bird.areaId);
  assert.equal(visuals.snapshot().tracked, 1, 'a surviving corpse stays tracked until its actual loot cleanup');

  corpses.delete(bird); // Corpse was looted, or removed during an area reroll.
  visuals.tick(.016, bird.areaId);
  assert.equal(seen.disposals, 2, 'finished corpse cleanup disposes GPU materials exactly once');
  assert.equal(front.visible, true, 'native portrait may be restored after the colored corpse is removed');
  assert.equal(visuals.snapshot().tracked, 0, 'no dead Skeeri remain in the live visual scan');
  console.log('Skeeri corpse palette stays visible through looting and disposes without changing other flyers PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
