'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const workerSource = fs.readFileSync('docs/js/autosave-hash-worker.js', 'utf8');
const source = fs.readFileSync('docs/js/character-meta-save.js', 'utf8');
const plain = x => JSON.parse(JSON.stringify(x));
const base = { version: 1, customTopLevel: { keep: 'unchanged' }, characters: [
  { id: 'hero', art: 'abc'.repeat(10000), stable: [] }, { id: 'other', gear: ['keep'] },
], worlds: [{ id: 'farm', members: { hero: { inventory: {} } }, discovery: [1,2] }, { id: 'away', members: {} }] };
function fixture({ guarded = true } = {}) {
  let revision = 0; // Storage guard advances even for an identical write.
  let raw = JSON.stringify(base), writes = 0, fail = false, valid = true, gate = null, workerGate = null, quiet = null;
  const localStorage = { getItem: () => raw, setItem(_k, next) { if (fail) throw Error('quota'); writes++; revision++; raw = next; } };
  const runWorker = (baseline, records) => {
    let response; const self = { postMessage(value) { response = value; } };
    vm.runInNewContext(workerSource, { self });
    self.onmessage({ data: { id: 1, raw: baseline, records } });
    return response.merged;
  };
  const window = { HobunjiStorageQuota: { getSaveMetaRevision: () => guarded ? revision : undefined }, __hobunjiPlayerProfile: { characterId: 'hero', worldId: 'farm' },
    HobunjiAutosaveScheduler: { canMergeMetadata: () => true, wait: () => gate ? gate.promise : Promise.resolve(1),
      async mergeMetadata(baseline, records) { if (workerGate) { workerGate.begin(); await workerGate.promise; } return runWorker(baseline, records); } },
    setTimeout(fn) { quiet = fn; return 1; }, clearTimeout() {},
  };
  vm.runInNewContext(source, { window, localStorage, console, performance });
  const api = window.CharacterMetaSave;
  const member = { inventory: { ore: 1 }, toJSON() { return { inventory: this.inventory, authored: true }; } }; // JSON semantics must be preserved before crossing the worker boundary.
  const capture = meta => { meta.worlds.find(w => w.id === 'farm').members.hero = member; return meta; };
  const commit = () => api.commitMemberInBackground({ worldId: 'farm', capture, isCurrent: () => valid });
  const barrier = () => { let release, begin; const promise = new Promise(r => { release = r; }); const started = new Promise(r => { begin = r; }); return { promise, release, started, begin }; };
  const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
  return { settle, fireQuiet: () => quiet(), api, window, member, capture, commit, runWorker,
    raw: () => raw, writes: () => writes, fail: value => { fail = value; }, cancel: () => { valid = false; },
    change: fn => { const m = JSON.parse(raw); fn(m); raw = JSON.stringify(m); revision++; },
    pauseRead: () => (gate = barrier()), pauseWorker: () => (workerGate = barrier()) };
}
async function main() {
  const f = fixture();
  const live = [{ id: 'pet', xp: 3 }];
  f.api.stageMutation('stable', c => { c.stable = live; }, 'character');
  f.api.stageMutation('skill', (_c,m) => { m.worlds[1].members.hero = { xp: 12 }; }, { worldId:'away' });
  // Compare byte-for-byte with the exact canonical synchronous capture.
  const expected = JSON.parse(f.raw()); f.api.capturePending(expected); f.capture(expected);
  const expectedRaw = JSON.stringify(expected);
  assert.equal(await f.commit(), 'saved');
  assert.equal(f.raw(), expectedRaw, 'scope replacement matches the original full metadata serializer exactly');
  assert.equal(f.writes(), 1); assert.equal(f.api.hasPending(), false);
  assert.equal(f.api.diagnostics().backgroundCommits, 1);

  { const g = fixture(), hold = g.pauseRead(); const pending = g.commit(); g.change(m => { m.worlds[1].discovery = ['external']; }); hold.release();
    assert.equal(await pending, 'conflict'); assert.equal(g.writes(), 0); assert.deepEqual(JSON.parse(g.raw()).worlds[1].discovery, ['external']); }
  { const g = fixture(), hold = g.pauseWorker(); g.api.stageMutation('stable', c => { c.stable = [{xp:1}]; }, 'character');
    const pending = g.commit(); await hold.started;
    g.api.stageMutation('stable', c => { c.stable = [{xp:2}]; }, 'character'); g.member.inventory.ore = 2;
    hold.release(); assert.equal(await pending, 'saved'); assert.equal(JSON.parse(g.raw()).worlds[0].members.hero.inventory.ore, 1);
    assert.equal(JSON.parse(g.raw()).characters[0].stable[0].xp, 1); assert(g.api.hasPending(), 'newer staged mutation survives acknowledgment');
    assert.equal(g.api.flush(), true); assert.equal(JSON.parse(g.raw()).characters[0].stable[0].xp, 2); }
  { const g = fixture(), hold = g.pauseWorker(); g.api.stageMutation('stable', c => {c.stable=[{xp:2}];},'character');
    const pending=g.commit(); await hold.started;g.change(m => {m.worlds[1].newer=true;});hold.release();
    assert.equal(await pending,'conflict');assert.equal(g.writes(),0);assert(g.api.hasPending()); }
  { const g=fixture(),hold=g.pauseWorker();const pending=g.commit();await hold.started;g.cancel();hold.release();assert.equal(await pending,'cancelled');assert.equal(g.writes(),0); }
  { const g=fixture();g.api.stageMutation('arbitrary',(_c,m)=>{m.customTopLevel.extra=1;});assert.equal(await g.commit(),'fallback');assert.equal(g.writes(),0);assert(g.api.hasPending());assert(g.api.flush());assert.equal(JSON.parse(g.raw()).customTopLevel.extra,1); }
  { const g=fixture();g.api.stageMutation('stable',c=>{c.stable=[{xp:4}];},'character');g.fail(true);assert.equal(await g.commit(),'write-failed');assert(g.api.hasPending());g.fail(false);assert.equal(await g.commit(),'saved');assert.equal(JSON.parse(g.raw()).characters[0].stable[0].xp,4); }
  // A write/revert cannot authorize an older worker result just because raw bytes match.
  { const g=fixture(),hold=g.pauseRead(),original=g.raw();const pending=g.commit();
    g.change(m=>{m.customTopLevel.temporary=true;});g.change(m=>{delete m.customTopLevel.temporary;});
    assert.equal(g.raw(),original);hold.release();assert.equal(await pending,'conflict');assert.equal(g.writes(),0); }
  { const g=fixture(),hold=g.pauseWorker(),original=g.raw();const pending=g.commit();await hold.started;
    g.change(m=>{m.customTopLevel.temporary=true;});g.change(m=>{delete m.customTopLevel.temporary;});
    assert.equal(g.raw(),original);hold.release();assert.equal(await pending,'conflict');assert.equal(g.writes(),0); }
  { const g=fixture({guarded:false}),hold=g.pauseWorker(),original=g.raw();const pending=g.commit();await hold.started;
    assert(g.api.update(()=>{}));assert.equal(g.raw(),original);hold.release();assert.equal(await pending,'conflict');assert.equal(g.writes(),1,'unguarded canonical same-byte write wins'); }
  { const g=fixture();g.api.stageMutation('legacy',()=>{});let captures=0;
    assert.equal(await g.api.commitMemberInBackground({worldId:'farm',capture(meta){captures++;return meta;},isCurrent:()=>true}),'fallback');
    assert.equal(captures,0,'unknown scope does not perform a speculative live capture before the synchronous fallback'); }
  { const g=fixture();const duplicate={id:'farm',raw:JSON.stringify(base.worlds[0])};
    assert.equal(g.runWorker(g.raw(),{characters:[],worlds:[duplicate,duplicate]}),null,'duplicate requested replacement rejected'); }
  { const g=fixture();assert.equal(g.runWorker(g.raw(),{characters:[{id:'missing',raw:'{"id":"missing"}'}],worlds:[]}),null,'missing record cannot authorize replacement'); }
  // Queued progression (combat XP, held tool) uses the same worker path from its quiet timer.
  { const g=fixture();g.api.schedule({activeTool:'ranged'});g.api.stageMutation('skill',(_c,m)=>{m.worlds[1].members.hero={xp:5};},{worldId:'away'});
    const expected=JSON.parse(g.raw());g.api.capturePending(expected);g.fireQuiet();await g.settle();
    assert.equal(g.raw(),JSON.stringify(expected),'background progression matches the canonical serializer');assert.equal(g.writes(),1);
    assert.equal(g.api.hasPending(),false);assert.equal(g.api.diagnostics().backgroundCommits,1); }
  { const g=fixture(),hold=g.pauseWorker();g.api.schedule({activeTool:'ranged'});g.fireQuiet();await hold.started;
    g.api.schedule({activeTool:'weapon'});hold.release();await g.settle();assert.equal(JSON.parse(g.raw()).characters[0].activeTool,'ranged');
    assert(g.api.hasPending(),'a newer swap stays pending');g.fireQuiet();await g.settle();assert.equal(JSON.parse(g.raw()).characters[0].activeTool,'weapon'); }
  { const g=fixture(),hold=g.pauseWorker();g.api.schedule({activeTool:'ranged'});g.fireQuiet();await hold.started;
    assert(g.api.flush(),'page exit saves at once mid-flight');hold.release();await g.settle();assert.equal(g.writes(),1,'the overtaken worker result is dropped');assert.equal(g.api.hasPending(),false); }
  { const g=fixture(),hold=g.pauseWorker();g.api.schedule({activeTool:'ranged'});const member=g.commit();await hold.started;g.fireQuiet();
    hold.release();assert.equal(await member,'saved');await g.settle();assert.equal(g.writes(),1,'a member save already covers the waiting progression');assert.equal(g.api.diagnostics().backgroundFallbacks,0); }
  { const g=fixture(),hold=g.pauseWorker();g.api.schedule({activeTool:'ranged'});g.fireQuiet();await hold.started;const member=g.commit();
    hold.release();assert.equal(await member,'saved','a member save waits its turn');const m=JSON.parse(g.raw());assert.equal(m.characters[0].activeTool,'ranged');assert.equal(m.worlds[0].members.hero.inventory.ore,1); }
  { const g=fixture(),hold=g.pauseWorker();g.api.schedule({activeTool:'ranged'});g.fireQuiet();await hold.started;
    g.window.HobunjiSessionPersistenceStartupGuard={exitFlushSuppressed:()=>'recovery-restore'};hold.release();await g.settle();assert.equal(g.writes(),0,'a recovery restore cancels the queued write'); }
  { const g=fixture();g.api.schedule({activeTool:'ranged'});g.fail(true);g.fireQuiet();await g.settle();assert(g.api.hasPending());g.fail(false);assert(g.api.flush());assert.equal(JSON.parse(g.raw()).characters[0].activeTool,'ranged'); }
  { const g=fixture();g.window.HobunjiAutosaveScheduler.mergeMetadata=async()=>null;g.api.schedule({activeTool:'ranged'});g.fireQuiet();await g.settle();
    assert.equal(JSON.parse(g.raw()).characters[0].activeTool,'ranged','a failed worker falls back to the synchronous save'); }
  console.log('background member save: exact JSON parity, newer receipts, conflicts, owner cancellation and quota retry passed');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
