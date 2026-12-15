#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'hobunji-classic-registration-')); // An isolated checkout for real CLI writes.
const root = path.resolve(__dirname, '..'); // Supplies production tools and a real parser manifest.
const manifest = 'docs/js/bootstrap/classic-groups/farm-buildings.js'; // Real group with single-line entries and a secondary query parameter.
const main = 'docs/index.html'; // The existing startup page must survive registration byte for byte.
const write = (file, text) => fs.writeFileSync(path.join(fixture, file), text);
const read = file => fs.readFileSync(path.join(fixture, file), 'utf8');
const git = (...args) => execFileSync('git', args, { cwd: fixture, encoding: 'utf8' });
const run = (expected, script, ...args) => {
  const result = spawnSync(process.execPath, ['scripts/' + script + '.js', ...args], {
    cwd: fixture, encoding: 'utf8',
  }); // Runs the actual authoring and cache commands from the fixture checkout.
  assert.ifError(result.error);
  assert.equal(result.status, expected, result.stdout + result.stderr);
  return result.stdout + result.stderr;
};

try {
  for (const file of [manifest, ...[
    'register-classic-script', 'check-cache-busts', 'cache-bust-ownership-policy', 'classic-script-group-index',
  ].map(name => 'scripts/' + name + '.js')]) {
    fs.mkdirSync(path.dirname(path.join(fixture, file)), { recursive: true });
    write(file, fs.readFileSync(path.join(root, file)));
  }
  const fixtureQuery = '?v=' + 'fixture'; // Synthetic version independent of the shipped cache tokens.
  const groupTag = '<script src="js/bootstrap/classic-script-group-loader.js' + fixtureQuery
    + '" data-classic-group="farm-buildings"></script>'; // Used once in the parser and once inside a comment.
  const index = [
    '<script src="js/before-group.js' + fixtureQuery + '"></script>',
    '<!--' + groupTag + '-->',
    '<script>const example = \'<script src="js/typo.js"><\\/script>\';</script>',
    groupTag,
    '<script defer src="js/deferred.js' + fixtureQuery + '"></script>',
    '<script async src="js/async.js' + fixtureQuery + '"></script>',
    '<script type="module" src="js/module.js' + fixtureQuery + '"></script>',
    '<script src="./js/after-group.js' + fixtureQuery + '"></script>',
  ].join('\n'); // Exercises anchors both inside and outside the real manifest.
  write(main, index);
  write('docs/js/after-group.js', 'window.afterGroup = true;\n');
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'baseline');

  const cli = 'register-classic-script'; // The production registration entrypoint.
  const group = 'farm-buildings'; // Already registered in the fixture page.
  const between = 'js/test-between.js'; // Inserted between two existing dependency anchors.
  const final = 'js/test-last.js'; // Appended after an entry with a secondary query and no comma.
  const original = read(manifest); // Used to verify rejected registrations are side-effect-free.
  assert.match(run(1, cli, group, between, '--after', 'js/farm-buildings.js'), /Missing script/);
  write('docs/' + between, 'window.beforeHouse = true;\n');
  write('docs/' + final, 'window.afterHouse = true;\n');
  assert.match(run(1, cli, group, between, '--after', 'js/typo.js'), /identify one loaded script/);
  assert.match(run(1, cli, group, between, '--before', 'js/before-group.js'), /cannot be satisfied/);
  assert.match(run(1, cli, group, between, '--before', 'js/farm-buildings.js', '--after', 'js/farm-troughs.js'), /cannot be satisfied/);
  for (const anchor of ['js/deferred.js', 'js/async.js', 'js/module.js']) {
    assert.match(run(1, cli, group, between, '--before', anchor), /parser-blocking/);
  }
  assert.match(run(1, cli, group, 'js/after-group.js', '--after', 'js/farm-troughs.js'), /already registered/);
  assert.match(run(1, cli, group, manifest.slice('docs/'.length), '--after', 'js/farm-troughs.js'), /startup loader or manifest/);
  assert.equal(read(manifest), original);

  run(0, cli, group, between, '--after', 'js/farm-troughs.js', '--before', 'js/house-pieces.js');
  run(0, cli, group, final, '--before', 'js/after-group.js');
  assert.match(run(1, cli, group, between, '--after', 'js/farm-troughs.js'), /already registered/);
  assert.equal(read(main), index);
  assert.equal(git('diff', '--name-only').trim(), manifest, 'only the owning manifest is edited');

  // Import from the fixture so expansion resolves exactly the files the CLI wrote.
  const { expandClassicScriptGroups, scriptUrls } = require(path.join(fixture, 'scripts/classic-script-group-index.js'));
  const urls = scriptUrls(expandClassicScriptGroups());
  assert.deepEqual(urls.map(url => url.split('?')[0]), [
    'js/before-group.js', 'js/farm-buildings.js', 'js/farm-troughs.js',
    between, 'js/house-pieces.js', final, 'js/deferred.js', 'js/async.js',
    'js/module.js', './js/after-group.js',
  ]);
  assert.match(urls[3], /\?v=[A-Za-z0-9_-]+$/);
  assert.match(urls[4], /&surfaceUv=[A-Za-z0-9_-]+$/);
  assert.match(urls[5], /\?v=[A-Za-z0-9_-]+$/);
  run(0, 'check-cache-busts', 'HEAD');
  const registered = read(manifest); // Running the usual cache fixer should have no additional work.
  run(0, 'check-cache-busts', '--fix', 'HEAD');
  assert.equal(read(manifest), registered);
  write('docs/' + between, 'window.beforeHouse = false;\n');
  assert.match(run(1, 'check-cache-busts', 'HEAD'), /stale cache-bust token/);
  run(0, 'check-cache-busts', '--fix', 'HEAD');
  const edited = read(manifest); // The cache checker must refresh only the edited script before its first merge.
  assert.equal(edited.replace(/js\/test-between\.js\?v=[\w-]+/, urls[3]), registered);
  assert.notEqual(edited, registered);
  run(0, 'check-cache-busts', 'HEAD');
  console.log('Classic script registration verifies anchors, preserves parser order and generates cache versions.');
} finally {
  fs.rmSync(fixture, { recursive: true, force: true });
}
