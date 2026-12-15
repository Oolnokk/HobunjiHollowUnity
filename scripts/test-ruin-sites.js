// Wilderness ruin sites: cliff-entrance locale expansion, authored pieces,
// and the game/treasure/ruin wiring that js/ruin-sites.js depends on.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const RL = require('../docs/js/ruin-site-locales.js');
const template = JSON.parse(read('docs/config/locales/locale_ruin_entrance.json'));

assert.strictEqual(template.category, 'ruin_entrance');
assert(JSON.parse(read('docs/config/locales/index.json')).locales.some(entry => entry.id === template.id), 'ruin entrance must be in the locale index');

// Four quarter turns return the authored locale exactly.
let spun = template;
for (let i = 0; i < 4; i++) spun = RL.rotateOnce(spun);
assert.deepStrictEqual(spun, template, 'rotateOnce x4 must be the identity');

// One quarter turn moves the cliff from the south edge to the west edge and faces the door east.
const east = RL.rotateToFacing(template, 'east');
const door = east.objects.find(object => object.kind === 'ruinDoor');
assert.strictEqual(door.visual.facing, 'east');
const highCells = Object.entries(east.terrainAnchors).filter(([, rule]) => rule.height?.min >= 1).map(([key]) => Number(key.split(',')[0]));
const lowCells = Object.entries(east.terrainAnchors).filter(([, rule]) => rule.terrain === 'plateauCliff' && rule.height?.max === 0).map(([key]) => Number(key.split(',')[0]));
assert(Math.max(...highCells) < Math.min(...lowCells), 'east-facing copy must keep its high cliff cells west of the mouth');
assert(Object.values(east.terrainAnchors).filter(rule => rule.terrain === 'plateauCliff').every(rule => rule.facing === 'east'));

const zones = ['map_a', 'map_b', 'map_skip'];
const expanded = RL.expandLocaleDefs([{ id:'other', category:'story_poi' }, { ...template, ruinSite:{ ...template.ruinSite, excludeZones:['map_skip'] } }], 7, zones, 'world');
assert.strictEqual(expanded[0].id, 'other', 'non-ruin locales pass through');
const copies = expanded.filter(locale => locale.templateId === template.id);
assert.strictEqual(copies.length, 2 * template.ruinSite.copiesPerZone, 'copiesPerZone per non-excluded zone');
assert(copies.every(copy => /_c7_/.test(copy.id) && copy.placement.allowedZones.length === 1 && copy.placement.allowedZones[0] !== 'map_skip'), 'copies are cycle-stamped and pinned to one zone');
for (const zone of ['map_a', 'map_b']) {
  const facings = copies.filter(copy => copy.placement.allowedZones[0] === zone).map(copy => copy.ruinSite.facing);
  assert.strictEqual(new Set(facings).size, Math.min(4, facings.length), `${zone} copies cover available cardinal facings`);
}
assert.deepStrictEqual(RL.expandLocaleDefs([template], 7, zones, 'world').map(copy => copy.id), RL.expandLocaleDefs([template], 7, zones, 'world').map(copy => copy.id), 'expansion is deterministic');

for (const key of ['ruinEntranceTunnel', 'ruinEntranceDoor', 'ruinEntranceDoorRubble', 'ruinTargetPillar', 'ruinPillarBroken', 'ruinPillarStump', 'ruinRubblePile', 'ruinBurrowHole']) {
  const piece = JSON.parse(read(`docs/config/furniture-authored/${key}.json`));
  assert.strictEqual(piece.schema, 'hobunji_furniture_authored_runtime.v1', `${key} is authored furniture`);
  assert(read('docs/js/ruin-sites.js').includes(`'${key}'`), `${key} is placed by js/ruin-sites.js`);
  assert(read('docs/tools/furniture-avatar-author/index.html').includes(`furniture-authored/${key}.json`), `${key} is importable in the Furniture Author`);
}
const doorPiece = JSON.parse(read('docs/config/furniture-authored/ruinEntranceDoor.json'));
assert(doorPiece.decals.some(decal => decal.glow?.off?.[0] === '#ff3b30' && decal.glow?.on?.[0] === '#ffffff'), 'entrance door seal glows red locked / white open');
const leafMotion = doorPiece.puzzle.motion.parts.leaf;
assert(['sx', 'sy', 'sz'].every(axis => leafMotion.off[axis] && leafMotion.on[axis]), 'motion parts carry the full rest transform so the leaf is not rescaled');
assert(JSON.parse(read('docs/config/furniture-authored/ruinTargetPillar.json')).puzzle.role === 'activator');

