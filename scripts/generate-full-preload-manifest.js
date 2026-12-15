#!/usr/bin/env node
// Rebuild the startup inventory from tracked gameplay assets, not editor-only exports.
const fs = require('node:fs');
const {execFileSync} = require('node:child_process');

// Keep reviewed editor references, superseded originals, and exporter metadata out of startup.
// The assets remain in the repository for tools and authoring. New uncertain assets should be
// audited against runtime registries; a repository picker entry is not evidence of gameplay use.
const PRELOAD_EXCLUSIONS = Object.freeze({
  "assets/index.json": "Editor repository picker, not runtime inventory.",
  "assets/models/HighlandHouse_medium.glb": "Editor catalog only; unused building prototype.",
  "assets/models/export-stacks-seed-001.glb": "Editor catalog only; wall prototype.",
  "assets/models/tree_crowned_pine.glb": "Legacy editor tree; runtime tree library uses models/trees/ variants.",
  "assets/models/statue_harlyao_1.glb": "No gameplay reference found; authored statue uses furniture data.",
  "assets/models/furniture/basicbed_single_original_reference.glb": "Comparison-only original bed.",
  "assets/models/furniture/basicbed_single_original_reference_optimized60.glb": "Variant of comparison-only bed.",
  "assets/models/furniture/data/basicbed_single_original_reference.json": "Comparison-only authoring data.",
  "assets/models/trees/lod-decimation.json": "Exporter report, not runtime tree registry.",
  "assets/audio/sfx/bgs/bgs_nightbugs1.wav": "Unreferenced original; live biome plays Ogg.",
  "assets/audio/sfx/bgs/bgs_river.mp3": "Unreferenced original; live biome plays Ogg."
});

// Only reviewed legacy families are candidates for automatic removal. Do not
// infer that arbitrary unreferenced sprites or models are unused: runtime
// procedural names, save data, quality variants and authored pools may use them.
const LEGACY_CUE = /^assets\/audio\/music\/cues\/(?:farm\+town\/(?:tdc[1-9]_nosilence|tnc[1-8])\.ogg|northern_cliffs\/cc[1-9]\.ogg)$/;
const EDITOR_STRUCTURE = /^assets\/models\/recipes\/structures\/(?:rooflesschurch|windowedsteeplechurch)\.json$/;
const CUE_REGISTRY = 'assets/audio/music/cues/index.json'; // Same authority as Music.loadAudioCueIndexes.
const posix = require('node:path').posix;

function readCueAssets(readJson) {
  const registry = readJson(CUE_REGISTRY);
  if (!Array.isArray(registry.indexes) || !registry.indexes.length) throw Error('Invalid live cue registry');
  const live = new Set([CUE_REGISTRY]); // Registry, its child indexes, and their actual media URLs.
  for (const entry of registry.indexes) {
    if (typeof entry?.file !== 'string' || !entry.file.startsWith('assets/audio/music/cues/')) throw Error('Invalid cue index path');
    const index = readJson(entry.file);
    if (!Array.isArray(index.ambient_cues)) throw Error('Invalid live cue index: ' + entry.file);
    live.add(entry.file);
    for (const cue of index.ambient_cues) {
      if (typeof cue?.file !== 'string' || !cue.file) throw Error('Invalid live cue filename: ' + entry.file);
      live.add(posix.join(posix.dirname(entry.file), cue.file));
    }
  }
  return live;
}

function isReviewedCandidate(asset) {
  return LEGACY_CUE.test(asset) || EDITOR_STRUCTURE.test(asset);
}

function buildUsagePolicy(paths, readJson, hasRuntimeReference) {
  const liveCues = readCueAssets(readJson);
  const retained = new Set(); // Reviewed candidates restored by current gameplay usage.
  const excluded = new Map(); // Reasons are reported by the offline generator, not in the gameplay hot path.
  for (const path of paths) {
    if (!path.startsWith('docs/assets/')) continue;
    const asset = path.slice(5);
    if (!isReviewedCandidate(asset)) continue;
    if (liveCues.has(asset) || hasRuntimeReference(asset)) { retained.add(asset); continue; }
    excluded.set(asset, LEGACY_CUE.test(asset) ? 'Retired ambient cue absent from live registry and direct runtime references.' : 'Editor structure sample without direct runtime references.');
  }
  return {liveCues, retained, excluded};
}

function trackedAssets() {
  return execFileSync('git',['ls-files','-z','docs/assets'],{encoding:'utf8'}).split('\0').filter(Boolean);
}

function hasAssetReference(source, asset) {
  const name = posix.basename(asset); // Full basename covers relative and absolute URLs.
  const stem = posix.basename(asset, posix.extname(asset));
  return source.includes(name) || ["'", '"', '`'].some(q=>source.includes(q+stem+q)); // Exact identifiers, not incidental hash fragments like cc1.
}

function repositoryUsagePolicy(paths) {
  // Scan gameplay sources/configuration, not editor pickers, tests, or the
  // generated preload manifest itself. Basenames also catch relative URLs.
  const candidates = paths.map(p=>p.slice(5)).filter(isReviewedCandidate);
  const referenced = new Set(); // Conservative: a literal filename or exact identifier retains it.
  const files = execFileSync('git',['ls-files','-z','docs/game.js','docs/index.html','docs/js','docs/config'],{encoding:'utf8'}).split('\0');
  for (const file of files) {
    if (!/\.(?:js|mjs|json|html)$/i.test(file) || file === 'docs/config/full-preload-manifest.json') continue;
    const source = fs.readFileSync(file,'utf8');
    for (const asset of candidates) if (!referenced.has(asset) && hasAssetReference(source,asset)) referenced.add(asset);
  }
  return buildUsagePolicy(paths, asset=>JSON.parse(fs.readFileSync('docs/'+asset,'utf8')), asset=>referenced.has(asset));
}

function shouldPreload(path, policy) {
  return path.startsWith('docs/assets/') &&
    /\.(?:png|jpe?g|webp|gif|svg|mp3|m4a|ogg|wav|flac|aac|glb|gltf|bin|ttf|otf|woff2?|json|mp4|webm)$/i.test(path) &&
    !Object.hasOwn(PRELOAD_EXCLUSIONS,path.slice(5)) &&
    !policy?.excluded.has(path.slice(5));
}
function generate() {
  const paths = trackedAssets();
  const policy = repositoryUsagePolicy(paths);
  const entries = paths.filter(p=>shouldPreload(p,policy)).map(p=>[p.slice(5),fs.statSync(p).size]).sort((a,b)=>a[0].localeCompare(b[0],'en'));
  for (const asset of policy.liveCues) if (!entries.some(([path])=>path===asset)) throw Error('Live cue missing from preload: '+asset);
  fs.writeFileSync('docs/config/full-preload-manifest.json',JSON.stringify({schema:'hobunji-full-preload/v1',sourceAssetRef:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),entries})+'\n');
  for (const [asset,reason] of policy.excluded) console.log('Excluded:',asset,'—',reason);
  console.log('Full preload manifest:',entries.length,'assets');
}
if (require.main === module) generate();
module.exports = {shouldPreload, PRELOAD_EXCLUSIONS, buildUsagePolicy, repositoryUsagePolicy, trackedAssets, hasAssetReference};
