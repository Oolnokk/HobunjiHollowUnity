'use strict';

const fs = require('fs'); // Reads the browser modules exactly as shipped for this lightweight VM regression test.
const vm = require('vm'); // Executes the entourage module without requiring a browser.
const assert = require('assert'); // Verifies coat, owner-follow, and cleanup contracts.

const source = fs.readFileSync('docs/js/jubmir-dabinggi-hounds.js', 'utf8'); // Production module under test.
const loaderSource = fs.readFileSync('docs/js/livestock-nursery-install-bridge.js', 'utf8'); // Ensures the production bootstrap actually loads/installs the module.
const companionObjects = new Set(); // Mock canonical companion collection used by game.js.
const despawned = []; // Records only entities passed through the canonical despawn path.
let openingPhase = 'idle'; // Lets the test enter/leave the rescue-only genotype override deterministically.
let playerArea = 'map_hobunji_town'; // The real Combat deps expose the player's live area; hounds may only exist where Jubmir is.
let defaultGenotypeCalls = 0; // Proves ordinary default-genotype calls still delegate to the original API.

const window = { // Minimal browser/game global used by the production module.
  __farmLog() {},
  OpeningStoryCutscene: { debugSnapshot: () => ({ phase: openingPhase }) },
  CreatureGenetics: {
    makeDefaultGenotype(kind) {
      defaultGenotypeCalls += 1;
      return { kind, ordinary: true };
    },
  },
};
const walker = { // Jubmir's scheduler walker; root coordinates are tile-space like the real NPC scheduler.
  rec: { id: 'jubmir' },
  area: 'map_hobunji_town',
  rot: 0.5,
  root: { visible: true, position: { x: 10, z: 20 }, rotation: { y: 0.5 } },
};
window._npcWalkers = [walker];
window.Combat = {
  deps: {
    TILE: 32,
    cutscenePreviewActive: false,
    companionObjects,
    getCurrentArea: () => playerArea,
    makeCreatureEntity(kind, x, y, opts) {
      return { kind, x, y, health: 100, areaId: walker.area, ...opts };
    },
    despawnCreature(creature) {
      creature.despawned = true;
      despawned.push(creature);
    },
  },
};

const context = { window, console, setInterval() { return 1; }, clearInterval() {} }; // Timer stubs keep install-capable code deterministic in Node.
vm.runInNewContext(source, context, { filename: 'jubmir-dabinggi-hounds.js' });
const api = window.JubmirDabinggiHounds; // Public runtime/debug API exposed by the production module.

assert(api, 'JubmirDabinggiHounds API should be exported');
vm.runInNewContext(source, context, { filename: 'jubmir-dabinggi-hounds-repeat.js' });
assert.strictEqual(window.JubmirDabinggiHounds, api, 'duplicate script execution must retain the original owner registry');
const counts = Array.from({length: 1000}, (_, i) => api.__test.escortCount('slagothim_trader:caravan:' + i)); // Stable IDs exercise the distribution without random flakes.
assert(counts.every(n => n === 1 || n === 2));
assert(counts.filter(n => n === 2).length > 200 && counts.filter(n => n === 2).length < 300);
assert.equal(api.__test.escortCount('jubmir'), 2);
assert.equal(api.__test.escortCount('slagothim_trader:test:0'), 2);
assert.equal(api.__test.escortCount('slagothim_trader:test:1'), 1);
assert.match(loaderSource, /JubmirDabinggiHounds.*jubmir-dabinggi-hounds\.js/, 'feature bootstrap should load the entourage module');
assert.match(loaderSource, /window\.JubmirDabinggiHounds\?\.install\?\.\(\)/, 'feature bootstrap should install the entourage module');

const coat = api.makeJubmirHoundGenotype(); // Shared authored coat used by roaming and rescue hounds.
assert.equal(coat.base.color, '#29262a');
assert.equal(coat.stripes.color, '#a47650');
assert.equal(coat.stripes.enabled, true);
assert.equal(coat.secondary.color, '#a47650', 'fawn must be body color B or the genetics sync repaints the stripes');
assert.equal(coat.stripes.copies, 2);
assert.equal(coat.mitts.enabled, false);
assert.equal(coat.spectacles.enabled, false);

