#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');

const read = path => fs.readFileSync(path, 'utf8');
const loader = read('docs/js/combat/combat-config-loader.js');
const composer = read('docs/js/player-body-transform-composer.js');
const avatarPreview = read('docs/js/npc-avatar-preview-utils.js');
const attachments = read('docs/js/player-body-attachment-bridge.js');
const impact = read('docs/js/combat/impact-ragdoll-playback.js');
const drunk = read('docs/js/drunk-locomotion.js');
const alcohol = read('docs/js/alcohol-gameplay-bridge.js');

for (const modulePath of [
  'js/player-body-transform-composer.js',
  'js/player-body-attachment-bridge.js',
  'js/drunk-locomotion.js',
  'js/alcohol-gameplay-bridge.js',
]) {
  assert.ok(loader.includes(modulePath), `${modulePath} is bootstrapped before game.js`);
}

// three.js r128 assigns render() directly to each renderer instance. A
// prototype-only composer hook is therefore invisible unless the compatibility
// bootstrap captures that own method and removes the shadow before game.js
// constructs its renderer.
assert.ok(loader.includes('makeRendererPrototypeHookable'), 'bootstrap adapts r128 renderer instances for the composer hook');
assert.ok(loader.includes('__hobunjiBaseRendererRender'), 'bootstrap preserves the real instance render implementation');
assert.ok(loader.includes('delete instance.render'), 'renderer instances no longer shadow the composer prototype hook');
assert.ok(
  loader.indexOf('makeRendererPrototypeHookable();') < loader.indexOf("'js/player-body-transform-composer.js"),
  'renderer compatibility is installed before player-body-transform-composer executes'
);

assert.ok(composer.includes('setChannel'), 'composer exposes named transform channels');
assert.ok(composer.includes('registerExternalRootProvider'), 'composer exposes body-bound attachment providers');
assert.ok(composer.includes("includePlayer: contribution.includePlayer !== false"), 'composer channels can exclude the already-physically-moved player root');
assert.ok(composer.includes("includeExternal: contribution.includeExternal !== false"), 'composer channels can independently carry scene-sibling body attachments');
assert.ok(composer.includes("resolveDelta('external')"), 'render composition resolves external-root channels separately from the player body');
assert.ok(composer.includes('currentOwnedRoots'), 'composer rediscovers current visual roots instead of pinning stale avatar objects');
assert.ok(composer.includes('discoverAvatarBodyRoots'), 'composer recursively discovers nested player PNG visual roots');
assert.ok(composer.includes("resolveDelta('external', 'world', 'heldItem')"), 'in-rig bag items compensate for movement lean separately from scene-sibling tools');
assert.ok(composer.includes('playerMesh.children.filter(isHeldVisualRoot)'), 'in-rig correction uses the existing tagged held-item group discovery');
assert.ok(composer.includes('heldItemLeanCompensated'), 'mobile render diagnostics show whether in-rig items were compensated');
assert.ok(composer.includes('isDescendantOf'), 'composer can dedupe nested visual branches before applying a body delta');
assert.ok(composer.includes("mode === 'override'"), 'composer supports physical-state override channels');
assert.ok(composer.includes('hierarchyWorldQuaternion'), 'composer derives facing orientation from quaternion hierarchy only');
assert.ok(composer.includes('target.multiply(chain[i].quaternion)'), 'hierarchy orientation is composed parent-first without matrix decomposition');
assert.doesNotMatch(composer, /\.\s*getWorldQuaternion\s*\(/, 'mirrored matrix scale cannot be interpreted as a body-facing rotation');
assert.match(composer,/captureRenderTransforms\(\[root\], 'player-body-compose', undo, false, \['position','quaternion'\], true\)/, 'render body owns one shared capture across all phases');
assert.ok(composer.includes('root.rotation.copy(oldRotation)'), 'temporary composition cannot leave equivalent 180-degree X/Z Euler values behind');
assert.doesNotMatch(composer, /root\.quaternion\.copy\(oldQuaternion\)/, 'render restoration cannot rewrite the next frame\'s yaw basis through quaternion decomposition');
assert.doesNotMatch(composer, /preserveSkinnedPortraitFacingSide|preserveFacingSide|THREE\.DoubleSide/, 'composer never overrides normal portrait face culling');
assert.ok(composer.includes("portraitFaceCulling: 'material-frontside'"), 'composer diagnostics state that material backface culling remains authoritative');
assert.ok(composer.includes('forcedPortraitDoubleSide: false'), 'composer diagnostics expose that it never forces two-sided portrait rendering');
assert.ok(composer.includes('lastRenderDebug'), 'composer preserves temporary render state for post-render diagnostics');
assert.ok(composer.includes('baseWorldEulerDeg'), 'composer diagnostics expose the pre-delta quaternion-only orientation');
assert.ok(composer.includes('composedWorldEulerDeg'), 'composer diagnostics expose orientation while the channel delta is applied');

// Fine Hood trim is ordinary authored portrait art. It must not install a
// camera-angle uniform, trimless fallback texture, smooth fade, hard cutoff, or
// any other special facing behavior in the shared avatar renderer.
assert.doesNotMatch(loader, /fine-hood-trim-head-facing\.js/i, 'Fine Hood angle-facing adapter is not bootstrapped');
assert.doesNotMatch(
  avatarPreview,
  /FineHoodTrimHeadOn|fineHoodTrimHeadOn|hobunjiFineHoodTrim|finehood-trim-head-on/i,
  'shared avatar preview contains no Fine Hood angle-gating state'
);
assert.doesNotMatch(
  avatarPreview,
  /hobunjiFineHoodTrimlessMap|renderFineHoodHeadOnPair|fineHoodTrimHeadOnThresholds/i,
  'shared avatar preview contains no trimless Fine Hood render/shader path'
);
assert.match(
  avatarPreview,
  /renderProfileWithWovenPatterns\(renderer, canvas, profile, renderOptions\);[\s\S]{0,80}await renderer\(canvas, profile, renderOptions\);\s*\}\s*return true;/,
  'shared avatar preview renders the authored portrait directly'
);

