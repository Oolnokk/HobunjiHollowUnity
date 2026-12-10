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

function shouldPreload(path) {
  return path.startsWith('docs/assets/') &&
    /\.(?:png|jpe?g|webp|gif|svg|mp3|m4a|ogg|wav|flac|aac|glb|gltf|bin|ttf|otf|woff2?|json|mp4|webm)$/i.test(path) &&
    !Object.hasOwn(PRELOAD_EXCLUSIONS,path.slice(5));
}
function generate() {
  const paths = execFileSync('git',['ls-files','-z','docs/assets'],{encoding:'utf8'}).split('\0').filter(shouldPreload);
  const entries = paths.map(p=>[p.slice(5),fs.statSync(p).size]).sort((a,b)=>a[0].localeCompare(b[0],'en'));
  fs.writeFileSync('docs/config/full-preload-manifest.json',JSON.stringify({schema:'hobunji-full-preload/v1',sourceAssetRef:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),entries})+'\n');
  console.log('Full preload manifest:',entries.length,'assets');
}
if (require.main === module) generate();
module.exports = {shouldPreload, PRELOAD_EXCLUSIONS};