const game = read('docs/game.js');
assert(game.includes('window.RuinSites?.expandLocaleDefs?.(localeDefs, year'), 'Tothal Shift expands ruin-entrance templates');
assert(game.includes('window.RuinSites?.registerWorkspace?.(zoneId, workspace)'), 'placed sites are registered per zone');
assert(game.includes('window.RuinSites?.buildZoneMeshes?.(zScene, zGrid, mapId)'), 'zone builds render the sites');
assert(game.includes('window.RuinSites?.objectAt?.(currentArea, col, row)'), 'site prompts are world objects');
assert(game.includes('return window.CalendarSystem.tothalCycle(calendar.day, calendar.time01);'), 'Tothal Shift uses the shared calendar cadence');
assert(read('docs/js/stampable-locale-defs.js').includes("'ruin_entrance'"), 'ruin entrances are stamped');
assert(read('docs/js/wild-treasure.js').includes('window.RuinSites.openHole(mapId, placement.col, placement.row)'), 'rare treasure opens a ruin hole');
assert(read('docs/js/dev-random-ruin-sanctum.js').includes('window.RuinSites?.completeActiveRuin?.()'), 'exit ladder completes the site');
const index = require('./classic-script-group-index.js').expandClassicScriptGroups(); // Expand feature manifests to test the actual parser order.
const indexSource = read('docs/index.html'); // The shared page must not own version tokens for these feature modules.
for (const name of ['wild-treasure', 'ruin-site-locales', 'ruin-sites', 'dev-random-ruin-bootstrap']) {
  assert(!indexSource.includes(`src="js/${name}.js?v=`), name + ' cache bust is owned by its feature manifest');
  assert.equal((index.match(new RegExp(`src="js/${name}\\.js\\?v=`, 'g')) || []).length, 1, name + ' is loaded exactly once');
}
assert(index.indexOf('js/wild-treasure.js') < index.indexOf('js/ruin-site-locales.js'),
  'treasure loads before the named ruin entrypoint');
assert(index.indexOf('js/ruin-site-locales.js') < index.indexOf('js/stampable-locale-defs.js')
  && index.indexOf('js/stampable-locale-defs.js') < index.indexOf('js/tothal-zone-cache.js')
  && index.indexOf('js/tothal-zone-cache.js') < index.indexOf('js/ruin-sites.js'),
  'Tothal ruin dependencies preserve the original execution order');
const gameScriptAt = index.indexOf('<script src="game.js?v='); // Require the real gameplay script tag, not a preceding comment mentioning game.js.
assert(gameScriptAt >= 0 && index.indexOf('src="js/ruin-sites.js?v=') < index.indexOf('src="js/dev-random-ruin-bootstrap.js?v=')
  && index.indexOf('src="js/dev-random-ruin-bootstrap.js?v=') < gameScriptAt,
  'ruin sites and their dungeon runtime both load before game.js');
for (const file of ['docs/js/ruin-sites.js', 'docs/js/stampable-locale-defs.js']) new vm.Script(read(file), { filename:file });