assert.ok(attachments.includes("registerExternalRootProvider('equippedTool'"), 'tool visuals register in the attachment adapter');
assert.ok(attachments.includes("registerExternalRootProvider('shoulderPets'"), 'shoulder pets register in the attachment adapter');
assert.doesNotMatch(attachments, /drunkenFooting|drunkenHealth/, 'body attachment inheritance is independent of alcohol state');

assert.ok(impact.includes("BODY_CHANNEL = 'ragdoll'"), 'impact publishes a ragdoll body channel');
assert.ok(impact.includes('PlayerBodyTransformComposer?.setChannel'), 'impact uses the composer');
assert.ok(impact.includes('PlayerBodyTransformComposer?.clearChannel'), 'impact clears ownership instead of zeroing shared rotation');
assert.doesNotMatch(impact, /playerMeshRef\s*\.\s*rotation/, 'impact never writes playerMesh rotation');
assert.doesNotMatch(impact, /playerMeshRef\s*\.\s*position/, 'impact never writes playerMesh position');

assert.ok(drunk.includes("BODY_CHANNEL = 'drunk'"), 'drunk gait publishes a drunk body channel');
assert.ok(drunk.includes('const footing = Math.max(0, Number(player.footing) || 0);'), 'drunk gait derives sway from current Footing loss');
assert.ok(drunk.includes('removeTrackedFootTwist'), 'drunk gait removes its previous foot delta before the base solver runs');
assert.ok(drunk.includes('applyTrackedFootTwist'), 'drunk gait composes one tracked foot delta onto the resolved base pose');
assert.ok(drunk.includes('FOOT_TWIST_LIMIT'), 'drunk foot twist has a hard shortest-arc bound below 180 degrees');
assert.doesNotMatch(drunk, /foot\.rotation\.[yz]\s*\+=/, 'drunk foot yaw/roll cannot accumulate frame over frame');
assert.doesNotMatch(drunk, /__drunkBaseRotation/, 'drunk feet do not cache and restore stale base rotations');
assert.doesNotMatch(drunk, /yaw:\s*state\.yaw/, 'drunk body channel never competes with the player facing yaw');
assert.doesNotMatch(drunk, /DRUNK_MAX_YAW_DEG|yawTarget/, 'drunk gait does not synthesize a second whole-body yaw target');
assert.ok(drunk.includes('bodyYawOwnedByFacing: true'), 'debug output exposes that facing exclusively owns body yaw');
assert.doesNotMatch(drunk, /preserveFacingSide/, 'drunk tilt does not request a culling override');