api.__test.installGeneticsOverride();
openingPhase = 'rescue';
const rescueCoat = window.CreatureGenetics.makeDefaultGenotype('dabinggi-hound'); // The cutscene runtime asks only for a default genotype, so rescue phase supplies the authored pair coat here.
assert.equal(rescueCoat.base.color, coat.base.color);
assert.equal(rescueCoat.stripes.color, coat.stripes.color);
assert.equal(defaultGenotypeCalls, 0, 'rescue dabinggi should not consume an ordinary random/default genotype');
assert.deepEqual(window.CreatureGenetics.makeDefaultGenotype('gar-wolf'), { kind: 'gar-wolf', ordinary: true });
openingPhase = 'idle';
assert.deepEqual(window.CreatureGenetics.makeDefaultGenotype('dabinggi-hound'), { kind: 'dabinggi-hound', ordinary: true });
assert.equal(defaultGenotypeCalls, 2, 'all non-rescue/default calls should delegate unchanged');

assert.equal(api.sync(), true, 'Jubmir should acquire both hounds when his live walker is present');
assert.equal(companionObjects.size, 2);
const spawned = [...companionObjects]; // Stable snapshot used for identity/owner assertions across a second sync.
assert(spawned.every(hound => hound.isCompanion));
assert(spawned.every(hound => hound.npcCompanionOwnerId === 'jubmir'));
assert(spawned.every(hound => hound.master === spawned[0].master));
assert(spawned.every(hound => hound.genotype.base.color === '#29262a'));
assert(spawned.every(hound => hound.genotype.stripes.color === '#a47650'));
assert.equal(spawned[0].master.x, 320);
assert.equal(spawned[0].master.y, 640);
assert.deepEqual(spawned.map(hound => hound.npcCompanionSlot).sort(), [0, 1]);

walker.root.position.x = 11;
walker.root.position.z = 21;
assert.equal(api.sync(), true, 'existing hounds should remain active while Jubmir moves');
assert.equal(companionObjects.size, 2, 'movement must not duplicate the pair');
assert(spawned.every(hound => companionObjects.has(hound)), 'movement should retain both creature instances');
assert.equal(spawned[0].master.x, 352);
assert.equal(spawned[0].master.y, 672);

openingPhase = 'rescue';
assert.equal(api.sync(), false, 'the opening rescue phase should suppress roaming duplicates even when Combat deps do not expose the internal cutscene flag');
assert.equal(companionObjects.size, 0);
assert.equal(despawned.length, 2);
assert(spawned.every(hound => hound.despawned));

openingPhase = 'idle';
assert.equal(api.sync(), true, 'the roaming pair should return after the rescue phase releases creature ownership');
const respawned = [...companionObjects]; // Tracks the second pair for the generic exported-cutscene guard check below.
window.Combat.deps.cutscenePreviewActive = true;
assert.equal(api.sync(), false, 'runtimes that export cutscenePreviewActive should also suppress duplicate roaming hounds');
assert.equal(companionObjects.size, 0);
assert.equal(despawned.length, 4);
assert(respawned.every(hound => hound.despawned));

window.Combat.deps.cutscenePreviewActive = false;
assert.equal(api.sync(), true);
const townPair = [...companionObjects];
playerArea = 'farm';
assert.equal(api.sync(), false, 'Jubmir in town must not keep hounds in the player\'s farm scene');
assert.equal(companionObjects.size, 0, 'leaving Jubmir\'s area despawns the pair instead of churning spawn/prune every poll');
assert(townPair.every(hound => hound.despawned));
assert.equal(api.sync(), false);
assert.equal(companionObjects.size, 0, 'no respawn while areas differ');
playerArea = 'map_hobunji_town';
assert.equal(api.sync(), true, 'returning to Jubmir\'s area restores the pair');

// Caravan members each own their own pair, without affecting the existing Jubmir pair.
const trader = { ...walker, rec: { id: 'slagothim_trader:test:0', slagothimTrader: true },
  root: { ...walker.root, position: { x: 15, z: 25 } } };
