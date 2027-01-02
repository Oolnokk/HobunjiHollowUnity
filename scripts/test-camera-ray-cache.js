const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let now = 1000;
const context = { window: {}, performance: { now: () => now } };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../docs/js/camera-ray-cache.js'), 'utf8'), context);
const cache = context.window.CameraRayCache;

let casts = 0, hit = 2;
const ray = { ray: { origin: { x: 1, y: 2, z: 3 }, direction: { x: 0, y: 0, z: 1 } }, near: 0.02, far: 5,
  intersectObjects: () => { casts++; return hit == null ? [] : [{ distance: hit }]; } };
const walls = [{ id: 4 }, { id: 9 }];

assert.strictEqual(cache.distance(ray, walls), 2);
hit = 3;
assert.strictEqual(cache.distance(ray, walls), 2, 'a still ray reuses its result');
assert.strictEqual(casts, 1);
now += 250;
assert.strictEqual(cache.distance(ray, walls), 3, 'an old result is cast again');
ray.ray.origin.x += 0.02;
hit = null;
assert.strictEqual(cache.distance(ray, walls), Infinity, 'a moved ray is cast again');
assert.strictEqual(cache.distance(ray, [{ id: 4 }, { id: 10 }]), Infinity);
assert.strictEqual(casts, 4, 'a swapped obstacle is cast again');
console.log('camera ray cache: ok');