assert.doesNotMatch(alcohol, /registerExternalRootProvider/, 'alcohol integration does not own body attachments');
assert.doesNotMatch(alcohol, /WebGLRenderer\.prototype/, 'alcohol integration no longer owns renderer transforms');
assert.doesNotMatch(alcohol, /__hobunjiDrunkBridgeDevDeps/, 'alcohol integration keeps its dependency adapter private');

console.log('Player body transform composer ownership checks passed.');


// Execute the production tilt math and channel publisher without a WebGL context.
{
  const vm = require('node:vm');
  const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, a + ' != ' + b);
  class Quaternion {
    constructor(x=0,y=0,z=0,w=1) { this.set(x,y,z,w); this.isQuaternion=true; }
    set(x,y,z,w) { Object.assign(this,{x,y,z,w}); return this; }
    clone() { return new Quaternion(this.x,this.y,this.z,this.w); }
    copy(q) { return this.set(q.x,q.y,q.z,q.w); }
    identity() { return this.set(0,0,0,1); }
    normalize() { const n=Math.hypot(this.x,this.y,this.z,this.w)||1; return this.set(this.x/n,this.y/n,this.z/n,this.w/n); }
    invert() { return this.set(-this.x,-this.y,-this.z,this.w); }
    multiply(q) { const {x,y,z,w}=this; return this.set(w*q.x+x*q.w+y*q.z-z*q.y,w*q.y-x*q.z+y*q.w+z*q.x,w*q.z+x*q.y-y*q.x+z*q.w,w*q.w-x*q.x-y*q.y-z*q.z); }
    premultiply(q) { return this.copy(q.clone().multiply(this)); }
  }
  const actor = { health: 100, wind: { x: 1, y: 0, amount: 100 } };
  const channels = new Map();
  const context = {
    THREE: { Quaternion },
    window: {
      Combat: { deps: { player: actor } },
      ResourceSystem: { sampleWindblown(entity, out) {
        if (!entity.wind) return false;
        Object.assign(out, entity.wind); return true;
      } },
    },
    channels,
    setChannel: (name, channel) => channels.set(name, {...channel, quaternion:channel.quaternion.clone()}),
    clearChannel: name => channels.delete(name),
    touchChannel: name => channels.has(name),
  };
  vm.createContext(context);
  const from = composer.indexOf('  const WINDBLOWN_CHANNEL');
  const to = composer.indexOf('  function finite(', from);
  assert(from >= 0 && to > from);
  vm.runInContext(composer.slice(from,to), context);
  for (const [a,b] of [
    ['  function hierarchyWorldQuaternion(', '  function quaternionEulerDegrees('],
    ['  function isDescendantOf(', '  function wrapSignedAngle('],
  ]) vm.runInContext(composer.slice(composer.indexOf(a),composer.indexOf(b)),context);
  vm.runInContext(read('docs/js/rig-transform-layers.js'),context); // Actual shared capture/undo ledger.
  const api = vm.runInContext('({readWindblownTilt,syncPlayerWindblownChannel,composeOtherWindblownTilts,hierarchyWorldQuaternion})',context);
  const pitchFrom = composer.indexOf('  const freeSpinLegsQuaternion');
  const pitchTo = composer.indexOf('  const absoluteLegsParentQuaternion', pitchFrom);
  assert(pitchFrom >= 0 && pitchTo > pitchFrom);
  vm.runInContext(composer.slice(pitchFrom, pitchTo), context);
  const spin = vm.runInContext('absoluteLegsPitchSpin', context);
  const angle = Math.PI / 2;
  const heading = new Quaternion(0, Math.SQRT1_2, 0, Math.SQRT1_2);
  const localPitch = spin(angle, new Quaternion());
  close(localPitch.x, Math.SQRT1_2); close(localPitch.y, 0); close(localPitch.z, 0);
  const worldPitch = spin(angle, heading);
  close(worldPitch.x, 0); close(worldPitch.y, 0); close(worldPitch.z, -Math.SQRT1_2); close(worldPitch.w, Math.SQRT1_2);
  close(heading.y, Math.SQRT1_2); close(heading.w, Math.SQRT1_2);
  assert.match(composer, /absoluteLegsPitchSpin\(bodyDelta\.freeSpinPitch, baseWorldQuaternion\)/, 'recorded limbs use the same actor-local pitch as the body');
  const q = new Quaternion(), debug = {};
  close(api.readWindblownTilt(actor,q), Math.PI/4);
  close(q.x,0); close(q.z,-Math.sin(Math.PI/8)); close(q.w,Math.cos(Math.PI/8));
  actor.wind = { x: 0, y: -1, amount: 50 };
  close(api.readWindblownTilt(actor,q), Math.PI/8);
  close(q.x,-Math.sin(Math.PI/16)); close(q.z,0);
  api.syncPlayerWindblownChannel(false,debug);
  assert.equal(channels.get('windblown-tilt').mode,'additive');
  assert.equal(channels.get('windblown-tilt').space,'world');
  close(debug.windblownPlayerTiltDeg,22.5);
  const firstChannel=channels.get('windblown-tilt');
  api.syncPlayerWindblownChannel(false,debug);
  assert.equal(channels.get('windblown-tilt'),firstChannel,'unchanged wind renews without replacing its channel');
  api.syncPlayerWindblownChannel(true,debug);
  assert.equal(channels.has('windblown-tilt'),false,'absolute pose suppresses wind');
  actor.prone = true;
  assert.equal(api.readWindblownTilt(actor,q),0);
  actor.prone = false;
  actor.wind = null;
  api.syncPlayerWindblownChannel(false,debug);
  assert.equal(channels.has('windblown-tilt'),false,'recovery removes channel');
  // Production non-player composition with the real ledger and world-axis math.
  const node=(parent=null, quaternion=new Quaternion())=>({isObject3D:true,visible:true,parent,quaternion,matrixUpdates:0,updateWorldMatrix(){this.matrixUpdates++;}});
  const scene=node(); scene.isScene=true;
  const otherScene=node(); otherScene.isScene=true;
  const localPlayer=node(scene);
  context.playerMesh=localPlayer;
  context.window.GridTileAccessors={getCurrentArea:()=> 'farm'};
  const yaw=a=>new Quaternion(0,Math.sin(a/2),0,Math.cos(a/2));
  const pitch=a=>new Quaternion(Math.sin(a/2),0,0,Math.cos(a/2));
  const same=(a,b)=>close(Math.abs(a.x*b.x+a.y*b.y+a.z*b.z+a.w*b.w),1);
  const ledger=context.window.ActorRigCompositor;
  const K={PLAYER:'player',NPC:'npc',ENEMY:'enemy',CREATURE:'creature',COMPANION:'companion',MOUNT:'mount',FARM_ANIMAL:'farmAnimal',CORPSE:'corpse',SHOULDER_PET:'shoulderPet'};
  const entries=[];
  let scans=0; // Count how often the compositor asks the shared character catalogue for live rigs.
  context.window.CharacterVisuals={KINDS:K,forEachCharacter(area,visit){scans++;assert.equal(area,'farm');for(const args of entries)visit(...args);}};
  const targets=[];
  for(const kind of [K.NPC,K.ENEMY,K.CREATURE,K.COMPANION,K.MOUNT,K.FARM_ANIMAL]){
    const parent=node(scene,yaw(1.25)),root=node(parent,yaw(-.8));
    const target=kind===K.NPC?node(root,pitch(.18)):root;
    const entity={health:100,wind:{x:1,y:0,amount:100},_npcRunLeanPivot:kind===K.NPC?target:null};
    entries.push([kind,root,entity]); targets.push({target,entity,base:target.quaternion.clone(),world:api.hierarchyWorldQuaternion(target)});
  }
  const foreign=node(otherScene),hidden=node(scene); hidden.visible=false;
  const prone=node(scene),impact=node(scene),locked=node(scene),plain=node(scene),corpse=node(scene),pet=node(scene);
  const wind={x:1,y:0,amount:100};
  entries.push([K.ENEMY,foreign,{wind}],[K.CREATURE,hidden,{wind}],[K.CREATURE,prone,{wind,prone:true}],
    [K.CREATURE,impact,{wind,_impactRagdollPlayback:{}}],[K.NPC,locked,{wind,rec:{id:'locked'}}],
    [K.CREATURE,plain,{}],[K.CORPSE,corpse,{wind}],[K.SHOULDER_PET,pet,{wind}],[K.PLAYER,localPlayer,{wind}]);
  context.window.CharacterActionLocks={isLocked:id=>id==='npc:locked'};
  const extra=node(scene), absolute=ledger.createAbsoluteSession('test-authored-pose');
  assert(absolute.capture(extra,['quaternion']));
  entries.push([K.ENEMY,extra,{wind}]);
  const delta=new Quaternion(0,0,-Math.sin(Math.PI/8),Math.cos(Math.PI/8));
  for(let frame=0;frame<120;frame++){
    const undo=[], report={};
    api.composeOtherWindblownTilts(scene,undo,report);
    assert.equal(report.windblownOtherActors,targets.length);
    assert.equal(report.windblownOtherSkipped,4,'foreign, hidden, locked and absolute owners are skipped');
    for(const {target,world} of targets) same(api.hierarchyWorldQuaternion(target),delta.clone().multiply(world));
    for(const untouched of [foreign,hidden,prone,impact,locked,plain,corpse,pet,localPlayer,extra]) same(untouched.quaternion,new Quaternion());
    const nested=[], nestedDebug={};
    api.composeOtherWindblownTilts(scene,nested,nestedDebug);
    assert.equal(nestedDebug.windblownOtherActors,0,'nested draw cannot acquire an outer pose');
    assert.equal(nested.length,0);
    for(let i=undo.length-1;i>=0;i--)undo[i]();
    for(const {target,base} of targets) same(target.quaternion,base);
    assert.equal(ledger.getDebug().activeRenderPoses,0);
  }
  absolute.release();
  for(const {entity} of targets)entity.wind=null;
  entries.length=targets.length;
  const cleared=[], clearedDebug={};
  const scanCount=scans;
  context.window.ResourceSystem.hasOtherWindblown=()=>false;
  api.composeOtherWindblownTilts(scene,cleared,clearedDebug);
  assert.equal(scans,scanCount,'calm scenes skip even calling the character enumerator');
  assert.equal(cleared.length,0,'recovery leaves no transforms to undo');
  assert.equal(clearedDebug.windblownOtherActors,0);
  console.log('Windblown shared compositor: actor kinds, world direction, absolute ownership, 120 frame rollback and nested renders PASS');
}

