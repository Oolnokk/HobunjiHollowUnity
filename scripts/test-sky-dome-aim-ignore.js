#!/usr/bin/env node
'use strict';

// The reticle/ranged aim walk (js/combat/ranged-camera-focus.js) raycasts every
// surface-capable mesh in the scene, pruning subtrees marked
// userData.interactionAimIgnore. The sky dome is seven 64x36 spheres (sky, three
// cloud shells, three depth masks) at radius 176-198 with the camera inside all of
// them, so a bounding-sphere test never rejects them: before this mark every aim
// scan paid ~32k triangle tests for hits beyond its 40-unit ray ceiling. This runs
// the real init and checks the dome root it attaches carries the mark.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class Node3 {
  constructor() { this.children = []; this.userData = {}; this.parent = null; this.layers = { set() {} }; this.name = ''; }
  add(...nodes) { for (const n of nodes) { n.parent = this; this.children.push(n); } return this; }
  remove(...nodes) { this.children = this.children.filter(c => !nodes.includes(c)); return this; }
}
class Mesh extends Node3 { constructor(geometry, material) { super(); this.isMesh = true; this.geometry = geometry; this.material = material; } }
class Material { constructor(opts = {}) { Object.assign(this, opts); this.uniforms ||= {}; } }
const Vec = class { constructor() { this.x = 0; this.y = 0; this.z = 0; } set() { return this; } copy() { return this; } };
const THREE = new Proxy({
  Group: Node3, Scene: Node3, Mesh, Sprite: Mesh,
  SphereGeometry: class { dispose() {} }, ShaderMaterial: Material, SpriteMaterial: Material, MeshBasicMaterial: Material,
  Vector2: Vec, Vector3: Vec, Color: class { set() { return this; } copy() { return this; } setRGB() { return this; } },
  CanvasTexture: class {}, Texture: class {}, DataTexture: class {},
}, { get: (t, k) => (k in t ? t[k] : 0) });

const window = {};
const scene = new Node3();
const context = vm.createContext({
  window, Math, Number, Uint8Array, Uint16Array, Float32Array, Object, Array, Promise, console, Date,
  performance: { now: () => 0 }, setTimeout, clearTimeout,
  Image: class { set src(v) { setTimeout(() => this.onerror?.(new Error('no images in test')), 0); } },
  document: { createElement: () => ({ getContext: () => null }) },
  localStorage: { getItem: () => null, setItem() {} },
});
vm.runInContext(fs.readFileSync(path.resolve(__dirname, '..', 'docs/js/sky-dome.js'), 'utf8'), context, { filename: 'sky-dome.js' });
const sky = window.HobunjiSkyDome;
assert.equal(typeof sky?.init, 'function', 'sky dome exposes init');
sky.init({ THREE, getActiveScene: () => scene, getCalendar: () => ({ day: 1, time01: 0.5 }) });

const root = sky.getSceneRoot(scene);
assert.ok(root, 'init attaches the dome root to the active scene');
assert.equal(root.name, 'hobunji_dynamic_skydome');
assert.equal(root.userData.interactionAimIgnore, true, 'the whole sky dome is pruned from reticle/ranged aim raycasts');
assert.ok(root.children.some(c => c.isMesh), 'the sky sphere is under the marked root, so pruning covers it');
console.log('sky dome aim-ignore: ok');