// Exercise the real calendar and authored festival dates, not extracted source fragments.
const calendarWindow = {};
const calendarContext = vm.createContext({ window: calendarWindow, THREE: { Color: class { setHSL() { return this; } } }, console });
vm.runInContext(read('docs/js/calendar-system.js'), calendarContext);
vm.runInContext(read('docs/js/festival-calendar.js'), calendarContext);
const CS = calendarWindow.CalendarSystem;
const schedule = CS.getTothalSchedule();
assert.strictEqual(schedule.intervalDays, 24);
assert.strictEqual(schedule.firstShiftDay, 24);
assert.strictEqual(CS.tothalCycle(1), 1, 'opening world keeps seed y1');
assert.strictEqual(CS.tothalCycle(23), 1);
assert.strictEqual(CS.tothalCycle(24), 2);
assert.strictEqual(CS.nextTothalShiftDay(5), 24);
assert.strictEqual(CS.nextTothalShiftDay(24), 48);
async function testEntranceCollision() {
  const world = {}; // Runs the real registry and ruin-site builder with minimal mesh adapters.
  const tunnelAsset = JSON.parse(read('docs/config/furniture-authored/ruinEntranceTunnel.json')); // Shared original used by both cave and wilderness entrances.
  const originalTunnel = JSON.stringify(tunnelAsset); // Detect mutations of the cached cave furniture.
  const tunnelVariants = []; // Capture the exact transformed data received by the furniture builder.
  const savedStorage = new Map(); // Real ruin persistence path for locked, opened and collapsed fixtures.
  class Group {
    constructor() {
      this.type = 'Group';
      this.position = { set(x, y, z) { Object.assign(this, { x, y, z }); } };
      this.rotation = {};
      this.scale = {};
      this.userData = {};
      this.children = []; // Mirror the live Group hierarchy so culling traverses child meshes instead of an inert stub.
    }
    add(group) { group.parent = this; this.children.push(group); }
    remove(group) { this.children = this.children.filter(item => item !== group); group.parent = null; }
    traverse(fn) { fn(this); this.children.forEach(child => child.traverse(fn)); }
    updateMatrixWorld() {}
  }
  class StaticRuinPart {
    constructor(billboard = false) {
      this.isMesh = true; this.userData = billboard ? { billboardSurface:true } : {};
      this.frustumCulled = !billboard; // Static stone starts enabled; intentional billboard opt-out remains disabled.
      this.geometry = {
        getAttribute: name => name === 'position' ? { count:8 } : null,
        computeBoundingSphere() { this.boundingSphere = { radius:1 }; }, // Authoring bounds are prepared only once.
      };
    }
    traverse(fn) { fn(this); }
    updateMatrixWorld() {} // Wall mesh bounds use the same update hook as furniture roots.
  }
  class Box3 {
    setFromObject(object) {
      if (object.part) {
        const t=object.part.transform, group=object.parent, p=group.position, angle=group.rotation.y; // Exact cardinal transform for the unrotated authored tunnel boxes.
        const sin=Math.sin(angle), cos=Math.cos(angle), x=p.x+t.x*cos+t.z*sin, z=p.z-t.x*sin+t.z*cos;
        const hx=(Math.abs(cos)*t.sx+Math.abs(sin)*t.sz)/2, hz=(Math.abs(sin)*t.sx+Math.abs(cos)*t.sz)/2;
        this.min={x:x-hx,y:p.y,z:z-hz}; this.max={x:x+hx,y:p.y+t.sy*group.scale.y,z:z+hz};
      } else if (['ruinEntranceDoor','ruinEntranceDoorRubble'].includes(object.userData.ruinSiteKey)) {
        const {x,y,z} = object.position; // Minimal fixture bounds centered at the real placed seal.
        this.min = {x:x-.2,y,z:z-.2}; this.max = {x:x+.2,y:y+2,z:z+.2};
      }
      else { this.min={x:0,y:0,z:0}; this.max={x:0,y:0,z:0}; } // Non-tunnel fixture props are checked through their explicit pillar boxes.
      return this;
    }
    expandByScalar() { return this; }
  }
  Object.assign(world, {
    THREE: { Group, Box3 },
    RuinSiteLocales: RL,
    AuthoredFurniture: { load: () => Promise.resolve(), peek: key => key === 'ruinEntranceTunnel' ? tunnelAsset : {key}, buildGroup: data => {
      const group = new Group(); group.add(new StaticRuinPart()); group.add(new StaticRuinPart(true));
      if (data?.key === 'ruinEntranceTunnel') {
        tunnelVariants.push(data);
        group.userData.meshById=new Map(); // Live blocker creation uses the same named authored wall meshes as gameplay.
        for (const part of data.parts) {
          const mesh=new StaticRuinPart(); mesh.part=part; group.add(mesh); group.userData.meshById.set(part.id,mesh);
        }
      }
      return group; // Each authored target has ordinary masonry and a deliberate camera-facing effect.
    } },
  });
  const context = vm.createContext({ window: world, THREE: world.THREE, localStorage:{getItem:key=>savedStorage.get(key),setItem:(key,value)=>savedStorage.set(key,value)} }); // Exercise the same entrance placement path with minimal mesh bounds.
  for (const file of ['area-footprint-blockers', 'wilderness-placement-rules', 'ruin-sites']) vm.runInContext(read(`docs/js/${file}.js`), context);
  const zone = 'map_cliff_collision'; // Test zone avoids story vault side effects.
  const scene = Object.assign(new Group(), { type: 'Scene' }); // Live scene used to publish and replace the runtime collision index.
  const sites = world.RuinSites; // Registers the same geometry provider as gameplay.
  const blockers = world.AreaFootprintBlockers; // Queried by movement and projectiles.
  sites.init({ getCurrentArea: () => zone, NORMAL_TOP: 0, PLATEAU_UNIT: 2.5 });
  const otherFacings = ['east','south','west'].map((facing, index) => ({
    category:RL.CATEGORY, localeId:facing, objects:[{kind:'ruinDoor',x:30+10*index,y:30,visual:{facing}}],
  })); // Distant cardinal copies do not interfere with the original collision fixture.
  sites.registerWorkspace(zone, { localeInstances: [{
    category: RL.CATEGORY, localeId: 'test', objects: [
      { kind: 'ruinDoor', x: 8, y: 8 },
      { kind: 'ruinSlot', id: 'edge', x: 3.6, y: 3.8 },
      { kind: 'ruinSlot', id: 'other', x: 20, y: 20 },
      { kind: 'ruinSlot', id: 'negative', x: -8, y: -8 },
    ],
  }, ...otherFacings] });
  const grid = []; grid[12] = []; grid[12][8] = {elevTier:2}; // Rear-most original host-cliff probe must still sample the same high tier.
  sites.buildZoneMeshes(scene, grid, zone);
  await new Promise(resolve => setImmediate(resolve));
  const records = sites.debugSnapshot().rendered[zone].sites; // Runtime geometry diagnostics include the old anchor and the new door line.
  const vectors = [[0,-1],[1,0],[0,1],[-1,0]]; // North, east, south, west in world-tile coordinates.
  const close = (actual,expected,message) => assert(Math.abs(actual-expected)<1e-8,message);
  assert.equal(records.length,4);
  for (let i=0;i<records.length;i++) {
    const record=records[i], [dx,dz]=vectors[i];
    close(record.doorPoint.x-record.cliffAnchor.x,dx,'door shifts exactly one tile along facing X');
    close(record.doorPoint.z-record.cliffAnchor.z,dz,'door shifts exactly one tile along facing Z');
    close(record.approach.x-record.cliffAnchor.x,3.2*dx,'courtyard approach X stays fixed');
    close(record.approach.z-record.cliffAnchor.z,3.2*dz,'courtyard approach Z stays fixed');
    assert.equal(sites.objectAt(zone,Math.floor(record.doorPoint.x),Math.floor(record.doorPoint.z))?.type,'ruin_door','shifted seal retains interaction');
    assert.equal(sites.objectAt(zone,Math.floor(record.approach.x),Math.floor(record.approach.z))?.type,'ruin_door','original return point retains interaction');
  }
  close(records[0].heightScale,5.15/3.57,'host cliff height probes are not moved toward the courtyard');
  assert.equal(tunnelVariants.length,4);
  for (const variant of tunnelVariants) for (const part of variant.parts) {
    const old=tunnelAsset.parts.find(p=>p.id===part.id).transform, next=part.transform;
    if (part.id==='brow') { close(next.z,old.z,'brow stays aligned with shifted door'); continue; }
    close(1+next.z+next.sz/2,old.z+old.sz/2+1,'front lip projects one extra tile');
    close(1+next.z-next.sz/2,old.z-old.sz/2,'rear masonry remains embedded at original depth');
  }
  assert.equal(JSON.stringify(tunnelAsset),originalTunnel,'outdoor extension never mutates the shared cave asset');
  const seal=records[0].doorPoint, former=records[0].cliffAnchor;
  assert.equal(blockers.blocksBox(zone,seal.x,seal.z),true,'seal collider follows the shifted door');
  assert.equal(blockers.blocksBox(zone,former.x,former.z),false,'no stale seal collider remains at old door line');
  const ruinParts=[]; scene.traverse(node => { if (node.isMesh) ruinParts.push(node); }); // Inspect real built descendants after the async ruin-site scene publish.
  assert.ok(ruinParts.length>0,'ruin site generated authored visual parts');
  const stoneParts=ruinParts.filter(node=>!node.userData.billboardSurface);
  const billboards=ruinParts.filter(node=>node.userData.billboardSurface);
  assert.ok(stoneParts.length>0 && billboards.length>0,'ruin fixture includes structural masonry and camera-facing overlays');
  assert.ok(stoneParts.every(node=>node.frustumCulled===true&&node.userData.hobunjiWildernessDistanceCull===true
    &&node.geometry.boundingSphere?.radius===1),'ordinary ruin masonry has bounded camera and distance culling');
  assert.ok(billboards.every(node=>node.frustumCulled===false&&!node.userData.hobunjiWildernessDistanceCull),
    'ruin culling must not override authored billboard no-cull or enrol that visual in the distance pass');
  assert.equal(blockers.blocksBox(zone, 3.9, 4.2), true, 'a pillar spanning a cell boundary blocks a point on the far side');
  assert.equal(blockers.blocksBox(zone, 3.6, 4.3, 0.12), true, 'a body overlap survives the cell boundary');
  assert.equal(blockers.blocksBox(zone, 4.1, 4.3, 0, 3), false, 'height still clears the pillar for projectiles');
  assert.equal(blockers.blocksBox(zone, -7.5, -7.5), true, 'negative-world coordinates remain indexed');
  assert.equal(blockers.blocksBox(zone, 9, 9), false, 'empty terrain does not collide');
  assert.equal(blockers.blocksBox(zone, 9, 9, 8), true, 'wide queries retain exact overlap behavior');
  sites.registerWorkspace(zone, {});
  sites.buildZoneMeshes(scene, [], zone);
  assert.equal(blockers.blocksBox(zone, 3.9, 4.2), false, 'zone refresh drops the previous collision index');

  // Use real rotated locale coordinates, including the normal 2x generator density and 1x preview/legacy layouts.
  const fixtures=[]; // Separate courtyards avoid inter-site collision and retain actual stable authored slot IDs.
  for (const density of [1,2]) for (const facing of RL.FACINGS) {
    const def=RL.rotateToFacing(template,facing), offset=80+fixtures.length*30;
    fixtures.push({category:RL.CATEGORY,localeId:`${density}-${facing}`,floorTier:0,objects:def.objects.map(o=>({...o,x:offset+o.col*density,y:80+o.row*density,w:o.w*density,h:o.h*density}))});
  }
  const spentId=fixtures[0].localeId; // An already-cleared site must rebuild its rubble at the new line too.
  savedStorage.set('hobunjiRuinSites.v1',JSON.stringify({default:{cycle:1,entrances:{[spentId]:{open:true,spent:true,struck:['target_obj_slot_5']}},holes:{},bossSites:{}}}));
  world.DevRandomRuinConfig={get:(key,fallback)=>key==='sites.targetPillars'?9:fallback}; // Inspect every authored target slot, not merely the three selected by one seed.
  sites.registerWorkspace(zone,{localeInstances:fixtures});
  sites.buildZoneMeshes(scene,[],zone);
  await new Promise(resolve=>setImmediate(resolve));
  const realRecords=sites.debugSnapshot().rendered[zone].sites;
  for (let i=0;i<fixtures.length;i++) {
    const record=realRecords[i], fixture=fixtures[i], [dx,dz]=vectors[i%4];
    const seal=record.doorPoint;
    assert.equal(record.pillars.length,9,'all real authored slot IDs remain available');
    for(const pillar of record.pillars) {
      const slot=fixture.objects.find(o=>`target_${o.id}`===pillar.id), x=slot.x+slot.w/2,z=slot.y+slot.h/2;
      const side=Math.abs((pillar.x-seal.x)*-dz+(pillar.z-seal.z)*dx), along=(pillar.x-seal.x)*dx+(pillar.z-seal.z)*dz;
      assert(side>=1.95+.43 || along>=.94+.43,'target pillar clears extended wall and roof');
      if(i>=4 || !['obj_slot_5','obj_slot_6'].includes(slot.id)) { close(pillar.x,x,'unaffected slot X retained'); close(pillar.z,z,'unaffected slot Z retained'); }
    }
    assert.equal(record.spent,i===0,'saved spent state survives the placement change');
    const wallX=seal.x-dz*1.55+dx*.65, wallZ=seal.z+dx*1.55+dz*.65; // New wall segment beyond the old front lip.
    assert.equal(blockers.blocksBox(zone,wallX,wallZ,.05),true,'new wall lip has real authored wall collision');
    assert.equal(blockers.blocksBox(zone,seal.x,seal.z,.05),true,'locked or collapsed seal blocks at its shifted location');
  }

  // Repeat with normal target count and guaranteed debris; verify the chosen props actually fit beside the new housing.
  world.DevRandomRuinConfig={get:(key,fallback)=>key==='sites.debrisChance'?1:fallback};
  sites.buildZoneMeshes(scene,[],zone);
  await new Promise(resolve=>setImmediate(resolve));
  const mixedRecords=sites.debugSnapshot().rendered[zone].sites;
  const groups=scene.children.find(g=>g.name==='ruinSites').children; // Runtime furniture roots after the previous zone group was replaced.
  const debris=groups.filter(g=>['ruinPillarBroken','ruinPillarStump','ruinRubblePile'].includes(g.userData.ruinSiteKey));
  assert.equal(debris.length,fixtures.length*6,'all six non-target slots still contain debris');
  for(const record of mixedRecords) {
    assert.equal(record.pillars.length,3,'normal target count survives clearance adjustment');
    const fixture=fixtures.find(f=>f.localeId===record.id), [dx,dz]=vectors[fixtures.indexOf(fixture)%4];
    const nearby=debris.filter(g=>Math.hypot(g.position.x-record.doorPoint.x,g.position.z-record.doorPoint.z)<20);
    assert.equal(nearby.length,6,'each courtyard retains its seeded debris count');
    for(const group of nearby) {
      const {x,z}=group.position, seal=record.doorPoint;
      const across=Math.abs((x-seal.x)*-dz+(z-seal.z)*dx), along=(x-seal.x)*dx+(z-seal.z)*dz;
      const clearance=Math.hypot(Math.max(0,across-1.95),Math.max(0,along-.94));
      const key=group.userData.ruinSiteKey, radius=key==='ruinPillarBroken'?1.8:key==='ruinPillarStump'?1:.75;
      assert(clearance+1e-8>=radius,'seeded debris fits outside the extended housing');
    }
  }
}

testEntranceCollision().then(() => console.log('ruin sites checks passed')).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
