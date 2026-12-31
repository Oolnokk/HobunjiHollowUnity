'use strict';
const assert = require('node:assert/strict'); // Chathead GPU resources must outlive in-flight WebGPU work.
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('docs/js/ambient-dialogue.js', 'utf8');

async function main() {
  const rafCallbacks = [];
  const disposals = [];
  let needsUpdateSets = 0;
  class Vec {
    constructor() { this.x = 0; this.y = 0; this.z = 0; }
    setScalar() {} copy() {} clone() { return new Vec(); } lerp() {}
  }
  class Group {
    constructor() { this.children = []; this.parent = null; this.position = new Vec(); this.scale = new Vec(); this.quaternion = { copy() {} }; }
    add(child) { child.parent = this; this.children.push(child); }
    remove(child) { this.children = this.children.filter(c => c !== child); if (child.parent === this) child.parent = null; }
  }
  class Mesh extends Group {
    constructor(geometry, material) {
      super();
      this.geometry = geometry; this.material = material; this.userData = {}; this.visible = true;
    }
  }
  class PlaneGeometry {
    constructor(width, height) { this.parameters = { width, height }; }
    dispose() { disposals.push('geometry'); }
  }
  class MeshBasicMaterial {
    constructor(options) { Object.assign(this, options); }
    dispose() { disposals.push('material'); }
  }
  class CanvasTexture {
    constructor(canvas) { this.canvas = canvas; this._needsUpdate = false; }
    set needsUpdate(value) { if (value) needsUpdateSets++; this._needsUpdate = value; }
    get needsUpdate() { return this._needsUpdate; }
    dispose() { disposals.push('texture'); }
  }
  const THREE = {
    Group, Mesh, PlaneGeometry, MeshBasicMaterial, CanvasTexture,
    SRGBColorSpace: 'srgb', LinearFilter: 'linear', DoubleSide: 'double',
    Vector3: Vec, Box3: class { setFromObject() { return this; } isEmpty() { return true; } },
    MathUtils: { degToRad: d => d, clamp: v => v },
  };
  const ctx2d = new Proxy({}, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === 'measureText') return () => ({ width: 40 });
      if (prop === 'getImageData') return (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) });
      return () => {};
    },
    set(target, prop, value) { target[prop] = value; return true; },
  });
  let releaseRender;
  const renderGate = new Promise(resolve => { releaseRender = resolve; });
  const window = {
    SCRATCHBONES_CONFIG: { game: {} },
    NpcAvatarPreview: { renderProfileToCanvas: () => renderGate },
    dispatchEvent() {},
  };
  const scene = new Group();
  const root = { name: 'npc-root', getWorldPosition: v => { v.y = 0; } };
  const context = vm.createContext({
    window, console, performance, setTimeout, clearTimeout, CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    document: { createElement: () => ({ width: 0, height: 0, getContext: () => ctx2d }) },
    requestAnimationFrame: callback => { rafCallbacks.push(callback); return rafCallbacks.length; },
    fetch: async () => ({ ok: false }),
    localStorage: { getItem: () => null, setItem() {} },
  });
  vm.runInContext(source, context);
  window.AmbientDialogue.init({ THREE, getActiveScene: () => scene, debugLog() {} });
  const event = window.AmbientDialogue.show(root, 'Hello there', {
    speakerId: 'npc-1', profile: { fighter: { id: 'f1', headUrl: 'head.png' } }, instantText: true,
  });
  assert.ok(event?.headPart, 'chathead event created');
  assert.equal(event.headPart.canvas.width, 200);
  await Promise.resolve(); // Let the renderQueue callback start and park on the portrait render.

  assert.equal(window.AmbientDialogue.dismiss(event), true);
  assert.equal(event.group.parent, null, 'group removed from scene immediately');
  assert.equal(event.headPart.plane.parent, null, 'head plane removed immediately');
  assert.deepEqual(disposals, [], 'no geometry/material/texture disposed while render/GPU work may be in flight');

  const needsUpdateBeforeRelease = needsUpdateSets;
  releaseRender();
  await new Promise(resolve => setTimeout(resolve, 0)); // Drain renderQueue continuation.
  assert.equal(needsUpdateSets, needsUpdateBeforeRelease, 'disposed chathead never sets texture.needsUpdate');
  assert.deepEqual(disposals, [], 'still not disposed before the deferred frames run');

  for (let frame = 0; frame < 2; frame++) {
    const callbacks = rafCallbacks.splice(0);
    assert.ok(callbacks.length > 0, `deferred disposal scheduled for frame ${frame + 1}`);
    for (const callback of callbacks) callback(performance.now());
    await Promise.resolve();
  }
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(disposals.filter(kind => kind === 'texture').length, 2, 'text + head textures disposed after 2 frames');
  assert.equal(disposals.filter(kind => kind === 'geometry').length, 2);
  assert.equal(disposals.filter(kind => kind === 'material').length, 2);
  console.log('ambient chathead deferred dispose passed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
