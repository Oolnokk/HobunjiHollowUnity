const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('docs/game.js', 'utf8');
const start = source.indexOf('      function startSceneTransition(');
const end = source.indexOf('      // ── Enter / exit the interior', start);
assert.ok(start >= 0 && end > start);

async function run() {
  const events = []; // Record transition ownership and ordering without a renderer.
  let generation = 0;
  let covered = false;
  const context = vm.createContext({
    window: {
      LoadingScreenRuntime: {
        show() { generation++; covered = true; return Promise.resolve(); },
        coversWorld() { return covered; },
        getDebug() { return { generation }; },
        hide() { covered = false; events.push('hide:' + generation); },
      },
      DoorstepVisits: { onAreaTransition(a,b) { events.push('exit:' + a + ':' + b); } },
      HobunjiSaveCheckpoints: { saveMapChange({fromArea,toArea}) { events.push('save:' + fromArea + ':' + toArea); } },
    },
    events,
    debugLog: (message) => events.push('error:' + message),
    _isBuildingArea: area => area.startsWith('map_i_'),
    _buildingScenes: new Map(),
    _dirtyZoneScenes: new Set(), // Resident travel must still reload dirty destinations.
  });
  vm.runInContext(`
    let sceneTransAlpha=0, sceneTransDir=0, sceneTransCb=null, sceneTransFromArea=null, currentArea='farm';
    let npcAreaLoaderGeneration=null, sceneTransEpoch=0, sceneTransPending=false, sceneTransCatchupDone=false;
    let resolveTravel; // Test-controlled asynchronous travel completion.
    function reconcileNpcAreaSchedules(isCovered) { events.push('place:' + isCovered + ':' + currentArea); }
    function catchNpcsOnPlayerAreaTransition(a,b) { events.push('catch:' + a + ':' + b); }
    ${source.slice(start,end)}
    startSceneTransition(() => new Promise(resolve => { resolveTravel=resolve; }));
    updateSceneTransition(1);
    updateSceneTransition(1);
  `, context);
  assert.equal(covered, true);
  assert.equal(vm.runInContext('sceneTransPending', context), true);
  assert.deepEqual(events, []);
  vm.runInContext("currentArea='map_i_inn'; _buildingScenes.set(currentArea,null); resolveTravel();",context);
  await new Promise(resolve => setImmediate(resolve));
  vm.runInContext('updateSceneTransition(1)',context);
  assert.equal(covered,true);
  assert.deepEqual(events,['exit:farm:map_i_inn']);
  vm.runInContext("_buildingScenes.set(currentArea,{}); updateSceneTransition(1); updateSceneTransition(1);",context);
  assert.deepEqual(events,['exit:farm:map_i_inn','place:true:map_i_inn','catch:farm:map_i_inn','hide:1','save:farm:map_i_inn']);
  assert.equal(covered,false);

  // A nested transition owns the reveal, not a previously unresolved callback.
  events.length=0;
  vm.runInContext(`
    startSceneTransition(() => new Promise(resolve => { resolveTravel=resolve; }));
    updateSceneTransition(1);
    startSceneTransition(() => { currentArea='town'; });
    resolveTravel();
  `,context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(covered,true);
  assert.deepEqual(events,[]);
  vm.runInContext('updateSceneTransition(1); updateSceneTransition(1);',context);
  assert.deepEqual(events,['exit:map_i_inn:town','place:true:town','catch:map_i_inn:town','hide:2','save:map_i_inn:town']);
  assert.equal(covered,false);
  // Prepared, clean wilderness travel keeps the normal scene fade and checkpoint,
  // but must not open another expensive loading screen.
  events.length=0;
  context.window.WildernessChunks={isFullyResident:area=>area==='map_a'};
  vm.runInContext("startSceneTransition(()=>{currentArea='map_a';},{preparedDestination:'map_a'}); updateSceneTransition(1); updateSceneTransition(1);",context);
  assert.equal(covered,false);
  assert.equal(generation,2,'clean resident travel skips the extra loader');
  assert.deepEqual(events,['exit:town:map_a','place:true:map_a','catch:town:map_a','save:town:map_a']);
  context._dirtyZoneScenes.add('map_a');
  vm.runInContext("startSceneTransition(()=>{}, {preparedDestination:'map_a'});",context);
  assert.equal(covered,true,'dirty resident destination still opens the loader');
  console.log('Async NPC placement transition ownership passed');
}
run().catch(error => { console.error(error); process.exitCode=1; });
