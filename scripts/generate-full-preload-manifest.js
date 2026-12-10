#!/usr/bin/env node
// Rebuild the committed manifest from tracked gameplay assets after adding art/audio.
const fs = require('node:fs');
const {execFileSync} = require('node:child_process');
const paths = execFileSync('git',['ls-files','-z','docs/assets'],{encoding:'utf8'}).split('\0').filter(p=>/\.(?:png|jpe?g|webp|gif|svg|mp3|m4a|ogg|wav|flac|aac|glb|gltf|bin|ttf|otf|woff2?|json|mp4|webm)$/i.test(p));
const entries = paths.map(p=>[p.slice(5),fs.statSync(p).size]).sort((a,b)=>a[0].localeCompare(b[0],'en'));
fs.writeFileSync('docs/config/full-preload-manifest.json',JSON.stringify({schema:'hobunji-full-preload/v1',sourceAssetRef:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),entries})+'\n');
console.log('Full preload manifest:',entries.length,'assets');