const fixedGenes = [{ base: { color: '#abcdef' } }, { base: { color: '#fedcba' } }]; // Simulates the exact caravan stock lineage authority.
window.SlagothimTraders = { getHoundGenotypes: candidate => candidate === trader ? fixedGenes : undefined };
window._npcWalkers.push(trader);
assert.equal(api.sync(), true);
assert.equal(companionObjects.size, 4);
const traderPair = [...companionObjects].filter(hound => hound.npcCompanionOwnerId === trader.rec.id);
assert.equal(traderPair.length, 2);
assert(traderPair.every(hound => hound.genotype === fixedGenes[hound.npcCompanionSlot]), 'live escorts use the exact stock genotype per slot');
assert.equal(traderPair[0].master.x, 480);
assert.notEqual(traderPair[0].master, [...companionObjects].find(hound => hound.npcCompanionOwnerId === 'jubmir').master);
assert.equal(api.sync(), true);
assert.equal(companionObjects.size, 4);
window._npcWalkers.pop();
api.sync();
assert.equal(companionObjects.size, 2);
assert(traderPair.every(hound => hound.despawned));

// Death owns the corpse; the entourage owns only its live pair.
window._npcWalkers.push(trader);
api.sync();
assert([...companionObjects].filter(hound => hound.npcCompanionOwnerId === trader.rec.id).every(hound => hound.genotype === fixedGenes[hound.npcCompanionSlot]), 'rematerialization does not reroll trader hounds');
delete window.SlagothimTraders; // Remaining legacy escort and rendering fixtures use the standalone fallback.
const dying = [...companionObjects].find(hound => hound.npcCompanionOwnerId === trader.rec.id);
dying.health = 0;
dying._deathTransitionStarted = true;
companionObjects.delete(dying);
const despawnCount = despawned.length;
api.sync();
assert.equal(companionObjects.size, 3, 'a fallen trader escort does not respawn in combat');
api.sync();
assert.equal(companionObjects.size, 3, 'death stays reserved across later polls');
assert.equal(despawned.length, despawnCount);
assert(!dying.despawned);
window.Combat.deps.cutscenePreviewActive=true;api.sync();assert.equal(companionObjects.size,0);
window.Combat.deps.cutscenePreviewActive=false;api.sync();assert.equal(companionObjects.size,3,'temporary cutscene suppression does not resurrect a fallen escort');
assert.equal(api.releaseWalker(trader), true);
assert.equal(companionObjects.size, 2);
assert.equal(api.releaseWalker(trader), false);
window._npcWalkers.pop();
playerArea=null;api.sync();assert.equal(companionObjects.size,0,'no spawning before active area is ready');
playerArea='map_hobunji_town';api.sync();assert.equal(companionObjects.size,2);

// A single-escort trader does not get a second hound on later polls, death, or streaming.
const solo = { ...trader, rec: { id: 'slagothim_trader:test:1', slagothimTrader: true } };
window._npcWalkers.push(solo);
assert.equal(api.sync(), true);
assert.equal(api.debugSnapshot().traders.find(entry => entry.id === solo.rec.id).targetHounds, 1);
const loneHound = [...companionObjects].find(hound => hound.npcCompanionOwnerId === solo.rec.id); // The one occupied escort slot.
assert(loneHound);
assert.equal(companionObjects.size, 3);
assert.equal(api.sync(), true);
assert(companionObjects.has(loneHound));
loneHound.health = 0;
api.sync();
assert.equal(api.sync(), true, 'a fallen single escort is a fulfilled reserved slot');
assert.equal(companionObjects.size, 2);
api.releaseWalker(solo);
assert.equal(api.sync(), true);
assert.equal(companionObjects.size, 3, 'rematerializing a single-escort trader still gives exactly one hound');
api.releaseWalker(solo);
window._npcWalkers.pop();

