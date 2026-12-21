'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
// Real world store, social planner, and snapshot restore. A legacy browser
// record migrates only once, then every checkpoint owns the same relationship.
const owner='world';
const key='hobunjiNpcFamiliarity.v1:'+owner;
const pair=JSON.stringify(['a','b']);
const inactive='other-world', inactiveKey='hobunjiNpcFamiliarity.v1:'+inactive;
const data=new Map([['hobunjiSaveMeta',JSON.stringify({characters:[],worlds:[{id:owner},{id:inactive}]})],[key,JSON.stringify([[pair,2]])],[inactiveKey,JSON.stringify([[pair,5]])]]);
const localStorage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,String(v)),removeItem:k=>data.delete(k),key:i=>[...data.keys()][i],get length(){return data.size;}};
let full=true;
const window={localStorage,__hobunjiPlayerProfile:{worldId:owner},OffAreaNpcTick:{isFullDetail:()=>full}};
const ctx=vm.createContext({window,localStorage,console,performance});
for(const name of ['world-meta-store','npc-activity-planner','save-snapshot-core'])vm.runInContext(fs.readFileSync('docs/js/'+name+'.js','utf8'),ctx);
const planner=window.NpcActivityPlanner,store=window.WorldMetaStore,snapshot=window.HobunjiSaveSnapshot;
planner.init({findNpcWalker:id=>({rec:{id}})});
const startup=snapshot.capture({includeBrowserBaseline:true});
assert.equal(startup.meta.worlds[1].npcFamiliarity[0][1],5,'a portable save includes legacy familiarity even before the other world has been opened');
assert.equal(data.get(inactiveKey),JSON.stringify([[pair,5]]),'capture alone never consumes a legacy receipt');
assert.deepEqual(Array.from(startup.browserBaselineParts),Array.from(snapshot.browserCacheParts()));
data.set(inactiveKey,JSON.stringify([[pair,6]]));
assert.notDeepEqual(Array.from(startup.browserBaselineParts),Array.from(snapshot.browserCacheParts()),'a legacy-only edit invalidates a pinned browser mirror');
data.set(inactiveKey,JSON.stringify([[pair,5]]));
planner.restoreFamiliarity(owner);
assert.equal(planner.familiarityFor('a','b'),2);
assert.equal(data.has(key),false,'successful canonical migration removes the sidecar');
const old=snapshot.capture(), before=snapshot.fingerprint(old);
snapshot.apply(old,{folderBacked:true});
assert.equal(data.has(inactiveKey),false,'the durable mirror consumes the migrated sidecar');
assert.equal(store.loadNpcFamiliarity(inactive)[0][1],5,'the unopened world retains its migrated familiarity');
data.set(inactiveKey,JSON.stringify([[pair,8]]));
assert.equal(snapshot.capture().meta.worlds[1].npcFamiliarity[0][1],5,'an existing canonical field wins over stale legacy history');
planner.recordEncounter('a','b');
full=false;planner.recordEncounter('a','b');full=true;
assert.equal(planner.familiarityFor('a','b'),3,'only observed completion changes the ledger');
assert(store.saveCalendar(owner,{day:1,time01:.5},world=>planner.captureFamiliarity(world)));
const next=snapshot.capture();
assert.equal(next.meta.worlds[0].npcFamiliarity[0][1],3);
assert.notEqual(snapshot.fingerprint(next),before);
data.set(key,JSON.stringify([[pair,8]])); // Legacy future progress must never leak into a restored snapshot.
snapshot.apply(old);
planner.restoreFamiliarity(owner);
assert.equal(planner.familiarityFor('a','b'),2);
assert.equal(data.has(key),false);
assert.equal(snapshot.fingerprint(snapshot.capture()),before);
// A quota-staged metadata write is not durable yet; do not delete the old
// browser-only history until a successful folder checkpoint can replace it.
const staged='staged', stagedKey='hobunjiNpcFamiliarity.v1:'+staged;
data.set('hobunjiSaveMeta',JSON.stringify({characters:[],worlds:[{id:staged}]}));
data.set(stagedKey,JSON.stringify([[pair,4]]));
window.HobunjiStorageQuota={hasStagedValues:()=>true};
assert.equal(store.loadNpcFamiliarity(staged)[0][1],4);
assert.equal(data.has(stagedKey),true,'migration into transient quota staging must leave the durable receipt intact');
assert.equal(store.loadNpcFamiliarity(staged)[0][1],4);
assert.equal(data.has(stagedKey),true,'rereading staged canonical data must not consume the sidecar either');
console.log('World familiarity migration, unopened-world snapshots, staged durability and rollback passed.');
