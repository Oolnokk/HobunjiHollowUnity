'use strict';

// Camp reinforcements: replacements are bounded by the camp's reserve even while the
// (async) avatar build is in flight, flasker counts follow one per four regular bandits,
// and refills keep the staged mix.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

let nextId = 1;
let builds = 0;
const hostileObjects = new Set();
const window = {
  BanditCombat: {
    makeEntity: async (cfg, rank, tier, x, y, options) => { builds++; await new Promise(resolve => setTimeout(resolve, 20)); return { id: 'b' + nextId++, rank, health: 10, name: rank, ...(options?.extra || {}) }; }, // Real entities carry banditCampInstanceId from options.extra.
  },
  __farmLog() {},
};
const context = vm.createContext({ window, document: { getElementById: () => null }, fetch: () => new Promise(() => {}), performance, console, Math, Number, Object, Array, Map, Set, Promise, setTimeout, String, JSON });
window.WildernessPlacementRules = require('../docs/js/wilderness-placement-rules.js');
vm.runInContext(fs.readFileSync('docs/js/bandit-camps.js', 'utf8'), context, { filename: 'bandit-camps.js' });
const hydra = window.BanditCamps._simpleHydra;

let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
window.BanditCamps.init({ rnd, TILE: 64, getCurrentArea: () => 'zone_a', isZoneArea: () => true, hostileObjects, debugLog() {} });

// Composition: one Flasker per four grunts.
for (const [grunts, flaskers] of [[3, 0], [4, 1], [6, 1], [8, 2], [12, 3]]) {
  assert.equal(hydra.flaskerCountForGrunts({ regularBanditsPerFlasker: 4 }, grunts), flaskers, `${grunts} grunts -> ${flaskers} flasker(s)`);
}

function makeRec(reserve) {
  return {
    zoneId: 'zone_a', instance: { id: 'camp1' }, cfg: {}, gangIds: new Set(), props: [], homeX: 0, homeY: 0,
    reserveByRank: { grunt: 0, flasker: 0, lieutenant: 0, captain: 0, ...reserve },
    activeRanksById: new Map(), reinforcementPending: false, reinforcementSpawnInFlight: false, reinforcementTimer: 0,
    captainSpawned: false, captainSpawnInFlight: false, beastmastersSpawned: 0,
  };
}

