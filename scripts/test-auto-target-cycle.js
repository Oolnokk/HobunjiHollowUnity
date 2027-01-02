#!/usr/bin/env node
'use strict';

// Executes docs/js/auto-target-cycle.js: lock-on cycling over the live hostile Set (the old inline code threw
// "hostileObjects.filter is not a function" inside gameLoop), and checks game.js routes through it.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const win = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../docs/js/auto-target-cycle.js'), 'utf8'), { window: win });
const { next, nextDirectional, manualHudTarget } = win.AutoTargetCycle;

const origin = { x: 0, y: 0 }, right = { x: 1, y: 0 }; // Screen-right is +x.
const a = { x: -2, y: 5 }, b = { x: 0, y: 5 }, c = { x: 3, y: 5 }, far = { x: 9, y: 5 };
const hostiles = new Set([c, far, a, b]); // A Set, in insertion order unrelated to screen order: the real shape.
const all = () => true;

assert.equal(next(hostiles, b, all, origin, right, 1), c, 'right of b is c');
assert.equal(next(hostiles, b, all, origin, right, -1), a, 'left of b is a');
assert.equal(next(hostiles, far, all, origin, right, 1), a, 'cycling right from the rightmost wraps to the leftmost');
assert.equal(next(hostiles, a, all, origin, right, -1), far, 'and left from the leftmost wraps to the rightmost');
assert.equal(next(hostiles, b, x => x !== c, origin, right, 1), far, 'ineligible candidates are skipped');
assert.equal(next(hostiles, b, x => x === b, origin, right, 1), null, 'fewer than two candidates: nothing to cycle to');
assert.equal(next(hostiles, b, all, origin, right, 0), null, 'no direction: no change');
assert.equal(next(hostiles, null, all, origin, right, 1), null, 'no current selection: no change');
const outside = { x: 1, y: 1 };
assert.equal(next(hostiles, outside, x => x !== outside, origin, right, 1), a, 'a selection outside the candidates starts from the leftmost going right');

// Ties on screen position break by distance, then by collection order (stable).
const near = { x: 1, y: 2 }, nearFar = { x: 1, y: 8 }, twinA = { x: 5, y: 5 }, twinB = { x: 5, y: 5 };
const tie = new Set([twinB, nearFar, twinA, near]);
assert.equal(next(tie, near, all, origin, right, 1), nearFar, 'same screen x: nearer first');
assert.equal(next(tie, nearFar, all, origin, right, 1), twinB, 'identical positions: collection order');
assert.equal(next(tie, twinB, all, origin, right, 1), twinA);
// Arrays still work (any iterable).
assert.equal(next([a, b, c], a, all, origin, right, 1), b);

