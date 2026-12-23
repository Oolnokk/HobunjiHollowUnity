// Guards the cache-bust discipline this static site depends on.
//
// docs/ is served straight to browsers, and every script is loaded with a
// ?v=<token> query string so a changed file reaches returning players. Nothing
// enforced that the token actually moved when the file did, so a change could
// ship a fresh game.js against ~20 cached modules. This walks the real diff and
// fails when any changed module's referencing URL kept a baseline token.
//
// Usage:
//   node scripts/check-cache-busts.js [baseRef]         report stale tokens (default base: origin/main)
//   node scripts/check-cache-busts.js --fix [baseRef]   bump every stale token for you
//
// Compares the working tree against baseRef, so it is useful before committing.
//
// --fix rewrites each stale `<file>?v=<old>` reference (in docs/, and in
// scripts/test-*.js where a test pins that same shipped token, so it keeps
// passing; placeholder tokens in test fixtures are left untouched) to a fresh
// token, then repeats: a loader whose references were just rewritten has
// itself changed, so its own references get bumped on the next pass, all the
// way up to index.html. Run it once after editing, instead of hand-bumping.
'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const {
  freshToken, contentToken, REGISTERED_SCRIPT_PREFIX, isNavigationFreshClassicManifest,
} = require('./cache-bust-ownership-policy.js');

// `?v=live` marks a reference whose page adds its own per-load stamp (the enemy
// loadout editor). It is never stale and never rewritten.
const LIVE_TOKEN = 'live';

const args = process.argv.slice(2);
const fix = args.includes('--fix');
const baseRef = args.find(arg => !arg.startsWith('--')) || 'origin/main';

// Modules reachable only from the docs/tools/ editor pages, never from
// docs/index.html — a stale token there cannot affect a player, and their
// loader chain lives entirely inside the editor tooling.
const EDITOR_ONLY = new Set([
  'interior-environment-runtime.js',
  'interior-fire-void-runtime.js',
]);

