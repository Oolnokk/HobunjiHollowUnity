'use strict';
// Snow/moss on brick tops: which building gets which coat, that the shared
// brick material stays bare for interiors and paths, and that the GLSL and TSL
// patches both land on the bundled three.js.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function load(bundle, nodeMaterials, roofSnow = false) {
  const context = { console, navigator: {}, self: {} };
  context.window = context;
  vm.createContext(context);
  const run = file => vm.runInContext(fs.readFileSync(path.join(__dirname, '../docs', file), 'utf8'), context, { filename: file });
  run('vendor/three/' + bundle);
  context.HobunjiRenderer = { nodeMaterials };
  if (roofSnow) context.location = { search: '?roofSnow=1' };
  context.URLSearchParams = URLSearchParams;
  context.snow = 0;
  context.requests = 0;
  context.TothalBlizzard = { currentState: () => ({ snow: context.snow }) };
  context.EnvironmentSurfaceMicroPlateau = { bindSnowTexture(target) { context.requests++; target.map = null; return true; } };
  run('js/node-material-ports.js');
  run('js/brick-top-coat.js');
  return context;
}
function wall(THREE, material) {
  const group = new THREE.Group(), bricks = new THREE.Group();
  bricks.userData.isWallBricks = true;
  bricks.add(new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), material, 1));
  group.add(bricks);
  return { group, mesh: bricks.children[0] };
}

const game = load('three.global.min.js', false);
const { THREE, BrickTopCoat } = game;

assert.equal(BrickTopCoat.kindFor('map_western_slope', { fort: true }), 'snow');
assert.equal(BrickTopCoat.kindFor('map_southern_cloud_forest', { fort: true }), 'moss');
assert.equal(BrickTopCoat.kindFor('map_northern_cliffs', { fort: true }), null);
assert.equal(BrickTopCoat.kindFor('farm'), 'shiftSnow');
assert.equal(BrickTopCoat.kindFor('town'), 'shiftSnow');

const template = new THREE.MeshLambertMaterial({ color: 0x808080 });
const house = wall(THREE, template), other = wall(THREE, template), fort = wall(THREE, template), inside = wall(THREE, template);
BrickTopCoat.apply(house.group, 'shiftSnow');
BrickTopCoat.apply(other.group, 'shiftSnow');
assert.equal(game.requests, 0, 'no snow texture until snow lies');
BrickTopCoat.apply(fort.group, 'moss');
BrickTopCoat.apply(inside.group, null);
assert.equal(inside.mesh.material, template, 'interiors keep the shared bare material');
assert.notEqual(house.mesh.material, template);
assert.equal(house.mesh.material, other.mesh.material, 'houses share one coated copy');
assert.notEqual(house.mesh.material.customProgramCacheKey(), fort.mesh.material.customProgramCacheKey());

template.map = new THREE.Texture(); // The brick tint lands after the walls were built.
template.color.setHex(0xffffff);
game.snow = 0.5;
BrickTopCoat.update();
assert.equal(house.mesh.material.map, template.map);
assert.equal(house.mesh.material.color.getHex(), 0xffffff);
assert.deepEqual({ ...BrickTopCoat.snapshot().amounts }, { shiftSnow: 0.5, moss: 1 });

function compile(material) {
  const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.lambert.vertexShader, fragmentShader: THREE.ShaderLib.lambert.fragmentShader };
  material.onBeforeCompile(shader);
  return shader;
}
for (const material of [house.mesh.material, house.mesh.material.clone()]) {
  const shader = compile(material);
  assert.ok(shader.vertexShader.includes('vBrickCoatNormal = '), 'vertex patch found its chunk');
  assert.ok(shader.fragmentShader.includes('outgoingLight = mix('), 'fragment patch found its chunk');
  assert.equal(shader.uniforms.uBrickCoatAmount.value, 0.5);
}

const owned = new THREE.MeshLambertMaterial(), barn = wall(THREE, owned);
BrickTopCoat.apply(barn.group, 'shiftSnow', { owned: true });
assert.equal(barn.mesh.material, owned, 'private farm materials are patched in place');

// Shingle roofs are a preview behind ?roofSnow=1.
for (const on of [false, true]) {
  const { THREE: T, BrickTopCoat: coat } = load('three.global.min.js', false, on);
  const roof = new T.Group(), layer = new T.Group(), shingles = new T.MeshStandardMaterial();
  layer.userData.surfaceFoliageRole = 'shingles';
  layer.add(new T.Mesh(new T.PlaneGeometry(1, 1), shingles));
  roof.add(layer);
  coat.apply(roof, 'shiftSnow');
  assert.equal(layer.children[0].material !== shingles, on);
}

const gpu = load('three.webgpu.global.min.js', true);
const node = wall(gpu.THREE, new gpu.THREE.MeshLambertMaterial());
gpu.BrickTopCoat.apply(node.group, 'moss');
assert.equal(node.mesh.material.hobunjiNodePort, true);
assert.equal(typeof node.mesh.material.setupLighting, 'function');
assert.ok(node.mesh.material.brickCoatAmountNode.isNode, 'a held node keeps unmoving meshes refreshing as snow builds up');
console.log('brick top coat: ok');