// game.js calls the helper with the live Set rather than array methods on it, and the page loads the helper first.
const game = fs.readFileSync(path.join(__dirname, '../docs/game.js'), 'utf8');
const body = game.slice(game.indexOf('function cycleAutoTarget('), game.indexOf('function requestMeleeAttackAlignment('));
assert.ok(body.includes('window.AutoTargetCycle.next(hostileObjects'), 'cycleAutoTarget uses AutoTargetCycle');
assert.ok(!/hostileObjects\.(filter|indexOf)\(/.test(body), 'no array methods on the hostile Set');
const html = fs.readFileSync(path.join(__dirname, '../docs/index.html'), 'utf8');
assert.ok(html.indexOf('js/auto-target-cycle.js?v=') > 0 && html.indexOf('js/auto-target-cycle.js?v=') < html.indexOf('src="game.js?v='),
  'helper loads before game.js');

// Camera coordinates: negative Z is forward; positive Y is up.
const current = { x: 0, y: 0, z: -5 };
const tree = { x: 0.4, y: 4, z: -5 };
const ground = { x: 3, y: 0, z: 2 };
const leftGround = { x: -3, y: 0, z: -5 };
const below = { x: 0, y: -3, z: -5 };
const group = new Set([tree, ground, current, leftGround, below]);
const point = c => c;
assert.equal(nextDirectional(group, current, all, point, 1, 0), ground, 'sideways skips elevated nearby enemy for ground enemy behind');
assert.equal(nextDirectional(group, current, all, point, 0, -1), tree, 'up selects elevated enemy');
assert.equal(nextDirectional(group, current, all, point, 0, 1), below, 'down selects lower enemy');
assert.equal(nextDirectional(group, current, all, point, -1, 0), leftGround, 'left selects left enemy');
assert.equal(nextDirectional(group, current, c => c !== ground, point, 1, 0), null, 'no suitable direction does not wrap');
assert.equal(nextDirectional(group, current, all, point, 0, 0), null, 'neutral does not switch');
const diagonal = { x: 2, y: 2, z: -5 };
assert.equal(nextDirectional([...group, diagonal], current, all, point, 1, -1), diagonal, 'diagonal honors both axes');
const rayAt = (degrees = 0) => ({origin:{x:0,y:0,z:0}, direction:{x:Math.sin(degrees*Math.PI/180),y:0,z:-Math.cos(degrees*Math.PI/180)}});
const actorAt = degrees => ({x:5*Math.sin(degrees*Math.PI/180),y:0,z:-5*Math.cos(degrees*Math.PI/180)});
const first = actorAt(2), second = actorAt(7);
const crowd = new Set([first,second]);
const focus = (previous, degrees, eligible=all, visible=all) => manualHudTarget(crowd, previous, rayAt(degrees), eligible, point, visible);
assert.equal(focus(null, 0),first,'near-miss aim acquires within narrow cone');
assert.equal(focus(null, -2),null,'outside acquisition cone does not acquire');
assert.equal(focus(first, -2),first,'retention radius is wider');
assert.equal(focus(first, 4),first,'aim between clustered actors does not steal focus');
assert.equal(focus(first, 7),second,'intentional aim at neighbor overrides retention');
assert.equal(focus(first, -9),null,'outside retention cone clears');
assert.equal(focus(first, 2, c=>c!==first),null,'invalid previous target clears');
assert.equal(focus(first, 2, all, c=>c!==first),null,'occluded previous target clears');
assert.equal(manualHudTarget([ground],null,rayAt(),all,point,all),null,'behind-camera enemy cannot acquire manual HUD');
assert.ok(game.includes('cycleAutoTarget(targetFlick.x, targetFlick.y)'), 'controller forwards both flick axes');
{
  const { flick } = win.AutoTargetCycle;
  const run = (samples, allowed = true) => samples.map(([x, ms]) => flick(x, 0, ms, allowed)).filter(Boolean);
  flick(0, 0, 0, true);
  assert.equal(JSON.stringify(run([[0.6, 10], [1, 40], [0.5, 90], [0, 130]])), '[{"x":1,"y":0}]', 'a quick snap out and back switches once');
  assert.deepEqual(run([[1, 200], [1, 600], [0, 640]]), [], 'a held stick is aiming');
  assert.deepEqual(run([[0.3, 700], [0.6, 800], [0.9, 950], [0, 1000]]), [], 'a slow push is aiming');
  assert.deepEqual(run([[0.7, 1100], [0, 1150]]), [], 'a small tap is aiming');
  assert.deepEqual(run([[1, 1200], [0, 1240]], false), [], 'a menu-owned stick never switches');
}
assert.ok(game.includes('window.AutoTargetCycle.manualHudTarget('), 'manual HUD uses independent focus helper');
// Actual hitbox edges count even when the combat-center bearing misses the cone.
const big = {x:0.8,y:0,z:-2};
const box = {min:{x:-0.1,y:-1,z:-2.2},max:{x:1.7,y:1,z:-1.8}};
assert.equal(manualHudTarget([big],null,rayAt(),all,point,all,()=>box),big,'direct body-edge aim acquires despite far-off center');
assert.equal(manualHudTarget([big],null,rayAt(),all,point,all,()=>null),null,'missing hitbox falls back to center cone');
assert.equal(manualHudTarget([big],null,rayAt(),all,point,()=>false,()=>box),null,'body edge cannot bypass visibility');
const foreground = {x:0,y:0,z:-1}, background = {x:0,y:0,z:-4};
const bodies = new Map([[foreground,{min:{x:-0.2,y:-0.2,z:-1.2},max:{x:0.2,y:0.2,z:-0.8}}],[background,{min:{x:-0.5,y:-0.5,z:-4.5},max:{x:0.5,y:0.5,z:-3.5}}]]);
assert.equal(manualHudTarget([background,foreground],null,rayAt(),all,point,all,c=>bodies.get(c)),foreground,'direct overlap initially picks nearer body entry');
assert.equal(manualHudTarget([background,foreground],background,rayAt(),all,point,all,c=>bodies.get(c)),background,'overlapping bodies do not steal retained focus');
assert.equal(manualHudTarget([first,big],first,rayAt(),all,point,all,c=>c===big?box:null),big,'direct body hit wins over retained near miss');
assert.equal(manualHudTarget([big],null,{origin:{x:0,y:0,z:0},direction:{x:0,y:0,z:3}},all,point,all,()=>box),null,'body behind ray cannot acquire');
// Execute the actual game.js HUD owner with the real selection helper. No combat targeting
// query exists in this fixture: any accidental acquisition call fails immediately.
const hudUpdates = []; // Captures presentation only, without touching actor resources.
let now = 100, scans = 0, currentRay = rayAt(); // Deterministic timing and manual camera ray.
const scope = {
  THREE:{Vector3:class {}}, window:{AutoTargetCycle:win.AutoTargetCycle,PlayerVitals:{refreshTargetVitalsHud:c=>hudUpdates.push(c)}},
  menuOpen:false,dialogueOpen:false,sitInteraction:null,farmEditMode:false,characterViewMode:{enabled:false},
  cutscenePreviewActive:false,sceneTransDir:0,currentArea:'farm',gameFrameSerial:1,autoTargetCacheFrame:1,autoTargetCacheValue:null,
  TILE:10,LOCK_ON_ACQUIRE_TILES:10,autoTargetRange:()=>40,hostileObjects:crowd,
  autoTargetCandidatePresent:c=>crowd.has(c),autoTargetCandidateValid:c=>crowd.has(c),
  resolveAutoTargetAimPoint:c=>c,autoTargetVisible:all,performance:{now:()=>now},
  currentPlayerAimRay:()=>{scans++;return currentRay;},currentPlayerInteractionRay:()=>null,
}; // Supplies the real game owner only the dependencies it is allowed to use.
vm.createContext(scope);
const hudStart = game.indexOf('      let manualVitalsTarget = null;'), hudEnd = game.indexOf('      function updateMobileAutoTargetCamera(', hudStart);
assert.ok(hudStart >= 0 && hudEnd > hudStart, 'manual HUD owner is extractable');
vm.runInContext(game.slice(hudStart,hudEnd),scope);
const latest = () => hudUpdates[hudUpdates.length-1];
scope.updateEnemyVitalsAimHud(false);
assert.equal(latest(),first,'live manual aim acquires without lock-on');
now+=10;currentRay=rayAt(7);scope.updateEnemyVitalsAimHud(false);
assert.equal(latest(),first,'HUD scan is throttled between frames');
assert.equal(scans,1,'no repeated candidate scan on hot path');
now+=70;scope.updateEnemyVitalsAimHud(false);
assert.equal(latest(),second,'next scan follows intentional aim');
scope.autoTargetCacheValue=first;scope.updateEnemyVitalsAimHud(false);
assert.equal(latest(),first,'actual cached lock takes precedence');
scope.autoTargetCacheFrame=-1;scope.updateEnemyVitalsAimHud(false);
assert.equal(latest(),second,'invalidated lock cannot reacquire from HUD');
scope.menuOpen=true;scope.updateEnemyVitalsAimHud(false);
assert.equal(latest(),null,'menu clears HUD focus');
scope.menuOpen=false;scope.updateEnemyVitalsAimHud(false);
assert.equal(latest(),second,'resume samples fresh aim');
crowd.delete(second);scope.updateEnemyVitalsAimHud(false);
assert.equal(latest(),null,'despawn invalidates focus immediately between scans');
crowd.add(second);now+=70;scope.updateEnemyVitalsAimHud(false);
assert.equal(latest(),second,'live actor is eligible again');
scope.currentArea='cave';currentRay=rayAt(-2);scope.updateEnemyVitalsAimHud(false);
assert.equal(latest(),null,'area change cannot carry retention across maps');
scope.updateEnemyVitalsAimHud(true);
assert.equal(latest(),null,'pause clears focus');
assert.ok(game.indexOf('updateEnemyVitalsAimHud(paused);') > game.indexOf('updateCameraPosition(); // Paired choreography'), 'HUD owner runs after final camera pose');

// Soft assist: drift to a clearly better opening, respect picks and looking, keep other attackers on screen.
{
  const sandbox = { window: {} };
  require('node:vm').runInNewContext(require('node:fs').readFileSync('docs/js/auto-target-cycle.js', 'utf8'), sandbox);
  const soft = sandbox.window.AutoTargetCycle.soft;
  const s = (distance01, bearingRad = 0, extra = {}) => ({ distance01, bearingRad, visible: true, onScreen: true, opening: false, threat: true, ...extra });
  const pick = (current, others) => soft.choose(current, [current, ...others], c => c);
  const held = s(0.8);
  soft.reset();
  assert.equal(pick(held, [s(0.65, 0.2)]), held, 'a marginally better enemy does not steal the target');
  const close = s(0.2, 0.5);
  assert.equal(pick(held, [close]), close, 'a clearly closer enemy takes over');
  assert.equal(pick(held, [close]), held, 'no second switch inside the cooldown');
  soft.reset();
  const floored = s(0.6, 0.2, { opening: true });
  assert.equal(pick(held, [floored]), floored, 'a prone enemy is an opening');
  soft.reset();
  assert.equal(pick(held, [s(0.1, 0, { threat: false })]), held, 'never drifts from an attacker to passive prey');
  const floating = s(0.9, 1, { cueTier: 1 }), spinning = s(1, 1.2, { cueTier: 2 });
  soft.reset();
  assert.equal(pick(held, [close, floating]), floating, 'a reticle outranks a much closer enemy');
  assert.equal(pick(floating, [close, spinning]), spinning, 'a spinning reticle outranks a floating one, even inside the cooldown');
  assert.equal(pick(spinning, [close, floating]), spinning, 'a lower tier never takes over');
  soft.reset();
  assert.equal(pick(held, [s(0.9, 1, { cueTier: 1, threat: false })]).cueTier, 1, 'a reticle outranks the passive-prey rule');
  soft.reset();
  soft.pin();
  assert.equal(pick(held, [close]), held, 'a deliberate pick is held');
  const frames = n => { for (let i = 0; i < n; i++) soft.watchLook(0, 0.1); };
  frames(20); soft.extendPin(); frames(20);
  assert.equal(pick(held, [close]), held, 'attacking extends the hold');
  frames(10);
  assert.equal(pick(held, [close]), close, 'the hold expires after attacks stop');
  soft.reset(); soft.extendPin();
  assert.equal(pick(held, [close]), close, 'attacking without a deliberate pick holds nothing');
  soft.reset();
  soft.watchLook(0, 0.016); soft.noteAssist(3); soft.watchLook(3, 0.016);
  assert.equal(soft.looking(), false, 'the assist\'s own camera movement is not the player');
  soft.watchLook(20, 0.016);
  assert.equal(soft.looking(), true, 'player camera movement suspends the assist');
  soft.reset();
  soft.watchLook(0, 10, 0.016); soft.noteAssist(0, 12); soft.watchLook(0, 12, 0.016);
  assert.equal(soft.looking(), false, "the assist's own pitch movement is not the player");
  soft.watchLook(0, 20, 0.016);
  assert.equal(soft.looking(), true, 'manual pitch alone suspends pitch assist so the target can be centered');
  assert.ok(soft.CONFIG.pitchDeadZoneRad <= 2 * Math.PI / 180, 'pitch dead zone cannot strand the target far off center');
  soft.reset();
  const bird = {};
  soft.watchLook(0, 0, 0.016); soft.lead(bird); soft.noteAssist(0, 0); soft.watchLook(0.1, -0.2, 0.016);
  const lead = soft.lead(bird);
  assert.ok(lead.held && lead.yaw > 0 && lead.pitch < 0, 'slow fine aim is held as an offset from the target');
  soft.noteAssist(0.1, -0.2); soft.watchLook(0.1, -0.2, 2);
  assert.equal(soft.lead(bird).yaw, lead.yaw, 'the lead stays after input stops');
  assert.equal(soft.lead({}).yaw, 0, 'a new target starts centred');
  soft.lead(bird); soft.noteAssist(0, 0); soft.watchLook(90, 0, 0.016);
  assert.equal(soft.lead(bird).yaw, soft.CONFIG.leadMaxRad, 'a big look is clamped, never a switch or release');
  soft.reset();
  assert.equal(soft.deadZone(0.1, 0.17), 0);
  assert.equal(soft.limitYaw(0.5, [-0.3], 0.6), 0.6 - 0.3, 'turn stops before an on-screen enemy leaves view');
  assert.equal(soft.limitYaw(2, [-0.3], 0.6), 2, 'never parks between enemies with the target left off screen');
  soft.reset();
  assert.equal(pick(held, [s(0.1, 2.5, { cueTier: 2, onScreen: false })]), held, 'an off-screen reticle target never takes over');
  assert.equal(soft.limitYaw(2, [2.5], 0.6), 2, 'already off-screen enemies do not constrain');
}
console.log('Auto-target cycle and manual vitals focus tests passed');
