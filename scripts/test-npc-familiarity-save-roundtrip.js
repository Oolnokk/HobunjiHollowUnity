'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
// Real world store, social planner, and snapshot restore. A legacy browser
// record migrates only once, then every checkpoint owns the same relationship.
const owner='world';
const key='hobunjiNpcFamiliarity.v1:'+owner;
const pair=JSON.stringify(['a','b']);
const data=new Map([['hobunjiSaveMeta',JSON.stringify({characters:[],worlds:[{id:owner}]})],[key,JSON.stringify([[pair,2]])]]);
const localStorage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,String(v)),removeItem:k=>data.delete(k),key:i=>[...data.keys()][i],get length(){return data.size;}};
let full=true;
const window={localStorage,__hobunjiPlayerProfile:{worldId:owner},OffAreaNpcTick:{isFullDetail:()=>full}};
const ctx=vm.createContext({window,localStorage,console,performance});
for(const name of ['world-meta-store','npc-activity-planner','save-snapshot-core'])vm.runInContext(fs.readFileSync('docs/js/'+name+'.js','utf8'),ctx);
const planner=window.NpcActivityPlanner,store=window.WorldMetaStore,snapshot=window.HobunjiSaveSnapshot;
planner.init({findNpcWalker:id=>({rec:{id}})});
planner.restoreFamiliarity(owner);
assert.equal(planner.familiarityFor('a','b'),2);
assert.equal(data.has(key),false,'successful canonical migration removes the sidecar');
const old=snapshot.capture(), before=snapshot.fingerprint(old);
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
console.log('World familiarity migration, save fingerprint and rollback passed.');
