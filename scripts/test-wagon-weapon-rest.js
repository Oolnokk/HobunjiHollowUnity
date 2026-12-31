'use strict';
// js/vehicles/wagon-weapon-rest.js: a weapon carried in a wagon bed clears the planks and boards, held by the same grip.
const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm'), test = require('node:test');
const window = {};
const context = vm.createContext({ window, self: window, globalThis: window, performance, console, WeakMap, Math });
vm.runInContext(fs.readFileSync('docs/vendor/three/three.global.min.js', 'utf8'), context);
window.THREE ||= context.THREE;
vm.runInContext(fs.readFileSync('docs/js/vehicles/wagon-weapon-rest.js', 'utf8'), context);
const T = window.THREE, BED = { minU: -1.3, maxU: 0.1, halfW: 0.55, floor: 0.46, rim: 1.06 };

function setup({ length = 1.2, tilt = -0.7, y = 0.95, side = 1, yaw = 0.6 } = {}) {
  const wagon = new T.Object3D(); wagon.position.set(20, 0.1, 30); wagon.rotation.y = yaw; wagon.updateMatrixWorld(true);
  const parent = new T.Object3D(); parent.position.set(3, 0, 1); parent.rotation.y = 0.4; parent.updateMatrixWorld(true);
  const plane = new T.Mesh(new T.PlaneGeometry(0.2, length)), mesh = new T.Object3D(), holder = new T.Object3D();
  plane.rotation.x = -Math.PI / 2; mesh.userData.toolPlane = plane; mesh.add(plane); holder.add(mesh); parent.add(holder);
  mesh.position.z = length / 2 - 0.15; // Held near one end; the rest points along +z.
  const place = () => {
    const at = new T.Vector3(-0.5, y, 0.2 * side).applyMatrix4(wagon.matrixWorld);
    holder.position.copy(parent.worldToLocal(at));
    const out = new T.Vector3(0, Math.sin(tilt), Math.cos(tilt) * side).transformDirection(wagon.matrixWorld);
    holder.quaternion.copy(parent.quaternion).invert().multiply(new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 0, 1), out));
  };
  place();
  const inside = () => { // Deepest point under the planks or a board's top.
    holder.updateMatrixWorld(true);
    const inv = wagon.matrixWorld.clone().invert(); let worst = 0;
    for (const x of [-0.1, 0.1]) for (let i = 0; i <= 20; i++) {
      const p = new T.Vector3(x, (i / 20 - 0.5) * length, 0).applyMatrix4(plane.matrixWorld).applyMatrix4(inv);
      const need = p.x > BED.minU && p.x < BED.maxU && Math.abs(p.z) < BED.halfW ? BED.floor : BED.rim;
      worst = Math.max(worst, need - p.y);
    }
    return worst;
  };
  return { wagon, holder, mesh, place, inside };
}

for (const side of [1, -1]) test(`a long weapon hanging out over side ${side} is swung clear about the grip`, () => {
  const g = setup({ side });
  assert.ok(g.inside() > 0.3, 'it starts through the boards');
  const grip = g.holder.getWorldPosition(new T.Vector3());
  assert.equal(window.WagonWeaponRest.rest(g.holder, g.mesh, g.wagon, BED, null, false, 1000), true);
  assert.ok(g.inside() < 0.01, `clear (${g.inside()})`);
  assert.ok(g.holder.getWorldPosition(new T.Vector3()).distanceTo(grip) < 1e-6, 'the hand has not moved');
});
test('one too long to stand up in the bed is turned to lie along it', () => {
  const g = setup({ length: 1.25, tilt: -0.3, y: 0.62 });
  g.mesh.position.z = 0; // Held at its middle, low down.
  const before = g.inside();
  window.WagonWeaponRest.rest(g.holder, g.mesh, g.wagon, BED, null, false, 1000);
  assert.ok(before > 0.4 && g.inside() < 0.05, `${before} -> ${g.inside()}`);
});
test('a pair is turned so that the mirrored off-hand weapon clears the boards too', () => {
  const g = setup({ length: 0.9, tilt: -0.6 }), body = new T.Object3D(); // Facing along the bed, a hand either side.
  body.position.copy(new T.Vector3(-0.5, 0.5, -0.1).applyMatrix4(g.wagon.matrixWorld)); body.rotation.y = g.wagon.rotation.y - Math.PI / 2; body.updateMatrixWorld(true);
  const twinInside = () => {
    const inv = body.matrixWorld.clone().invert(), flip = new T.Matrix4().makeScale(-1, 1, 1), toWagon = g.wagon.matrixWorld.clone().invert(); let worst = 0;
    g.holder.updateMatrixWorld(true);
    for (let i = 0; i <= 20; i++) {
      const p = new T.Vector3(0, (i / 20 - 0.5) * 0.9, 0).applyMatrix4(g.mesh.userData.toolPlane.matrixWorld).applyMatrix4(inv).applyMatrix4(flip).applyMatrix4(body.matrixWorld).applyMatrix4(toWagon);
      worst = Math.max(worst, (p.x > BED.minU && p.x < BED.maxU && Math.abs(p.z) < BED.halfW ? BED.floor : BED.rim) - p.y);
    }
    return worst;
  };
  assert.ok(twinInside() > 0.1);
  window.HobunjiDualWieldWeaponVisuals = { mirrorBodyFor: () => body };
  try { window.WagonWeaponRest.rest(g.holder, g.mesh, g.wagon, BED, null, false, 1000); } finally { delete window.HobunjiDualWieldWeaponVisuals; }
  assert.ok(g.inside() < 0.02 && twinInside() < 0.02, `${g.inside()} ${twinInside()}`);
});
test('a weapon already clear is left alone', () => {
  const g = setup({ length: 0.4, tilt: 0.8 }), q = g.holder.quaternion.clone();
  assert.equal(window.WagonWeaponRest.rest(g.holder, g.mesh, g.wagon, BED, null, false, 1000), false);
  assert.ok(g.holder.quaternion.equals(q));
});
test('it stays put frame after frame, and a swing eases back to its own path', () => {
  const g = setup(); let now = 1000, first = null;
  const frame = live => { g.place(); now += 16; const turned = window.WagonWeaponRest.rest(g.holder, g.mesh, g.wagon, BED, null, live, now); return { turned, q: g.holder.quaternion.clone() }; };
  first = frame(false).q;
  for (let i = 0; i < 60; i++) assert.ok(frame(false).q.angleTo(first) < 1e-3);
  assert.ok(frame(true).q.angleTo(first) > 0.05, 'moving off');
  let last; for (let i = 0; i < 60; i++) last = frame(true);
  assert.equal(last.turned, false, 'the swing is untouched');
});
test('holding a way out is cheap', () => {
  const g = setup({ length: 1.25, y: 0.62 }); let now = 1000; const t = performance.now();
  for (let i = 0; i < 200; i++) { g.place(); now += 200; window.WagonWeaponRest.rest(g.holder, g.mesh, g.wagon, BED, null, false, now); }
  const each = (performance.now() - t) / 200; assert.ok(each < 1, `${each} ms`); console.log('# ms', each);
});
