'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('docs/onboarding-core.js', 'utf8');
const functions = source.slice(source.indexOf('  function inspectSaveSelection('), source.indexOf('  function saveSaveMeta('));
let raw, calls = [], archive, failArchive = false, failDisconnect = false;
const localStorage = { getItem(key) { return key === 'hobunjiSaveMeta' ? raw : null; }, setItem(key,value) { calls.push('write'); raw = value; }, length: 0 };
const context = { localStorage, SAVE_META_KEY:'hobunjiSaveMeta', STORAGE_KEY:'hobunjiPlayerProfile',
  makeSaveMeta:()=>({version:1,characters:[],worlds:[]}), window: {
    HobunjiSaveCheckpoints:{ async archiveDamagedBrowserSave(value){calls.push('archive');archive=value;if(failArchive)throw Error('no archive');}},
    LocalSaveFolder:{getStatus:()=>({state:'ready',folderName:'Farm',autoSyncArmed:true}),async forget(){calls.push('disconnect');return failDisconnect?{state:'ready'}:{state:'not-configured'};}},
    HobunjiStorageQuota:{requireBrowserPersistence(fn){calls.push('durable');return fn();}},
  }};
const {inspectSaveSelection, isolateDamagedSaveSelection}=vm.runInNewContext(functions+'\n({inspectSaveSelection,isolateDamagedSaveSelection})',context);
const plain = v => JSON.parse(JSON.stringify(v));
const fixture = { version:1, extra:'preserved', characters:[{id:'good',nickname:'Healthy'},null,{id:'dup'},{id:'dup'},{id:'bad',stable:{}}], worlds:[{id:'good-world',ownerCharacterId:'good'},{id:'bad-world',livestock:[null]},{id:'layout',ownerCharacterId:'good'}] };
async function main(){
  assert.equal(inspectSaveSelection(null).damaged.length,0);
  assert.equal(inspectSaveSelection('{').rootInvalid,true);
  assert.equal(inspectSaveSelection('null').rootInvalid,true);
  assert.equal(inspectSaveSelection('{"characters":{},"worlds":[]}').rootInvalid,true);
  raw=JSON.stringify(fixture);
  const original=raw;
  const report=inspectSaveSelection(raw,id=>id==='layout'?'not JSON':null);
  assert.deepEqual(plain(report.meta.characters.map(c=>c.id)),['good']);
  assert.deepEqual(plain(report.meta.worlds.map(w=>w.id)),['good-world']);
  assert.equal(report.damaged.length,6);
  assert.equal(raw,original);
  assert.deepEqual(calls,[]);
  failArchive=true;
  await assert.rejects(isolateDamagedSaveSelection(report),/no archive/);
  assert.equal(raw,original);assert.deepEqual(calls,['archive']);
  failArchive=false;failDisconnect=true;calls=[];
  await assert.rejects(isolateDamagedSaveSelection(report),/still connected/);
  assert.equal(raw,original);assert.deepEqual(calls,['archive','disconnect']);
  failDisconnect=false;calls=[];
  await isolateDamagedSaveSelection(report);
  assert.deepEqual(calls,['archive','disconnect','durable','write']);
  assert.equal(archive.metaRaw,original);
  assert.equal(JSON.parse(raw).extra,'preserved');
  assert.deepEqual(JSON.parse(raw).characters,[fixture.characters[0]]);
  assert.deepEqual(JSON.parse(raw).worlds,[fixture.worlds[0]]);
  await assert.rejects(isolateDamagedSaveSelection(report),/changed/);
  console.log('Damaged save isolation: read-only inspection, archive-first commit, disconnect, and failure guards passed.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