(async () => {
  // Weighted refill follows the reserve mix and never offers an empty rank.
  const counts = { grunt: 0, flasker: 0, lieutenant: 0 };
  for (let i = 0; i < 4000; i++) counts[hydra.rankFor(makeRec({ grunt: 6, flasker: 1, lieutenant: 1 }))]++;
  assert.ok(counts.grunt > counts.flasker * 3, `grunts dominate refills (${JSON.stringify(counts)})`);
  assert.equal(hydra.rankFor(makeRec({})), null);

  // One death queues one replacement; update() is called every frame while the build is awaited.
  const rec = makeRec({ grunt: 5, flasker: 1 });
  const dead = { id: 'dead1', health: 0 };
  rec.activeRanksById.set(dead.id, 'grunt');
  hydra.campInstances.set('zone_a', [rec]);
  const frames = [];
  for (let i = 0; i < 400; i++) { frames.push(hydra.update(0.1)); await new Promise(resolve => setTimeout(resolve, 1)); }
  await Promise.all(frames);
  assert.equal(builds, 1, `a single death produced one replacement, not ${builds}`);
  assert.equal(rec.reserveByRank.grunt + rec.reserveByRank.flasker, 5, 'exactly one reserve slot was spent');
  assert.equal(rec.reinforcementSpawnInFlight, false);

  // The four rotated openings share the hunting-tent convention. Only the
  // staged actor can walk outward through its own doorway, never back in.
  const api = window.BanditCamps;
  // Execute the native game entry check against actual marked tent grid tiles.
  const game = fs.readFileSync('docs/game.js','utf8');
  const start = game.indexOf('      function creatureCanEnterTile(');
  const end = game.indexOf('      function isWaterSurfaceAt(',start);
  assert(start>=0 && end>start);
  const grid=Array.from({length:24},()=>Array.from({length:24},()=>({type:'grass',height:1})));
  window.GridTileAccessors={getActiveCols:()=>24,getActiveRows:()=>24,getActiveMinCol:()=>0,
    getActiveGrid:()=>grid,isTownBuildingCollisionTile:()=>false};
  window.WorldCollision={blocksBox:()=>false};
  const enter=vm.runInNewContext(game.slice(start,end)+'\ncreatureCanEnterTile',
    {window,TILE:64,currentArea:'zone_a',_isZoneArea:()=>true,isSolid:t=>t==='rock',
      furnitureOnlyBlocksMovementAt:()=>false,TileType:{RAMP:'ramp'},tileSurfaceYInArea:t=>t.height});
  for (const rot of [0,90,180,270]) {
    const rec = makeRec({ grunt: 1 });
    const turned = rot === 90 || rot === 270;
    const tent = { id:'tent-'+rot, type:'tent', x:5, y:5, w:turned?3:2, h:turned?2:3, rot };
    rec.props.push(tent);
    const tiles=grid.map(row=>row.map(()=>({height:1,occupiedBy:rec.instance.id})));
    for(let r=tent.y;r<tent.y+tent.h;r++)for(let q=tent.x;q<tent.x+tent.w;q++){
      tiles[r][q].occupiedBy=tent.id;grid[r][q]._banditTentCollisionId=tent.id;
    }
    hydra.zoneViews.set(rec.zoneId,{tiles});
    const c = await hydra.spawnBandit(rec,'grunt');
    const p = c._banditTentExit;
    assert(p,'ordinary reinforcement starts inside its tent with an exit route');
    assert.deepEqual([p.dx,p.dy], [[0,1],[1,0],[0,-1],[-1,0]][rot/90]);
    Object.assign(c,{isBandit:true,areaId:rec.zoneId,x:p.startX,y:p.startY,def:{moveSpeed:64}});
    const can = (x,y,id=tent.id,actor=c) => api.allowsTentExitStep(actor,rec.zoneId,id,x,y,c.x,c.y,.25);
    assert(can(c.x+p.dx*8,c.y+p.dy*8),'own forward step passes');
    assert(!can(c.x-p.dx*8,c.y-p.dy*8),'backward step fails');
    assert(!can(c.x+p.dy*50,c.y-p.dx*50),'canvas side fails');
    assert(!can(c.x+p.dx*8,c.y+p.dy*8,'other-tent'),'other tent fails');
    assert(!can(c.x+p.dx*8,c.y+p.dy*8,tent.id,{...c,isBandit:false}),'non-bandit fails');
    assert(!can(c.x+p.dx*8,c.y+p.dy*8,tent.id,{...c,banditCampInstanceId:'other-camp'}),'other camp fails');
    assert(!can(c.x+p.dx*8,c.y+p.dy*8,tent.id,{...c,areaId:'other-zone'}),'other area fails');
    const outsider={...c,_banditTentExit:undefined,visualModelWidth:1,
      x:p.startX+p.dx*(p.edge+64*.6),y:p.startY+p.dy*(p.edge+64*.6)};
    assert(!enter(outsider.def,p.startX+p.dx*(p.edge+8),p.startY+p.dy*(p.edge+8),
      outsider.x,outsider.y,outsider),'body overlap from outside blocks before its center enters');
    for (let i=0;i<40 && c._banditTentExit;i++) {
      api.advanceTentExit(c,.1,(actor,x,y,speed,dt)=>{
        const d=Math.hypot(x-actor.x,y-actor.y);
        const step=Math.min(d,speed*dt);
        const nx=actor.x+(x-actor.x)/d*step, ny=actor.y+(y-actor.y)/d*step;
        assert(enter(actor.def,nx,ny,actor.x,actor.y,actor),'native body collision permits every outward step');
        actor.x=nx;actor.y=ny;return true;
      });
    }
    assert(!c._banditTentExit,'permission expires after body clears the doorway');
    assert(!can(p.startX,p.startY),'departed actor cannot return');
    assert(!enter(c.def,p.startX,p.startY,c.x,c.y,c),'native collision rejects reentry');
    for(let r=tent.y;r<tent.y+tent.h;r++)for(let q=tent.x;q<tent.x+tent.w;q++)delete grid[r][q]._banditTentCollisionId;
  }
  const blocked = makeRec({grunt:1});
  blocked.props.push({id:'blocked',type:'tent',x:5,y:5,w:2,h:3,rot:0});
  hydra.zoneViews.set(blocked.zoneId,{tiles:Array.from({length:16},()=>Array.from({length:16},()=>({height:1,occupiedBy:'obstacle'})))});
  assert.equal(await hydra.spawnBandit(blocked,'grunt'),null,'blocked doorway must not spawn a stranded bandit');
  assert.equal(blocked.reserveByRank.grunt,1,'blocked exit preserves reserve');
  const routeBlocked=makeRec({grunt:1});
  const routeTent={id:'route-tent',type:'tent',x:5,y:5,w:2,h:3,rot:0};
  routeBlocked.props.push(routeTent);
  const routeTiles=grid.map(row=>row.map(()=>({height:1,occupiedBy:routeBlocked.instance.id})));
  for(let r=5;r<8;r++)for(let q=5;q<7;q++)routeTiles[r][q].occupiedBy=routeTent.id;
  hydra.zoneViews.set(routeBlocked.zoneId,{tiles:routeTiles});
  window.WorldCollision.blocksBox=(area,x,z)=>z>6.7&&z<7.3;
  assert.equal(await hydra.spawnBandit(routeBlocked,'grunt'),null,'clear destination but obstructed route must not spend reserve');
  assert.equal(routeBlocked.reserveByRank.grunt,1);
  window.WorldCollision.blocksBox=()=>false;
  hydra.zoneViews.delete(blocked.zoneId);

  // Reserve can never be overspent by direct concurrent spawns either.
  const small = makeRec({ lieutenant: 2 });
  const results = await Promise.all(Array.from({ length: 6 }, () => hydra.spawnBandit(small, 'lieutenant')));
  assert.equal(results.filter(Boolean).length, 2, 'only the two reserved lieutenants spawn');
  assert.equal(small.reserveByRank.lieutenant, 0);
  console.log('bandit camp reinforcements ok');
})().catch(error => { console.error(error); process.exit(1); });