// Exercise the resource owner's actual wind eligibility and full-gust writes.
{
  const vm = require('node:vm');
  const player = {health:100,maxHealth:100,stamina:100,maxStamina:100,areaId:'farm'};
  const other = {...player,areaId:'forest'};
  let directionRolls = 0; // Compare gust applications without depending on the chosen heading.
  const context = {performance:{now:()=>1000}, console};
  context.window = {
    Combat:{deps:{player,getCurrentArea:()=> 'forest'}},
    TothalBlizzard:{stormIntensityFor:()=>1},
  };
  vm.runInNewContext(read('docs/js/combat/resource-system.js'),context);
  context.window.GameRandom.random = () => ++directionRolls / 10;
  const rs = context.window.ResourceSystem;
  rs.initEntity(player);
  rs.initEntity(other);
  assert.equal(rs.hasOtherWindblown('forest'),false);
  rs.addAffliction(player,'windblownStamina',10);
  assert.equal(rs.hasOtherWindblown('farm'),false,'the local player has a separate tilt channel');
  rs.addAffliction(other,'windblownStamina',100);
  assert.equal(rs.hasOtherWindblown('farm'),false,'remote areas cannot trigger a character scan');
  assert.equal(rs.hasOtherWindblown('forest'),true);
  let writes = 0, balance = 100; // Count material writes while a full gust is already active.
  Object.defineProperty(other.afflictions,'windblownStamina',{
    get:()=>balance,set(value){writes++;balance=value;},enumerable:true,configurable:true,
  });
  const beforeGust = directionRolls;
  for(let i=0;i<30;i++)rs.tick(other,.125);
  assert.equal(writes,1,'only the first capped gust grant writes the resource');
  assert.equal(directionRolls,beforeGust+1,'the first capped gust still changes direction');
  other.maxStamina=83.75; // Simulates a capacity change during the same capped gust.
  rs.tick(other,.125);
  assert.equal(balance,83.8,'a lower capacity reclamps an active capped gust');
  assert.equal(directionRolls,beforeGust+1,'reclamping does not start a new gust');
  rs.tick(other,.1);
  assert.equal(writes,2,'writes stop again after reaching the lower cap');
  rs.tick(other,1);
  assert.equal(directionRolls,beforeGust+2,'lull and next gust pick a fresh direction');
  rs.removeAffliction(other,'windblownStamina',100);
  assert.equal(rs.hasOtherWindblown('forest'),false,'cleansing removes the need for enumeration immediately');
}
