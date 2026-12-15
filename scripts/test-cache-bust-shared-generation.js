#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync, spawnSync } = require('node:child_process');

// Run the production CLI against the real loader and manifest in a small Git repository.
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'hobunji-cache-generation-'));
const root = path.join(__dirname, '..'); // Source of the shipped code copied into the fixture.
const loader = 'docs/js/house-pieces.js'; // Owns the shared defaults and authored child list.
const manifest = 'docs/js/bootstrap/classic-groups/farm-buildings.js'; // Owns the game's parent URL.
const child = 'docs/js/natural-surface-stretch-post-jigsaw.js'; // Changed without editing its loaders.
const preview = 'docs/preview.html'; // Exercises HTML escaping and a second override.
const fallbackPage = 'docs/fallback.html'; // Exercises a caller that supplies only the bootstrap token.
const git = (...args) => execFileSync('git', args, { cwd: fixture, stdio: 'pipe' });
const write = (file, content) => fs.writeFileSync(path.join(fixture, file), content);
const read = file => fs.readFileSync(path.join(fixture, file), 'utf8');
const append = (file, line) => write(file, read(file) + line);
const copy = file => {
  fs.mkdirSync(path.join(fixture, path.dirname(file)), { recursive: true });
  write(file, fs.readFileSync(path.join(root, file)));
};
const cacheVersion = file => read(file).match(/house-pieces\.js\?v=([\w-]+)/)[1];
const surfaceVersion = file => read(file).match(/surfaceUv=([\w-]+)/)[1];
const loadedChildVersion = parentSrc => {
  const urls = []; // Captures the real parser loader's requests without fetching assets.
  const document = {
    readyState: 'loading',
    currentScript: parentSrc && { src: new URL(parentSrc, 'https://fixture.invalid/').href },
    baseURI: 'https://fixture.invalid/index.html',
    write: html => urls.push(new URL(html.match(/src="([^"]+)"/)[1])),
  }; // Covers the query override, the missing query, and the missing current script.
  vm.runInNewContext(read(loader), { document, URL, window: {} });
  return urls.find(url => url.pathname === '/' + child.replace(/^docs\//, '')).searchParams.get('v');
};
const run = (expected, ...args) => {
  const result = spawnSync(process.execPath, ['scripts/check-cache-busts.js', ...args, 'HEAD'], {
    cwd: fixture,
    encoding: 'utf8',
  }); // Compare each working-tree edit against the fixture's committed baseline.
  assert.ifError(result.error);
  assert.equal(result.status, expected, result.stdout + result.stderr);
  return result.stdout + result.stderr;
};

try {
  for (const file of ['scripts/check-cache-busts.js', 'scripts/cache-bust-ownership-policy.js', loader, manifest]) copy(file);
  for (const [, file] of read(loader).matchAll(/naturalSurfaceScript\('([^']+)'\)/g)) copy('docs/js/' + file);
  const parentBefore = cacheVersion(manifest); // Used to verify transitive invalidation.
  const surfaceBefore = surfaceVersion(manifest); // Query and fallback start at this generation.
  write(preview, `<script src="js/house-pieces.js?v=${parentBefore}&amp;surfaceUv=${surfaceBefore}&amp;mode=preview"></script>\n`);
  write(fallbackPage, '<script src="js/house-pieces.js?v=' + parentBefore + '"></script>\n');
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'baseline');

  append(child, '\n// changed shared child\n');
  assert.match(run(1), /surfaceUv/, 'a child-only edit must fail before repair');
  run(0, '--fix');
  const firstGeneration = surfaceVersion(manifest); // Reused to check all launch routes agree.
  assert.notEqual(firstGeneration, surfaceBefore);
  assert.equal(surfaceVersion(preview), firstGeneration);
  assert.match(read(preview), /&amp;mode=preview/);
  assert.equal(read(loader).split("'" + firstGeneration + "'").length, 3, 'both fallback paths refresh');
  assert.notEqual(cacheVersion(manifest), parentBefore, 'changed fallback refreshes the bootstrap URL');
  assert.equal(cacheVersion(manifest), cacheVersion(preview));
  const firstFallback = cacheVersion(fallbackPage); // Must change when the fallback embedded in HousePieces changes again.
  assert.equal(firstFallback, cacheVersion(manifest));
  assert.equal(loadedChildVersion(read(manifest).match(/"(js\/house-pieces\.js\?[^"]+)"/)[1]), firstGeneration);
  assert.equal(loadedChildVersion('js/house-pieces.js?v=' + firstFallback), firstGeneration);
  assert.equal(loadedChildVersion(null), firstGeneration);
  run(0);
  const repaired = git('diff').toString(); // Ensures a repeat fix makes zero writes.
  run(0, '--fix');
  assert.equal(git('diff').toString(), repaired);

  append(child, '// edited again against the same base\n');
  run(1);
  run(0, '--fix');
  assert.notEqual(surfaceVersion(manifest), firstGeneration, 'a second child edit needs a fresh URL too');
  assert.notEqual(cacheVersion(fallbackPage), firstFallback, 'the fallback-only route also receives a fresh URL again');

  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qam', 'repaired');
  const updatedGeneration = surfaceVersion(manifest); // Must survive unrelated bootstrap edits.
  const updatedParent = cacheVersion(manifest); // Must change even when the child generation stays put.
  append(loader, '\n// unrelated bootstrap edit\n');
  run(0, '--fix');
  assert.equal(surfaceVersion(manifest), updatedGeneration);
  assert.notEqual(cacheVersion(manifest), updatedParent);

  write(preview, read(preview).replace('surfaceUv=' + updatedGeneration, 'surfaceUv=outOfSync'));
  assert.match(run(1), /surfaceUv/);
  run(0, '--fix');
  assert.equal(surfaceVersion(preview), surfaceVersion(manifest));
  const added = 'docs/js/fixture-added.js'; // Proves the checker reads membership directly from the loader.
  write(added, 'window.fixtureAdded = true;\n');
  const loaderBeforeAddition = read(loader); // Used to exercise both adding and removing a group member.
  append(loader, "\nnaturalSurfaceScript('fixture-added.js');\n");
  assert.match(run(1), /surfaceUv/);
  run(0, '--fix');
  assert.notEqual(surfaceVersion(manifest), updatedGeneration);
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'added member');

  const generationWithAddition = surfaceVersion(manifest); // Removing a member must refresh the generation again.
  write(loader, loaderBeforeAddition.replaceAll(updatedGeneration, generationWithAddition));
  fs.unlinkSync(path.join(fixture, added));
  assert.match(run(1), /surfaceUv/);
  run(0, '--fix');
  assert.notEqual(surfaceVersion(manifest), generationWithAddition);
  console.log('Shared cache generation: child edits, repeated fallback refresh, membership changes and override drift passed.');
} finally {
  fs.rmSync(fixture, { recursive: true, force: true });
}