function git(...gitArgs) {
  return execFileSync('git', gitArgs, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function listFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(full, out);
    else if (/\.(js|html)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Every way a script URL carries its token. Each pattern captures (prefix)(token)
// so a bump can swap the token without touching the rest of the match.
//   `foo.js?v=…` (but not `other-foo.js?v=…`)
//   `parserOrderedScript('foo.js', 'key', '…')` — js/sprite-recolor.js builds the
//   URL at runtime, so the literal `foo.js?v=` form never appears for those files.
function refPatterns(base) {
  const name = escapeRegExp(base);
  return [
    new RegExp(`((?<![A-Za-z0-9_.-])${name}\\?v=)([A-Za-z0-9_-]+)`, 'g'),
    new RegExp(`(parserOrderedScript\\(\\s*'${name}'\\s*,\\s*'[^']*'\\s*,\\s*')([A-Za-z0-9_-]+)(?=')`, 'g'),
  ];
}

// Duplicate editor filenames are independent modules. Resolve qualified and
// local paths for those names; retain the established loose matching for
// unique basenames and parser-fresh manifest exceptions.
function matchesTarget(sourceFile, text, offset, prefix, changedFile, sameNamePaths) {
  if (sameNamePaths.length <= 1) return true;
  const base = path.posix.basename(changedFile); // Filename captured by refPatterns.
  const before = text.slice(0, offset).match(/[A-Za-z0-9_./-]*$/)[0]; // Literal path prefix preceding the basename.
  const raw = prefix.startsWith('parserOrderedScript') ? base : before + base;
  const normalized = raw.replace(/^\/+/, '');
  if (normalized.startsWith('docs/')) return path.posix.normalize(normalized) === changedFile;
  if (raw.startsWith('/')) return path.posix.normalize('docs/' + normalized) === changedFile;
  const local = path.posix.normalize(path.posix.join(path.posix.dirname(sourceFile), raw));
  if (sameNamePaths.includes(local)) return local === changedFile;
  // Several editor pages use the game's docs-root base URL.
  const fromRoot = path.posix.normalize('docs/' + raw);
  return fromRoot === changedFile;
}

function naturalSurfaceMembers(loader) {
  return new Set(Array.from((loader || '').matchAll(/\bnaturalSurfaceScript\(\s*['"]([A-Za-z0-9_.-]+\.js)['"]\s*\)/g),
    match => 'docs/js/' + match[1]));
}

function findNaturalSurfaceGeneration(sources, baseline, byName) {
  // HousePieces authors the membership. Its query overrides and both fallback
  // paths are references to the same cache generation.
  const loader = 'docs/js/house-pieces.js'; // Resolves the children relative to itself.
  const urls = /((?<![A-Za-z0-9_.-])house-pieces\.js\?(?:[^"'<>?\s#]*?&(?:amp;)?)?surfaceUv=)([A-Za-z0-9_-]+)/dg; // Matches raw JS and HTML-escaped URLs.
  const defaults = /searchParams\.get\('surfaceUv'\)\s*\|\|\s*'([A-Za-z0-9_-]+)'\)\s*:\s*'([A-Za-z0-9_-]+)'/d; // Both branches of the shipped loader's fallback.
  const currentText = new Map(sources.map(({ file, text }) => [file, text])); // Source bytes for grouped members and URL owners.
  const members = naturalSurfaceMembers(currentText.get(loader)); // Includes untracked files added to the loader.
  if (!currentText.has(loader)) return { members, stale: null };

  const fallback = currentText.get(loader).match(defaults); // The two fallback token spans in the loader.
  if (!fallback) throw new Error(loader + ': cannot find the surfaceUv fallback tokens');
  const refs = [1, 2].map(index => ({ file: loader, token: fallback[index], start: fallback.indices[index][0] })); // Used for validation and exact-span repair.
  for (const { file, text } of sources) {
    if (!text.includes('surfaceUv=')) continue;
    for (const match of text.matchAll(urls)) {
      if (matchesTarget(file, text, match.index, match[1], loader, byName.get(path.basename(loader)))) {
        refs.push({ file, token: match[2], start: match.indices[2][0] });
      }
    }
  }

  const oldText = new Map(baseline.map(({ file, text }) => [file, text])); // Text at the cache-check baseline.
  const oldMembers = naturalSurfaceMembers(oldText.get(loader)); // Detect members removed from the loader as well as additions.
  const content = [...members].sort().map(file => {
    if (!currentText.has(file)) throw new Error(loader + ': missing surfaceUv member ' + file);
    return [file, currentText.get(file)];
  }); // Sorted names and exact content give the shared generation a stable identity.
  const changed = oldMembers.size !== members.size ||
    content.some(([file, text]) => !oldMembers.has(file) || oldText.get(file) !== text); // Ignore unrelated HousePieces edits.
  const oldFallback = oldText.get(loader)?.match(defaults); // Determines whether the bootstrap itself must refresh for fallback-only URLs.
  const loaderVersion = oldFallback && (oldFallback[1] !== fallback[1] || oldFallback[2] !== fallback[2])
    ? { file: loader, token: contentToken('house-', currentText.get(loader)) }
    : null; // A content-based bootstrap URL also refreshes after repeat edits against the same base.
  if (!changed && refs.every(({ token }) => token === fallback[1])) return { members, stale: null, loaderVersion };

  const token = contentToken('uv-', JSON.stringify(content)); // A second child edit against the same base still requires a new URL.
  const staleRefs = refs.filter(ref => ref.token !== token); // A partial refresh leaves at least one stale route.
  return { members, stale: staleRefs.length ? { token, staleRefs } : null, loaderVersion };
}

function bumpNaturalSurfaceGeneration({ token, staleRefs }) {
  // Apply edits back to front so earlier offsets survive changes in token length.
  for (const file of new Set(staleRefs.map(ref => ref.file))) {
    const edits = staleRefs.filter(ref => ref.file === file).sort((a, b) => b.start - a.start); // Token spans within this launcher or fallback.
    let text = fs.readFileSync(file, 'utf8'); // Rewritten once for all token spans in the file.
    for (const edit of edits) text = text.slice(0, edit.start) + token + text.slice(edit.start + edit.token.length);
    fs.writeFileSync(file, text);
  }
  console.log('  bumped natural-surface UV scripts -> surfaceUv=' + token);
}

function findStale() {
  // Compare actual baseline tokens: one updated reference or moving a stale
  // line must not conceal stale URLs in other loaders.
  const fields = git('diff', '--name-status', '--no-renames', '-z', baseRef, '--', 'docs').split('\0');
  const changes = new Map(); // Git paths always use slash separators.
  for (let i = 0; i + 1 < fields.length && fields[i]; i += 2) changes.set(fields[i + 1], fields[i][0]);
  for (const file of git('ls-files', '--others', '--exclude-standard', '-z', '--', 'docs').split('\0')) {
    if (file && !changes.has(file)) changes.set(file, 'A');
  }
  const changed = [...changes].filter(([file,status]) => status !== 'D' && file.endsWith('.js')).map(([file]) => file);
  const sources = listFiles('docs').map(file => ({ file: file.split(path.sep).join('/'), text: fs.readFileSync(file, 'utf8') }));
  // Reuse unchanged text and retrieve only modified/deleted baseline sources.
  const baseline = sources.filter(source => !changes.has(source.file));
  for (const [file,status] of changes) {
    if (status !== 'A' && /\.(js|html)$/.test(file)) baseline.push({file,text:git('show', baseRef + ':' + file)});
  }

  const byName = new Map(); // Current and baseline paths, including deleted files.
  for (const file of new Set([...sources, ...baseline].map(source => source.file))) {
    if (!file.endsWith('.js') || isNavigationFreshClassicManifest(file)) continue;
    const base = path.posix.basename(file);
    if (!byName.has(base)) byName.set(base, []);
    byName.get(base).push(file);
  }
  const naturalSurface = findNaturalSurfaceGeneration(sources, baseline, byName); // Inherited references that are invisible to the literal URL scan below.
  const stale = [];
  const unversioned = [];
  const freshManifests = []; // Report manifests whose per-navigation loader query already guarantees fresh script contents.
  for (const changedFile of changed) {
    if (isNavigationFreshClassicManifest(changedFile)) { freshManifests.push(changedFile); continue; } // Main-branch farm-buildings.js is a runtime child, not the freshly fetched manifest with the same basename.
    const base = path.basename(changedFile);
    if (EDITOR_ONLY.has(base)) continue;
    const patterns = refPatterns(base);
    const sameNamePaths = byName.get(base) || []; // Used by both the checker and the fixer.

    const refs = [];
    for (const { file, text } of sources) {
      for (const pattern of patterns) {
        for (const match of text.matchAll(pattern)) {
          if (matchesTarget(file,text,match.index,match[1],changedFile,sameNamePaths)) refs.push({ file, url: match[0], token: match[2] });
        }
      }
    }

    if (!refs.length) {
      if (!naturalSurface.members.has(changedFile)) unversioned.push(changedFile);
      continue;
    }
    const oldTokens = new Set(); // All tokens for this module at the baseline.
    for (const {file,text} of baseline) {
      for (const pattern of patterns) for (const match of text.matchAll(pattern)) {
        if (matchesTarget(file,text,match.index,match[1],changedFile,sameNamePaths)) oldTokens.add(match[2]);
      }
    }
    // A freshly registered script may have no old URLs in Git. Validate generated versions against its current bytes too.
    const registered = refs.some(ref => ref.token.startsWith(REGISTERED_SCRIPT_PREFIX)); // Keep content-based versions on subsequent fixes.
    const expectedToken = changedFile === naturalSurface.loaderVersion?.file ? naturalSurface.loaderVersion.token
      : registered ? contentToken(REGISTERED_SCRIPT_PREFIX, fs.readFileSync(changedFile)) : null;
    const staleRefs = refs.filter(ref => ref.token !== LIVE_TOKEN &&
      (expectedToken ? ref.token !== expectedToken : oldTokens.has(ref.token)));
    // The fixer retains all refs so every loader converges on one token.
    if (staleRefs.length) stale.push({ changedFile, refs, staleRefs, sameNamePaths, expectedToken });
  }
  return { changed, stale, unversioned, freshManifests, staleSurface: naturalSurface.stale };
}

function bump(stale) {
  const docsFiles = listFiles('docs');
  const testFiles = fs.readdirSync('scripts').filter(name => /^test-.*\.js$/.test(name)).map(name => path.join('scripts', name));
  for (const { changedFile, refs, sameNamePaths, expectedToken } of stale) {
    const base = path.basename(changedFile);
    const token = expectedToken || freshToken(changedFile);
    const patterns = refPatterns(base);
    // Tests are only rewritten where they pin a token docs/ actually ships, so
    // fixture URLs with placeholder tokens (e.g. `?v=test`) are left alone.
    const shippedTokens = new Set(refs.map(ref => ref.token));
    for (const file of docsFiles.concat(testFiles)) {
      const isTest = !file.startsWith('docs' + path.sep);
      const sourceFile = file.split(path.sep).join('/'); // Normalize Windows paths for the URL resolver.
      const text = fs.readFileSync(file, 'utf8');
      let next = text;
      for (const pattern of patterns) {
        next = next.replace(pattern, (match, prefix, oldToken, offset, fullText) =>
          oldToken === LIVE_TOKEN || (isTest && !shippedTokens.has(oldToken)) || !matchesTarget(sourceFile,fullText,offset,prefix,changedFile,sameNamePaths) ? match : `${prefix}${token}`);
      }
      if (next !== text) fs.writeFileSync(file, next);
    }
    console.log(`  bumped ${changedFile} -> ?v=${token}`);
  }
}

let result = findStale();
if (fix) {
  // Each pass can dirty loaders that were clean before; stop once nothing is stale.
  for (let pass = 0; (result.stale.length || result.staleSurface) && pass < 20; pass++) {
    // Repair fallbacks before hashing any ordinary loader URL in the next pass.
    if (result.staleSurface) bumpNaturalSurfaceGeneration(result.staleSurface);
    else bump(result.stale);
    result = findStale();
  }
}

const { changed, stale, unversioned, freshManifests, staleSurface } = result;

if (!changed.length && !staleSurface) {
  console.log('No changed docs/ scripts to check.');
  process.exit(0);
}

if (freshManifests.length) console.log(`\nFresh parser-time manifests: ${freshManifests.length} (loaded with ?load=<navigation time>; no module ?v= bump needed).`);

if (unversioned.length) {
  console.log(`\nNote: ${unversioned.length} changed file(s) have no versioned reference (loaded another way):`);
  for (const file of unversioned) console.log(`  ${file}`);
}

if (staleSurface) {
  console.error('\nFAIL: natural-surface UV scripts need a shared surfaceUv=' + staleSurface.token + ' generation.');
  for (const ref of new Set(staleSurface.staleRefs.map(r => r.file + ' -> surfaceUv=' + r.token))) console.error('      ' + ref);
}

if (stale.length) {
  console.error(`\nFAIL: ${stale.length} changed module(s) kept a stale cache-bust token.`);
  console.error('Returning players will run the cached old copy of these files.\n');
  for (const { changedFile, staleRefs } of stale) {
    console.error(`  ${changedFile}`);
    for (const ref of new Set(staleRefs.map(r => `${r.file} -> ${r.url}`))) console.error(`      ${ref}`);
  }
}
if (stale.length || staleSurface) {
  console.error('\nRun `node scripts/check-cache-busts.js --fix` to bump them (and every loader');
  console.error('up the chain) automatically, then commit the result.\n');
  process.exit(1);
}

console.log(`\nOK: all ${changed.length - unversioned.length - freshManifests.length} cache-versioned changed docs/ module(s) carry a bumped token.`);