// Repository authoring and runtime must share one source even without Three.
const sack = JSON.parse(fs.readFileSync('docs/config/furniture-authored/traderSack.json', 'utf8'));
const furnitureIndex = JSON.parse(fs.readFileSync('docs/config/furniture-authored/index.json', 'utf8'));
assert.equal(furnitureIndex.furniture.filter(entry => entry.key === sack.key).length, 1);
assert.equal(sack.parts.length, 3);
assert(sack.parts.every(part => part.materialTexture === 'canvas.png' && part.sphereExponent === .68));
assert(sack.carryable.enabled && sack.carryable.npcOnly, 'NPC-only luggage must expose carry authoring without player registration');
assert(!sack.carryable.hitbox.enabled);
assert.equal(sack.tileBase.visible, true);
assert.equal(sack.carryable.backCarry.coordinateSpace,'portrait-relative');
assert.deepEqual(sack.carryable.backCarry.portraitAnchor,{x:0,y:0,z:-.09});
assert.deepEqual(sack.parts[0].transform,{x:0,y:.2423,z:-.0116,rx:0,ry:0,rz:0,sx:.6415,sy:.6049,sz:.4788});
assert.deepEqual(sack.carryable.backCarry.position,{x:-.0489,y:.3007,z:.1511});
assert.equal(sack.carryable.referenceCarrierHeight, .9);
const editor = fs.readFileSync('docs/tools/furniture-avatar-author/index.html', 'utf8');
assert(editor.includes('docs/config/furniture-authored/traderSack.json'));
assert(editor.includes("window.AuthoredFurniture.load('traderSack')"));
assert(editor.includes('ProceduralFurniture.createRoundedSphereGeometry(part)'));
assert(source.includes("const BAG_KEY = 'traderSack'"));
assert(editor.includes('normalize(entry.carryable)') && editor.includes('furnitureCarryable?.()'), 'database save must preserve furniture carry profile, not isolated baby draft');
const carryEditor = fs.readFileSync('docs/tools/furniture-avatar-author/carryable-objects.js','utf8');
const normalizeStart=carryEditor.indexOf('  function normalized('),normalizeEnd=carryEditor.indexOf('\n  state.carryable=normalized',normalizeStart);
const normalizeCarry=new Function(carryEditor.slice(normalizeStart,normalizeEnd)+'\nreturn normalized;')();
assert.deepEqual(normalizeCarry(sack.carryable).backCarry,sack.carryable.backCarry,'editor import/export must retain portrait-local coordinate mode and exact anchor');
assert(!normalizeCarry({backCarry:{}}).backCarry.coordinateSpace,'legacy carryables remain posterior-relative');
assert(carryEditor.includes("state.carryable.npcOnly?'back':'anchor'"));
for(const marker of ['carryKeepAvatar','carryPreviewSpecies','carryPreviewGender','ticket!==previewTicket','node.raycast=()=>{}','previewHands?.dispose?.()'])assert(carryEditor.includes(marker),marker);

// Always exercise the shipped Three geometry, even before npm dependencies are installed in fast CI.
const THREE = new Function('window', fs.readFileSync('docs/vendor/three/three.global.min.js', 'utf8') + '\nreturn window.THREE;')({}); // Same realm as the fixture's authored geometry.
assert(THREE?.Group && THREE?.Matrix4, 'vendored Three is mandatory for sack transform verification');
{
  const shatter = fs.readFileSync('docs/js/shattercasks.js', 'utf8');
  const start = shatter.indexOf('  function solveCarryMount(');
  const end = shatter.indexOf('\n  }\n', start) + 4;
  const finite = (v, f = 0) => Number.isFinite(Number(v)) ? Number(v) : f;
  const solve = new Function('THREE', 'finite', 'heldAnchorEuler', 'authoredAnchorQuat', 'posteriorOffset', 'heldAnchorOffset',
    shatter.slice(start, end) + '\nreturn solveCarryMount;')(THREE, finite, new THREE.Euler(), new THREE.Quaternion(), new THREE.Vector3(), new THREE.Vector3());
  let builds = 0, disposals = 0;
  window.THREE = THREE;
  context.location = { pathname: '/' }; // Execute the real shared body-axis correction rather than mocking its math.
  vm.runInNewContext(fs.readFileSync('docs/js/character-rig-scale.js','utf8'), context);
  vm.runInNewContext(fs.readFileSync('docs/js/png-plane-outline-occluder.js','utf8'), context);
  vm.runInNewContext(fs.readFileSync('docs/js/character-spine.js','utf8'), context);
  const realSpine = window.HobunjiCharacterSpine; // Exercise the real seven-node solver as well as the controlled displacement below.
  const procedural = fs.readFileSync('docs/js/procedural-furniture.js', 'utf8'); // Exercise the actual shared geometry function.
  const geometryStart = procedural.indexOf('  function createRoundedSphereGeometry(');
  const geometryEnd = procedural.indexOf('\n  function buildPartMesh(', geometryStart);
  const createGeometry = new Function('THREE', procedural.slice(geometryStart, geometryEnd) + '\nreturn createRoundedSphereGeometry;')(THREE);
  window.AuthoredFurniture = { peek(key) { assert.equal(key, sack.key); return sack; } };
  window.ProceduralFurniture = { buildPartMesh(part) {
    assert.equal(part.materialTexture, 'canvas.png');
    builds++;
    const mesh = new THREE.Mesh(createGeometry(part), new THREE.MeshLambertMaterial({ color: 0xffffff }));
    mesh.position.set(part.transform.x, part.transform.y, part.transform.z);
    mesh.geometry.addEventListener('dispose', () => disposals++);
    return mesh;
  }};
  window.Shattercasks = { carrierPosteriorLocal(out) { return out.set(0, .34, 0); }, solveCarryMount: solve,
    registerBurden() { throw Error('NPC-only bag must never enter the player registry'); } };
  for (const species of ['tletingan','nuhongan','longoran']) {
    const body = new THREE.Group(), portrait = new THREE.Group(), lean = new THREE.Group(); // Match the NPC floor rig -> lurch pivot -> portrait hierarchy.
    body.add(lean); lean.add(portrait);
    portrait.position.y=.45;
    portrait.userData = { speciesId: species, gender: 'male', portraitModelHeight: .9,
      visualCentroidLocalX: .02, visualCentroidLocalY: .405, visualCentroidLocalZ: .01 };
    trader._npcCharacterRigRoot = body; trader.avatarGroup = portrait;
    window._npcWalkers.push(trader);
    api.sync();
    const bag = portrait.children.find(child => child.name === 'trader_bag_burden');
    assert(bag && bag.userData.npcOnlyBurden);
    assert.equal(bag.userData.authoredFurnitureKey, sack.key);
    assert.equal(bag.children.length, 3);
    assert(bag.position.z < 0);
    const anchor = sack.carryable.backCarry;
    body.updateMatrixWorld(true);
    const liveAnchor = bag.localToWorld(new THREE.Vector3(anchor.position.x,anchor.position.y,anchor.position.z));
    assert(liveAnchor.distanceTo(portrait.localToWorld(new THREE.Vector3(.02,.405,.01-.09))) < 1e-6, 'authored anchor must meet the portrait-local offset');
    const size = new THREE.Box3().setFromObject(bag).getSize(new THREE.Vector3());
    assert(size.y > .5 && size.x > .5 && size.z > .4, 'revised sack remains substantial relative to portrait');
    assert(bag.position.distanceTo(new THREE.Vector3(.02+.0489*.9,.405-.3007*.9,.01-.09-.1511*.9))<1e-6,'live mount uses revised anchor in all three axes');
    for (const [i,part] of bag.children.entries()) {
      assert.equal(part.material.color.getHexString(),sack.parts[i].color.slice(1),'restore authored tint after texture application');
      assert(part.layers.mask & 2);
      assert.equal(part.raycast(), undefined);
      assert([...part.geometry.attributes.normal.array].every(Number.isFinite));
    }
    const before = builds;
    const duplicate = bag.clone(true); // A recursive portrait clone shares geometry; only the canonical bag may remain attached.
    portrait.add(duplicate);
    api.sync();
    assert.equal(duplicate.parent, null);
    assert.equal(api.debugSnapshot().traders.find(entry => entry.id === trader.rec.id).bagNodes, 1);
    window.PngPlaneOutlineOccluder.markPngPlane(portrait);
    for (const part of bag.children) {
      assert(part.layers.mask & 2, 'retagging a portrait must retain its rounded sack outline');
      assert(!(part.layers.mask & 16), 'sack must not be included in the PNG-only depth pass');
    }
    api.sync();
    assert.equal(builds, before, 'no geometry churn on unchanged pose');
    portrait.rotation.y = 1.7;
    portrait.position.y=.72;
    body.updateMatrixWorld(true);
    assert.equal(bag.parent, portrait);
    assert(bag.localToWorld(new THREE.Vector3(anchor.position.x,anchor.position.y,anchor.position.z)).distanceTo(portrait.localToWorld(new THREE.Vector3(.02,.405,.01-.09)))<1e-6,'mount follows portrait yaw and lift');
    portrait.userData.portraitModelHeight=1.35;
    portrait.userData.visualCentroidLocalY=.61;
    api.sync();
    assert(Math.abs(bag.scale.x-1.35)<1e-6,'height-relative scale updates');
    assert(bag.position.distanceTo(new THREE.Vector3(.02+.0489*1.35,.61-.3007*1.35,.01-.09*1.5-.1511*1.35))<1e-6,'new portrait centroid and scaled clearance update together');
    portrait.userData.visualCentroidLocalY=.58;
    api.sync();assert(Math.abs(bag.position.y-(.58-.3007*1.35))<1e-6,'centroid-only edits invalidate cached mount');
    assert.equal(builds,before,'size update does not rebuild geometry');
    portrait.userData.portraitModelWidth=.45;
    api.sync();
    assert(Math.abs(bag.scale.x-.9)<1e-6,'width-only changes invalidate the median sizing');
    portrait.userData.portraitModelHeight=.9;
    portrait.userData.portraitModelWidth=.9;
    body.scale.set(1.25,1.5,1.25);
    body.userData.hobunjiCharacterRigScaleState={factor:{x:1.25,y:1.5}};
    portrait.rotation.set(.35,1.7,.2); // Lurch and yaw together expose shear from naive inverse-axis scaling.
    portrait.userData.neckRig={appliedSpineProfile:{curve:[{}]}};
    window.HobunjiCharacterSpine={deformAt(_profile,y,out){assert.equal(y,0);Object.assign(out,{x:.01,y:-.04,z:.08});return out;}};
    api.sync();
    body.updateMatrixWorld(true);
    const uniform = .9 * Math.min(1.25,1.5); // Width-led sizing: the narrower body axis, never the stretched height.
    const worldScale = bag.getWorldScale(new THREE.Vector3());
    for(const axis of ['x','y','z']) assert(Math.abs(worldScale[axis]-uniform)<1e-6,'stretched rig must leave a uniformly sized sack: '+axis);
    const deformedContact=portrait.localToWorld(new THREE.Vector3(.03,.54,.01+.08-.09)); // One back point follows the spine displacement, not every spline node.
    assert(bag.localToWorld(new THREE.Vector3(anchor.position.x,anchor.position.y,anchor.position.z)).distanceTo(deformedContact)<1e-6,'axis compensation must preserve the authored contact through lurch');
    lean.rotation.x=.6;
    body.updateMatrixWorld(true);
    for(const axis of ['x','y','z']) assert(Math.abs(bag.getWorldScale(new THREE.Vector3())[axis]-uniform)<1e-6,'lurch-only pose changes keep the bag rigid');
    assert.equal(builds,before,'lurch never rebuilds or duplicates the bag');
    { // Longoran rig: 2.45x vertical stretch must not inflate the sack (it used to tower over the wearer).
      lean.rotation.x=0;
      body.scale.set(1.015,2.45,1.015);
      body.userData.hobunjiCharacterRigScaleState={factor:{x:1.015,y:2.45}};
      api.sync();
      body.updateMatrixWorld(true);
      for(const axis of ['x','y','z']) assert(Math.abs(bag.getWorldScale(new THREE.Vector3())[axis]-.9*1.015)<1e-6,'Longoran sack follows its width, not its stretched height: '+axis);
      if (species === 'longoran') {
        const rig = portrait.userData.neckRig; // Give this stretched rig real plane-local anatomical landmarks.
        rig.spinePosteriorY = -.25;
        rig.spineBase = { y: .27 };
        let sampledY = null; // Verify the spine curve is evaluated at the lowered contact, not the portrait center.
        const priorSpine = window.HobunjiCharacterSpine;
        window.HobunjiCharacterSpine = { deformAt(_profile,y,out) { sampledY = y; Object.assign(out,{x:.01,y:-.04,z:.08}); return out; } };
        api.sync();
        body.updateMatrixWorld(true);
        const expectedY = -.25 + anchor.position.y / anchor.size * 1.015 / 2.45;
        assert(Math.abs(sampledY-expectedY)<1e-6,'Longoran contact rises only one width-scaled sack anchor above the hip');
        const lowerContact = portrait.localToWorld(new THREE.Vector3(.03,.58+expectedY-.04,.01+.08-.09));
        assert(bag.localToWorld(new THREE.Vector3(anchor.position.x,anchor.position.y,anchor.position.z)).distanceTo(lowerContact)<1e-6,'lowered anchor remains on the deformed back');
        assert(api.debugSnapshot().traders.find(entry=>entry.id===trader.rec.id).bagMount.planeY<-.1,'mobile diagnostics expose the lowered plane-local contact');
        for(const pitch of [0,.33,.6]) {
          lean.rotation.x=pitch;
          body.updateMatrixWorld(true);
          assert(bag.localToWorld(new THREE.Vector3(anchor.position.x,anchor.position.y,anchor.position.z)).distanceTo(portrait.localToWorld(new THREE.Vector3(.03,.58+expectedY-.04,.01+.08-.09)))<1e-6,'lowered contact follows lurch');
          for(const axis of ['x','y','z']) assert(Math.abs(bag.getWorldScale(new THREE.Vector3())[axis]-.9*1.015)<1e-6,'lowered sack keeps width-led sizing');
        }
        // The spline builder can replace a missing/invalid posterior with a valid rest bone.
        rig.splineNodes = [{ position: { y: -.30 } }];
        rig.spinePosteriorY = null;
        api.sync();
        assert(Math.abs(sampledY - (-.30 + anchor.position.y / anchor.size * 1.015 / 2.45)) < 1e-6, 'resolved spline root is authoritative when the authored hip is unavailable');
        delete rig.splineNodes;
        delete rig.spinePosteriorY; delete rig.spineBase;
        window.HobunjiCharacterSpine=priorSpine;
        lean.rotation.x=0;
        api.sync();
        body.updateMatrixWorld(true);
      }
      // Intra-character x-ray: from the front the sack is depth-pushed behind the front plane; from behind it is untouched.
      const camera=new THREE.PerspectiveCamera(50,1,.1,100), renderer={info:{render:{frame:1}}};
      const part=bag.children[0], portraitPos=portrait.getWorldPosition(new THREE.Vector3());
      const front=new THREE.Vector3(0,0,1).transformDirection(portrait.matrixWorld);
      const drawAt=(side,frame)=>{
        camera.position.copy(portraitPos).addScaledVector(front,4*side).add(new THREE.Vector3(0,1.5,0)); camera.lookAt(portraitPos); camera.updateMatrixWorld(true);
        renderer.info.render.frame=frame;
        const rest=part.matrixWorld.clone(), cam=camera.position.clone();
        const center=new THREE.Vector3().setFromMatrixPosition(rest);
        part.onBeforeRender(renderer,null,camera,part.geometry,part.material,null);
        const drawn=part.matrixWorld.clone();
        part.onAfterRender(renderer,null,camera,part.geometry,part.material,null);
        assert(part.matrixWorld.equals(rest),'matrix restored after the draw');
        const pushed=new THREE.Vector3().setFromMatrixPosition(drawn);
        const ndc=v=>{ const p=v.clone().project(camera); return new THREE.Vector2(p.x,p.y); }; // Screen position only; NDC depth is what the push changes.
        assert(ndc(center).distanceTo(ndc(pushed))<1e-6,'depth push leaves the projected pixel unchanged');
        return pushed.distanceTo(cam)-center.distanceTo(cam);
      };
      assert(drawAt(1,1)>.3,'front view pushes the sack behind the front plane');
      assert(Math.abs(drawAt(-1,2))<1e-9,'rear view keeps ordinary sack depth over the back plane');
      body.scale.set(1.25,1.5,1.25);
      body.userData.hobunjiCharacterRigScaleState={factor:{x:1.25,y:1.5}};
      api.sync();
    }
    window.HobunjiCharacterSpine = realSpine;
    const splineLayout = realSpine.layoutFor(0, .25, .9, -.2, 0, .26); // Representative portrait-local posterior-to-neck span.
    const bones = splineLayout.nodes.map((_, i) => {
      const bone = new THREE.Bone();
      const point = i ? splineLayout.offsets[i] : splineLayout.nodes[i];
      bone.position.set(point.x,point.y,point.z);
      return bone;
    });
    bones.forEach((bone,i) => (i ? bones[i-1] : portrait).add(bone));
    const rig = { splineNodes: bones, spineBase: {x:0,y:.25}, spinePosteriorY:-.2, neckLocal:{x:0,y:.26}, shoulderLocalY:.19 }; // Real runtime spine API consumes the same landmark contract.
    portrait.userData.neckRig = rig;
    for (const hunch of [0,.15,1]) {
      const profile = realSpine.profileFor(hunch, 0, 1);
      assert(realSpine.applyToRig(rig, profile, .9));
      const planeY = species === 'longoran' ? Math.min(rig.spinePosteriorY + anchor.position.y / anchor.size * 1.25 / 1.5, (rig.spinePosteriorY + rig.spineBase.y) * .5) : 0; // Contact is sampled at the same anatomical point as the pack.
      const displacement = realSpine.deformAt(profile, planeY, {});
      if(hunch > 0) assert(displacement.y < 0 && displacement.z > 0, 'real curled spine moves its center down and forward');
      api.sync();
      for (const pitch of [0,.33,.6,-.1]) {
        lean.rotation.x = pitch;
        body.updateMatrixWorld(true);
        const expectedContact = portrait.localToWorld(new THREE.Vector3(.02+displacement.x,.58+planeY+displacement.y,.01+displacement.z-.09)); // The authored sack grip stays on the one deformed back point.
        assert(bag.localToWorld(new THREE.Vector3(anchor.position.x,anchor.position.y,anchor.position.z)).distanceTo(expectedContact)<1e-6,'actual spine and lurch preserve grip contact');
        const columns = [0,1,2].map(i=>new THREE.Vector3().setFromMatrixColumn(bag.matrixWorld,i));
        for(const column of columns) assert(Math.abs(column.length()-uniform)<1e-6,'real spine/lean preserves width-led world size');
        assert(Math.abs(columns[0].dot(columns[1]))<1e-6 && Math.abs(columns[0].dot(columns[2]))<1e-6 && Math.abs(columns[1].dot(columns[2]))<1e-6,'rigid sack axes remain orthogonal, not just equal length');
      }
      assert.equal(portrait.children.filter(child=>child.name==='trader_bag_burden').length,1,'seven spline nodes never receive additional sacks');
    }
    assert.equal(builds,before,'actual spine and lurch reuse the original sack geometry');
    const png=fs.readFileSync('docs/js/png-plane-avatar.js','utf8');
    const disposeStart=png.indexOf('  function disposeAvatarModel('),disposeEnd=png.indexOf('\n  async function loadThreeModules',disposeStart);
    const disposeAvatar=new Function('portraitGlowModels','unregisterSkinnedPortrait',png.slice(disposeStart,disposeEnd)+'\nreturn disposeAvatarModel;')(new Set(),()=>{});
    const beforeAvatarDispose=disposals;
    disposeAvatar(portrait);
    assert.equal(bag.parent,null,'avatar disposal detaches externally owned bag');
    assert.equal(disposals,beforeAvatarDispose,'avatar disposal must not destroy sack resources');
    api.sync();assert.equal(bag.parent,null,'disposed avatar cannot reclaim the bag');
    const replacement=new THREE.Group();
    replacement.userData={...portrait.userData,portraitDisposed:false,neckRig:null};lean.add(replacement);trader.avatarGroup=replacement;
    api.sync();assert.equal(bag.parent,replacement,'avatar replacement reuses the same bag');
    assert.equal(builds,before);
    const disposedBefore = disposals;
    assert(api.releaseWalker(trader));
    assert.equal(bag.parent, null);
    assert.equal(disposals - disposedBefore, 3);
    window._npcWalkers.pop();
  }
  api.cleanup();
}

// The module reads its spawn/despawn seam from Combat.deps, so game.js must actually supply it there.
const game = fs.readFileSync('docs/game.js', 'utf8');
const initStart = game.indexOf('window.Combat?.init({');
assert(initStart >= 0, 'game.js must call Combat.init');
const initBody = game.slice(initStart, game.indexOf('\n      });', initStart));
for (const key of ['companionObjects', 'getCurrentArea', 'makeCreatureEntity', 'despawnCreature', 'cutscenePreviewActive']) {
  assert.match(initBody, new RegExp(`\\n\\s+${key}[,:]`), `Combat.init deps must expose ${key} for JubmirDabinggiHounds`);
}

console.log('Jubmir dabinggi hound entourage passed');
