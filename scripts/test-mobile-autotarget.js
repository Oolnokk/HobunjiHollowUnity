'use strict';
const assert = require('node:assert/strict'); // Verifies executed production targeting and gesture behavior.
const fs = require('node:fs'); // Reads the current production owners.
const vm = require('node:vm'); // Runs browser-owned helpers with deterministic input fixtures.
const game = fs.readFileSync('docs/game.js', 'utf8'); // Source of shared acquisition and target-stick handlers.
const input = fs.readFileSync('docs/js/combat/combat-input.js', 'utf8'); // Source of the mobile preference gate.
function preference(fine, saved = null, brokenStorage = false) {
  const context = { window: { matchMedia: () => ({matches:fine}), Combat:{loadout:{},update(){}},addEventListener(){},dispatchEvent(){} }, document:{readyState:'loading',addEventListener(){}}, localStorage:{getItem(){if(brokenStorage)throw Error('blocked');return saved;},setItem(){}},performance:{now:()=>0},CustomEvent:function(){},console }; // Minimal browser surface for the real combat-input module.
  vm.runInNewContext(input, context);
  return context.window.Combat.input;
}
assert.equal(preference(false).isAutoTargetEnabled(), false, 'fresh mobile starts off');
assert.equal(preference(false, 'false').isAutoTargetEnabled(), false, 'mobile saved off is respected');
assert.equal(preference(false, null, true).isAutoTargetEnabled(), false, 'blocked storage starts off');
assert.equal(preference(false, 'true').isAutoTargetEnabled(), false, 'saved on cannot enable targeting automatically');
const disabledMobile = preference(false, 'true'); // Execute the shipped feature gate, not an enabled fixture.
assert.equal(disabledMobile.autoTargetAvailable, false);
assert.equal(disabledMobile.setAutoTargetEnabled(true), false, 'mobile activation cannot bypass the feature gate');
assert.equal(disabledMobile.autoTargetSettingsSnapshot().preferenceEnabled, false);
assert.equal(disabledMobile.mountAutoTargetSetting(), false, 'disabled setting never mounts or touches DOM');
const desktop = preference(true, 'true'); // Desktop fixture must stay manual regardless of preference changes.
assert.equal(desktop.isAutoTargetEnabled(), false);
desktop.setAutoTargetEnabled(true);
assert.equal(desktop.isAutoTargetEnabled(), false, 'desktop cannot enable assist');

const targetContext = { isDesktop:false,enabled:true,window:{Combat:{input:{autoTargetAvailable:true,isAutoTargetEnabled:()=>targetContext.enabled},attackAlignmentStep:(p,c,dt,o)=>({eligible:Math.abs(Math.atan2(c.y-p.y,c.x-p.x)-o.facing)<=o.halfConeRad,deltaRad:Math.atan2(c.y-p.y,c.x-p.x)-o.facing})},RangedWeapons:{playerLockRangePx:()=>100}},heldMode:'tool',activeTool:'ranged',equipmentSlots:{weapon:'sword',ranged:'bow'},TILE:10,combatConfig:()=>({autoTargetRangeTiles:4}),player:{x:0,y:0},currentArea:'farm',hostileObjects:[],manualAutoTarget:null,meleeAttackTargetLock:null,mobileArchCombatAim:null,currentMeleeAimAngle:()=>0,angleDiff:(a,b)=>Math.atan2(Math.sin(a-b),Math.cos(a-b)),invalidateAutoTargetCache(){} }; // Executes the shared selector against changing actor state.
{ const cycle = {}; vm.runInNewContext(fs.readFileSync('docs/js/auto-target-cycle.js', 'utf8'), { window: cycle }); targetContext.window.AutoTargetCycle = cycle.AutoTargetCycle; } // The real ordering helper game.js loads first.
targetContext.THREE={Vector3:class{set(x,y,z){this.x=x;this.y=y;this.z=z;return this;}applyMatrix4(){return this;}},MathUtils:{degToRad:d=>d*Math.PI/180}};
targetContext.camera={fov:50,aspect:16/9,matrixWorldInverse:{}};
targetContext.resolveAutoTargetAimPoint=(c,out)=>out.set(c.y/10,0,-c.x/10); // Camera faces +x.
targetContext.meleeAttackCurrentlyActive=()=>false;
vm.createContext(targetContext);
function load(start,end) { vm.runInContext(game.slice(game.indexOf(start),game.indexOf(end,game.indexOf(start))),targetContext); }
targetContext.resetAutoTargetCameraTracking=()=>{}; // Selector-only fixture has no camera pose state.
load('      function rangedAutoTargetBlocked()', '      const mobileAutoTargetView');
load('      function autoTargetCandidateValid(', '      function autoTargetVisible(');
load('      function meleeWeaponOut()', '      function commitMeleeAttackFacing(');
load('      function meleeAttackTargetCandidate(', '      function computeAutoTarget(');
load('      function computeAutoTarget(', '      function invalidateAutoTargetCache(');
targetContext.window.Mounts = { isMountedActor: () => targetContext.mounted === true }; // Exercise the mounted gate.
targetContext.mounted = true;
targetContext.activeCameraAzimuthRad = () => Math.PI / 2;
load('      function targetStickWorldAngle(', '      function swapAutoTarget(');
assert(Math.abs(targetContext.targetStickWorldAngle(1,0) + Math.PI/2)<1e-8,'target stick follows rotated camera right');
load('      function swapAutoTarget(', '      function requestMeleeAttackAlignment(');
targetContext.autoTargetVisible = c => !c.blocked;
targetContext.findAutoTarget = targetContext.computeAutoTarget;
const near = {id:'near',health:10,x:15,y:0,areaId:'farm'}; // Initial nearest ranged enemy.
const east = {id:'east',health:10,x:30,y:3,areaId:'farm'}; // Slightly farther directional choice.
const south = {id:'south',health:10,x:0,y:25,areaId:'farm'}; // Stick's south candidate.
targetContext.hostileObjects=[near,east,south];
assert.equal(targetContext.computeAutoTarget(),near);
targetContext.mounted=false;
assert.equal(targetContext.computeAutoTarget(),null,'on-foot ranged lock is cleared');
assert.equal(targetContext.computeAutoTarget(true),null,'on-foot ranged preview is blocked');
assert.equal(targetContext.swapAutoTarget(0),false,'on-foot ranged cannot swap locks');
assert.equal(targetContext.toggleLockOn(),false,'on-foot ranged cannot explicitly acquire a lock');
targetContext.mounted=true;
assert.equal(targetContext.computeAutoTarget(),near,'mounted ranged can acquire again');
assert.equal(targetContext.toggleLockOn(),true,'mounted ranged explicit lock-on succeeds');
assert.equal(targetContext.activeTool,'ranged','mounted lock-on does not switch to melee');
assert.equal(targetContext.toggleLockOn(),false,'explicit lock can be released');
assert.equal(targetContext.computeAutoTarget(),near,'mobile fixture reacquires after release');
targetContext.activeTool='weapon';
assert.equal(targetContext.toggleLockOn(),true,'explicit melee lock still succeeds');
assert.equal(targetContext.toggleLockOn(),false,'melee lock can be released');
targetContext.activeTool='ranged';
assert.equal(targetContext.computeAutoTarget(),near);
east.x=10;
assert.equal(targetContext.computeAutoTarget(),near,'closer entrant does not steal valid lock');
near.x=200;
assert.equal(targetContext.computeAutoTarget(),near,'retreat beyond acquisition range keeps the lock despite closer entrants');
near.blocked=true;
assert.equal(targetContext.computeAutoTarget(),near,'temporary obstruction keeps identity');
near.blocked=false;near.x=15;
near._denHidden=true;
assert.equal(targetContext.computeAutoTarget(),east,'hidden lock reacquires');
east._grehlrBurrowProtected=true;
assert.equal(targetContext.computeAutoTarget(),south,'burrowed lock reacquires');
south.blocked=true;
assert.equal(targetContext.computeAutoTarget(),south,'blocked selected target remains locked');
targetContext.manualAutoTarget=null;
assert.equal(targetContext.computeAutoTarget(),null,'occluded candidates are rejected');
near._denHidden=false;east._grehlrBurrowProtected=false;south.blocked=false;east.x=30;
assert.equal(targetContext.swapAutoTarget(Math.PI/2),true);
assert.equal(targetContext.manualAutoTarget,south,'stick selects indicated enemy');
for(let i=0;i<5;i++)targetContext.swapAutoTarget(Math.PI/2);
assert.equal(targetContext.manualAutoTarget,south,'held direction cannot oscillate between targets');
targetContext.activeTool='weapon';
assert.equal(targetContext.computeAutoTarget(),south,'melee inherits manual selection');
south.health=0;
assert.equal(targetContext.computeAutoTarget(),null,'a kill pauses acquisition');
const killPause=targetContext.window.AutoTargetCycle.killPause;
killPause.tick(killPause.seconds/2);
assert.equal(targetContext.computeAutoTarget(),null,'still paused part way through');
killPause.tick(killPause.seconds);
assert.equal(targetContext.computeAutoTarget(),near,'melee reacquires after the kill pause');
targetContext.mobileArchCombatAim={angle:Math.PI};
assert.equal(targetContext.meleeAttackTargetCandidate(),near,'manual attack aiming preserves target identity without using it as attack authority');
targetContext.mobileArchCombatAim=null;
targetContext.enabled=false;
assert.equal(targetContext.computeAutoTarget(),null,'toggle off clears target');
targetContext.enabled=true;targetContext.isDesktop=true;
assert.equal(targetContext.computeAutoTarget(),null,'desktop ranged stays manual');
assert.equal(targetContext.swapAutoTarget(0),false,'desktop cannot swap an assisted target');

// Verify cycling, wraparound, hostile successor selection, and never replacing desktop lock-on with passive prey.
targetContext.isDesktop=false; targetContext.enabled=true; targetContext.activeTool='ranged';
const leftTarget={id:'left-cycle',health:10,x:-20,y:20,areaId:'farm',state:'idle'}; // Leftmost screen candidate.
const middleTarget={id:'middle-cycle',health:10,x:0,y:20,areaId:'farm',state:'idle'}; // Selected target before player cycling.
const rightTarget={id:'right-cycle',health:10,x:20,y:20,areaId:'farm',state:'chase'}; // Actual pursuing enemy eligible to inherit a fallen lock.
targetContext.activeCameraAzimuthRad=()=>0;
targetContext.hostileObjects=new Set([leftTarget,middleTarget,rightTarget]); // game.js holds hostiles in a Set; an array fixture hid "hostileObjects.filter is not a function".
targetContext.manualAutoTarget=middleTarget;
assert.equal(targetContext.cycleAutoTarget(1),true,'right selects the next visible target');
assert.equal(targetContext.manualAutoTarget,rightTarget);
assert.equal(targetContext.cycleAutoTarget(1),true,'cycling at the right edge wraps to the left');
assert.equal(targetContext.manualAutoTarget,leftTarget);
assert.equal(targetContext.cycleAutoTarget(-1),true,'cycling at the left edge wraps to the right');
assert.equal(targetContext.manualAutoTarget,rightTarget);
targetContext.manualAutoTarget=middleTarget; middleTarget.health=0;
killPause.holds(middleTarget);killPause.tick(killPause.seconds);
assert.equal(targetContext.computeAutoTarget(),rightTarget,'a pursuing enemy inherits a dead target ahead of idle prey');
rightTarget.x=150; targetContext.manualAutoTarget=middleTarget;
assert.equal(targetContext.computeAutoTarget(),rightTarget,'a chasing enemy is eligible anywhere within lock retention range');
rightTarget.x=20; targetContext.isDesktop=true;
vm.runInContext('desktopLockOnActive = true',targetContext);
targetContext.manualAutoTarget=middleTarget;
assert.equal(targetContext.computeAutoTarget(),rightTarget,'desktop lock-on also reacquires chasing enemies');
rightTarget.state='idle'; targetContext.manualAutoTarget=middleTarget;
assert.equal(targetContext.computeAutoTarget(),null,'desktop lock-on releases instead of locking passive prey');
vm.runInContext('desktopLockOnActive = false',targetContext);
targetContext.isDesktop=false; targetContext.manualAutoTarget=null;
assert.equal(targetContext.cycleAutoTarget(0),false,'neutral input never cycles');
// Real 3D distance excludes enemies on another floor and allows overhead enemies inside range.
const overhead={id:'overhead',health:10,x:0,y:0,areaId:'farm',height:3};
const remoteFloor={id:'remote-floor',health:10,x:0,y:0,areaId:'farm',height:31};
targetContext.window.RangedWeapons.actorHitbox=actor=>({center:{x:actor.x/10,y:actor.height||0,z:actor.y/10}});
targetContext.hostileObjects=new Set([overhead,remoteFloor]);
targetContext.activeTool='weapon';
targetContext.currentMeleeAimAngle=()=>Math.PI;
assert.equal(targetContext.autoTargetCandidateValid(remoteFloor,40),false,'flat overlap does not put another floor in range');
assert.equal(targetContext.autoTargetCandidateValid(overhead,40),true,'reachable overhead target remains eligible');
assert.equal(targetContext.computeAutoTarget(),overhead,'an overhead target is not rejected for an arbitrary yaw');
overhead._wildlifeVisualsReleased=true;
assert.equal(targetContext.autoTargetCandidateValid(overhead,40),false,'coarse wildlife with no visuals cannot lock');
overhead._wildlifeVisualsReleased=false;
assert.equal(targetContext.autoTargetCandidateValid(null,Infinity),false,'invalid target is never eligible at infinite range');
targetContext.hostileObjects.delete(overhead);
assert.equal(targetContext.computeAutoTarget(),null,'removed but still healthy object cannot retain lock');
delete targetContext.window.RangedWeapons.actorHitbox;
targetContext.currentMeleeAimAngle=()=>0; // Restore shared fixture before the later desktop acquisition cases.

const handlers = {}; // Captures handlers attached by the real target-stick installation.
const timers = new Map(); // Deterministic hold timer callbacks without sleeping.
let timerId = 0, selectedAngle = null, enabled = true, transitions = 0, buttonHidden = false; // Shared observable gesture results.
const button = {classList:{contains:name=>name==='abt-hidden'&&buttonHidden},style:{},addEventListener:(name,fn)=>handlers[name]=fn,getBoundingClientRect:()=>({left:10,top:10,width:44,height:44}),setPointerCapture(){},releasePointerCapture(){}}; // Only the existing button's required DOM methods.
const gesture = {btnSwapTarget:button,isDesktop:false,window:{Combat:{input:{autoTargetAvailable:true,setAutoTargetEnabled(value){enabled=value;transitions++;}}},addEventListener(){}},document:{hidden:false,body:{appendChild(){}},createElement:()=>({style:{},remove(){}}),addEventListener(){}},mobileAutoTargetEnabled:()=>enabled,targetStickWorldAngle:(x,y)=>Math.atan2(y,x),swapAutoTarget:angle=>{selectedAngle=angle;},syncMobileAutoTargetButton(){},setTimeout:fn=>{timers.set(++timerId,fn);return timerId;},clearTimeout:id=>timers.delete(id)}; // Runs production pointerdown/move/up/cancel lifecycle.
vm.runInNewContext(fs.readFileSync('docs/js/world-action-input-claims.js','utf8'),gesture);
const gestureStart = game.indexOf('      if (btnSwapTarget && !isDesktop)'); // Isolates the real handler block rather than recreating its state machine.
vm.runInNewContext(game.slice(gestureStart,game.indexOf('      const desktopTapWindowMs',gestureStart)),gesture);
const event = id => ({pointerId:id,clientX:32,clientY:32,preventDefault(){},stopPropagation(){}}); // Button-centered pointer fixture.
gesture.window.Combat.input.autoTargetAvailable=false;
handlers.pointerdown(event(99));handlers.pointerup(event(99));
assert.equal(timers.size,0,'unavailable feature cannot begin a gesture even if its button is visible');
assert.equal(transitions,0,'unavailable feature cannot toggle through a stale button');
gesture.window.Combat.input.autoTargetAvailable=true;
handlers.pointerdown(event(1));handlers.pointerup(event(1));
assert.equal(enabled,false,'tap turns assist off');
handlers.pointerdown(event(2));[...timers.values()].forEach(fn=>fn());handlers.pointerup(event(2));
assert.equal(enabled,true,'stationary hold enables without toggling on release');
handlers.pointerdown(event(3));handlers.pointermove({...event(3),clientX:32,clientY:80});
assert.equal(selectedAngle,Math.PI/2,'hold stick forwards live direction');
handlers.pointerup(event(3));assert.equal(enabled,true,'drag release remains enabled');
const beforeCancel=transitions; // A canceled short tap must never change preference.
handlers.pointerdown(event(4));handlers.pointercancel(event(4));
assert.equal(transitions,beforeCancel,'pointercancel never toggles');
handlers.pointerdown(event(5));handlers.pointerdown(event(6));handlers.pointerup(event(6));
assert.equal(transitions,beforeCancel,'second finger cannot steal ownership');
handlers.lostpointercapture(event(5));
assert.equal(timers.size,0,'capture loss clears hold timer');
handlers.pointerdown(event(7));
buttonHidden=true;
handlers.pointerup(event(7));
assert.equal(transitions,beforeCancel,'combat ending during a tap does not toggle the saved preference');
buttonHidden=false;
handlers.pointerdown(event(8));
buttonHidden=true;
[...timers.values()].forEach(fn=>fn());
assert.equal(transitions,beforeCancel,'combat ending before the hold timer does not enable targeting');
assert.equal(timers.size,0,'hidden hold gesture releases its timer');
buttonHidden=false;

// Exercise the actual controller gesture block with simulated selector, binding and stick states.
const stickStart=game.indexOf('        const targetSelectorOpen ='); // Start of the production controller target-ownership decision.
const stickEnd=game.indexOf('        if (gamepadState.primeButtonsOnResume)',stickStart); // Excludes unrelated device action dispatch.
assert(stickStart>=0 && stickEnd>stickStart,'controller target-flick arbitration exists');
const stickTransitions=[]; // Records real target changes from the production gesture.
let stickArchOpen=false; // Simulates menu ownership across open/close transitions.
let stickTargetAvailable=true; // Simulates an unavailable combat lock.
const stickScope={
  rightStickOwner:'camera',rx:0.85,ry:0.1,menuOpen:false,farmEditMode:false,heldControllerArch:false,
  controllerTargetStickLatch:0,controllerCameraX:0.85,controllerCameraY:0.1,
  gamepadState:{primeButtonsOnResume:false},down:new Set(['RightStickRight','RightStickUp']),
  window:{_desktopSelectionArc:{isOpen:()=>stickArchOpen},SocialActionWheel:{isOpen:()=>false},FurniturePlacer:{isOpen:()=>false}},
  mobileAutoTargetEnabled:()=>true,findAutoTarget:()=>stickTargetAvailable?{health:10}:null,
  cycleAutoTarget:(x,y)=>stickTransitions.push([x,y]),
}; // Supplies only the production block's required context.
vm.createContext(stickScope);
vm.runInContext(fs.readFileSync('docs/js/world-action-input-claims.js','utf8'),stickScope);
stickScope.router=stickScope.window.GameplayInputRouter;
function pollTargetStick(owner='camera') {
  stickScope.rightStickOwner=owner;
  vm.runInContext('(()=>{\n'+game.slice(stickStart,stickEnd)+'\n})()',stickScope);
}
pollTargetStick();
assert.deepEqual(stickTransitions,[[0.85,0.1]],'first right flick cycles once');
assert.equal(stickScope.down.size,0,'flick does not fire remapped right-stick buttons');
assert.equal(stickScope.controllerCameraX,0,'flick does not independently turn the camera');
pollTargetStick();
assert.deepEqual(stickTransitions,[[0.85,0.1]],'held stick cannot repeatedly cycle');
stickScope.rx=-0.85; stickScope.down=new Set(['RightStickLeft']); pollTargetStick();
assert.deepEqual(stickTransitions,[[0.85,0.1]],'reversing direction without neutral is still the same gesture');
stickArchOpen=true; pollTargetStick('selection');
stickArchOpen=false; pollTargetStick();
assert.deepEqual(stickTransitions,[[0.85,0.1]],'closing selection menu cannot trigger a held target flick');
stickScope.rx=0; stickScope.ry=0; pollTargetStick();
stickScope.rx=-0.85; stickScope.down=new Set(['RightStickLeft']); pollTargetStick();
assert.deepEqual(stickTransitions,[[0.85,0.1],[-0.85,0]],'neutral then left flick switches target');
stickScope.rx=-0.3; stickScope.controllerCameraX=-0.3; stickScope.controllerCameraY=0.1; stickScope.down=new Set(['RightStickLeft']); pollTargetStick();
assert.equal(stickScope.controllerCameraX,0,'target-owned return-to-neutral does not rotate camera');
assert.equal(stickScope.controllerCameraY,0,'target-owned return-to-neutral suppresses both axes');
assert.equal(stickScope.down.size,0,'releasing the stick cannot trigger a remapped input while it crosses the threshold');
stickScope.rx=0; stickScope.ry=0; pollTargetStick();
stickTargetAvailable=false; stickScope.rx=0.85; stickScope.down=new Set(['RightStickRight']); stickScope.controllerCameraX=0.85;
pollTargetStick();
assert(stickScope.down.has('RightStickRight'),'no target leaves original stick binding available');
assert.equal(stickScope.controllerCameraX,0.85,'no target leaves camera controls intact');

// A remapped world input must outrank target selection until neutral.
stickScope.rx=0; stickScope.ry=0; pollTargetStick();
stickTargetAvailable=true;
stickScope.rx=.85; stickScope.down=new Set(['RightStickRight']);
assert.equal(stickScope.router.routePhysical('interactA','press',{source:'controller:RightStickRight'},()=>true),true);
pollTargetStick();
assert.deepEqual(stickTransitions,[[0.85,0.1],[-0.85,0]],'owned world press cannot cycle targets');
assert.equal(stickScope.down.has('RightStickRight'),true,'world press retains its physical release');
stickScope.router.routePhysical(null,'release',{source:'controller:RightStickRight'});
pollTargetStick();
assert.deepEqual(stickTransitions,[[0.85,0.1],[-0.85,0]],'release cannot trigger a deferred target change');
stickScope.rx=0; stickScope.ry=0; pollTargetStick();
// Contextual arches retain raw physical stick-button state for matching release;
// the final gameplay dispatch separately suppresses new virtual stick presses.
stickScope.heldControllerArch=true; stickArchOpen=true; stickScope.rx=.85;
stickScope.down=new Set(['RightStickRight']); pollTargetStick('ammo selection');
assert(stickScope.down.has('RightStickRight'),'stick-direction opener remains physically held while an arch is open');
assert.deepEqual(stickTransitions,[[0.85,0.1],[-0.85,0]],'arch navigation does not cycle targets');
stickScope.heldControllerArch=false; stickArchOpen=false; stickScope.rx=0; stickScope.ry=0; pollTargetStick();
// A vertical flick retains the same neutral latch and sends both analog axes.
stickScope.ry=-0.85; stickScope.down=new Set(['RightStickUp']); pollTargetStick();
assert.deepEqual(stickTransitions,[[0.85,0.1],[-0.85,0],[0,-0.85]],'vertical flick passes the full direction');
stickScope.rx=0.7; stickScope.ry=-0.7; pollTargetStick();
assert.equal(stickTransitions.length,3,'diagonal reversal without neutral remains latched');
stickScope.rx=0; stickScope.ry=0; pollTargetStick();
stickScope.rx=0.6; stickScope.ry=0.6; pollTargetStick();
assert.deepEqual(stickTransitions[3],[0.6,0.6],'diagonal flick keeps both components');
// The actual wheel handler must only cycle when no held selector/menu owns scrolling.
const wheelStart=game.indexOf('      function handleGameWheel('); // Game wheel priority/target selection function.
const wheelEnd=game.indexOf("      window.addEventListener('wheel'",wheelStart); // End before DOM listeners.
assert(wheelStart>=0 && wheelEnd>wheelStart,'wheel router exists');
const wheelCycles=[]; // Captures wheel-driven target direction.
let wheelZoomCalls=0; // Counts normal zoom fallback for selectors that block target selection.
const reinsZoomCalls=[]; // Captures reins-profile zoom values from the wheel while driving.
const wheelScope={
  heldOverflowSelection:null,
  window:{_desktopSelectionArc:{heldSelectionKind:()=>null,isOpen:()=>false},SocialActionWheel:{isOpen:()=>false},FurniturePlacer:{isOpen:()=>false}},
  menuOpen:false,farmEditMode:false,isDesktop:true,
  potionAction3Press:{down:false},heldRangedCombatInput:null,toolSelectPress:{down:false},desktopHoldKeys:{q:{down:false},e:{down:false},c:{down:false}},
  cutscenePreviewActive:false,dialogueZoomActive:()=>false,mobileAutoTargetEnabled:()=>true,
  cycleAutoTarget:direction=>wheelCycles.push(direction),cameraModeConfig:()=>({}),activeCameraMode:'default',
  desktopControlsConfig:()=>({wheelZoomStep:0.05}),setCameraZoomScale:()=>{wheelZoomCalls++;},s_zoomScale:1,
  reinsCameraActive:()=>false,s_reinsCamera:{zoom:1},setReinsZoomScale:value=>reinsZoomCalls.push(value),
}; // Minimal test of the real wheel logic, not a reimplementation.
vm.createContext(wheelScope);
vm.runInContext(game.slice(wheelStart,wheelEnd),wheelScope);
const wheelEvent=(deltaY)=>({deltaY,preventDefault(){}}); // Supplies synthetic mouse wheel direction.
assert.equal(wheelScope.handleGameWheel(wheelEvent(120),false),true);
assert.equal(wheelScope.handleGameWheel(wheelEvent(-120),false),true);
assert.deepEqual(wheelCycles,[1,-1],'wheel direction cycles targets while locked');
wheelScope.window._desktopSelectionArc.isOpen=()=>true;
wheelScope.handleGameWheel(wheelEvent(120),false);
assert.deepEqual(wheelCycles,[1,-1],'open selection arch prevents target cycling');
assert.equal(wheelZoomCalls,1,'blocked target cycling follows the preexisting zoom fallback');
assert.equal(wheelScope.handleGameWheel(wheelEvent(120),true),false,'capture-phase wheel does not double-consume target cycling');
// While the reins camera profile is active, wheel zoom edits the reins zoom, not the regular one.
wheelScope.window._desktopSelectionArc.isOpen=()=>false;
wheelScope.mobileAutoTargetEnabled=()=>false;
wheelScope.reinsCameraActive=()=>true;
assert.equal(wheelScope.handleGameWheel(wheelEvent(120),false),true);
assert.deepEqual(reinsZoomCalls,[0.95],'wheel while driving adjusts the reins zoom profile');
assert.equal(wheelZoomCalls,1,'wheel while driving leaves the regular zoom untouched');
console.log('controller target cycling, wheel precedence and hostile succession checks passed');

console.log('mobile autotarget preference, acquisition, switching, and gesture checks passed');

function injectedCss(file, nextFunction, extra = {}) {
  const source = fs.readFileSync(file, 'utf8'); // Executes each production style installer, including runtime-only overrides.
  const styles = []; // Captures the styles actually emitted for the gameplay HUD.
  const context = {document:{getElementById(){return null;},createElement(){return {};},head:{appendChild(style){styles.push(style.textContent);}}},...extra}; // Lightweight DOM surface for real injectStyles calls.
  const start = source.indexOf('  function injectStyles()'); // Isolates the real owner's installer without booting unrelated gameplay systems.
  vm.runInNewContext(source.slice(start,source.indexOf(nextFunction,start))+'\ninjectStyles();',context);
  return styles.join('\n');
}
const iconCss = injectedCss('docs/js/action-arch-icons.js','  function report('); // Canonical size owner must supersede all generic arch button sizes.
const layoutDefaults = {btnWeaponSwitch:170,toolBtn:160,itemBtn:150,btnCallMount:140,btnUtilityMenu:130,btnSocialActions:120}; // Live ring defaults, including the previously missed Social Actions control.
function outerCss(angles) {
  return injectedCss('docs/js/social-action-wheel.js','  function buildUi()', {cfg:{wheelRadiusPx:190,mobileOuterAnglesDeg:angles},DEFAULTS:{mobileOuterAnglesDeg:layoutDefaults}});
}
function declaration(css, selector, property) {
  for (const match of css.replace(/\/\*[\s\S]*?\*\//g,'').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!match[1].split(',').some(part=>part.trim()===selector)) continue;
    const entry=match[2].split(';').find(part=>part.trim().startsWith(property+':')); // Parses emitted CSS rather than pinning authored source spelling.
    if(entry)return entry.slice(entry.indexOf(':')+1).trim();
  }
  throw Error('Missing live HUD declaration '+selector+' '+property);
}
function evaluateLength(value, col, outerSize) {
  const expression=value.replace(/!important/g,'').replace(/var\(--outer-control-size\)/g,String(outerSize)).replace(/var\(--col\)/g,String(col)).replace(/px/g,'').replace(/calc\(/g,'('); // Evaluates the generated arithmetic for real phone layout columns.
  return Function('clamp','return '+expression)((min,value,max)=>Math.max(min,Math.min(max,value)));
}
const normalSizeCss=declaration(iconCss,'#toolSelect','--outer-control-size'); // Uses the live 33–46px baseline rather than the obsolete base stylesheet.
const targetWidthCss=declaration(iconCss,'#toolSelect #btnSwapTarget','width'); // Higher-specificity important override must beat #toolSelect button.
const targetHeightCss=declaration(iconCss,'#toolSelect #btnSwapTarget','height'); // Both hit-area dimensions must carry the same scale.
assert(targetWidthCss.includes('!important')&&targetHeightCss.includes('!important'),'target size overrides the runtime important generic rule');
for(const col of [10,12.1875,21.0625,48,80]) {
  const normalSize=evaluateLength(normalSizeCss,col,0); // Real responsive diameter at this layout column size.
  assert(Math.abs(evaluateLength(targetWidthCss,col,normalSize)/normalSize-1.2)<1e-9,'live target width is 20% larger');
  assert(Math.abs(evaluateLength(targetHeightCss,col,normalSize)/normalSize-1.2)<1e-9,'live target height is 20% larger');
}
for(const angles of [layoutDefaults,{btnUtilityMenu:145,btnSocialActions:130}]) {
  const css=outerCss(angles); // Partial authored overrides must retain defaults and derive the target endpoint.
  const resolved={...layoutDefaults,...angles}; // Provides the fixture's effective neighbor positions.
  const right=declaration(css,'#btnSwapTarget','right'); // Captures the actual important placement override that beats style.css.
  const angle=Number(right.match(/cos\(([-\d.]+)deg\)/)?.[1]); // Reads emitted geometry, not the production implementation text.
  assert(right.includes('!important'),'target position joins the runtime ring layout authority');
  assert.equal(resolved.btnSocialActions-angle,Math.abs(resolved.btnUtilityMenu-resolved.btnSocialActions)*1.2,'target follows Social Actions with 20% extra spacing');
}
const labelsCss=injectedCss('docs/js/arch-button-labels.js','  function currentBindings()'); // Runtime label overlay must grow together with the button.
assert(declaration(labelsCss,'#btnSwapTarget .arch-meaning-label','font-size'),'visible target text has its own larger size');
console.log('executed runtime target size, label, and social-ring layout regression checks passed');

const visibilityClasses = new Set(); // Tracks the production control's active and hidden state without a browser renderer.
let visibilityWrites = 0, eligibleTarget = false, visibilityEnabled = true; // Verifies combat transitions and deduplicated DOM updates.
const visibilityAttrs = {}; // Cached accessibility state written by the production sync function.
const visibilityContext = {window:{Combat:{input:{autoTargetAvailable:true}}},btnSwapTarget:{classList:{contains:name=>visibilityClasses.has(name),toggle(name,value){visibilityWrites++;if(value)visibilityClasses.add(name);else visibilityClasses.delete(name);}},getAttribute:name=>visibilityAttrs[name],setAttribute(name,value){visibilityWrites++;visibilityAttrs[name]=value;}},isDesktop:false,mobileAutoTargetEnabled:()=>visibilityEnabled,findAvailableAutoTarget:()=>eligibleTarget?{id:"prey"}:null}; // Isolated live button presentation owner.
const visibilityStart = game.indexOf('      function syncMobileAutoTargetButton()'); // Runs the actual owner rather than mirroring its logic.
vm.runInNewContext(game.slice(visibilityStart,game.indexOf("      window.addEventListener('hobunji-auto-target-change'",visibilityStart)),visibilityContext);
visibilityContext.syncMobileAutoTargetButton();
assert(visibilityClasses.has('abt-hidden'),'mobile target control is hidden without an eligible target');
eligibleTarget=true;
visibilityContext.syncMobileAutoTargetButton();
assert(!visibilityClasses.has('abt-hidden'),'nearby prey exposes the mobile target control before combat');
visibilityEnabled=false;
visibilityContext.syncMobileAutoTargetButton();
assert(!visibilityClasses.has('abt-hidden'),'disabled assist still exposes its toggle while prey is available');
const settledWrites=visibilityWrites; // Repeated movement ticks must not queue redundant DOM mutations.
visibilityContext.syncMobileAutoTargetButton();
assert.equal(visibilityWrites,settledWrites,'unchanged visibility does not rewrite the DOM');
eligibleTarget=false;
visibilityContext.syncMobileAutoTargetButton();
assert(visibilityClasses.has('abt-hidden'),'losing every eligible target hides the control');
eligibleTarget=true;visibilityContext.window.Combat.input.autoTargetAvailable=false;
visibilityEnabled=true; // Even an active deliberate lock must not light up the unavailable mobile control.
const previousPreview=visibilityContext.findAvailableAutoTarget;
visibilityContext.findAvailableAutoTarget=()=>{throw Error('unavailable feature must not scan for targets');};
visibilityContext.syncMobileAutoTargetButton();
assert(visibilityClasses.has('abt-hidden'), 'disabled feature stays hidden even with an eligible target');
assert(!visibilityClasses.has('active'));
assert.equal(visibilityAttrs['aria-pressed'],'false');
visibilityContext.findAvailableAutoTarget=previousPreview;
visibilityContext.window.Combat.input.autoTargetAvailable=true;
visibilityContext.isDesktop=true;
visibilityContext.syncMobileAutoTargetButton();
assert(visibilityClasses.has('abt-hidden'),'desktop never exposes the mobile button');
assert.equal(declaration(labelsCss,'#btnSwapTarget .arch-meaning-label','color'),'#b8b8b8','disabled target label is gray');
assert.equal(declaration(labelsCss,'#btnSwapTarget.active .arch-meaning-label','color'),'#ff6873','enabled target label is red');
console.log('executed eligible-target visibility, on/off colors, and interrupted gesture checks passed');

targetContext.isDesktop=false;targetContext.enabled=false;targetContext.activeTool='ranged';
targetContext.manualAutoTarget=null;targetContext.hostileObjects=[near];near.state='idle';near.health=10;near.blocked=false;
targetContext.gameFrameSerial=100;targetContext.availableAutoTargetCacheFrame=-1;targetContext.availableAutoTargetCacheValue=null;
load('      function findAvailableAutoTarget()', '      function currentPlayerAimAngle()');
assert.equal(targetContext.findAvailableAutoTarget(),near,'disabled ranged assist previews idle prey without requiring aggression');
targetContext.window.Combat.input.autoTargetAvailable=false;
assert.equal(targetContext.findAvailableAutoTarget(),null,'unavailable feature cannot return even a cached candidate');
targetContext.window.Combat.input.autoTargetAvailable=true;
assert.equal(targetContext.manualAutoTarget,null,'availability preview does not select a target while disabled');
assert.equal(targetContext.enabled,false,'availability preview does not enable aiming');
targetContext.activeTool='weapon';targetContext.gameFrameSerial++;
assert.equal(targetContext.findAvailableAutoTarget(),near,'disabled melee assist previews prey using the same attack cone');
near.blocked=true;targetContext.gameFrameSerial++;
assert.equal(targetContext.findAvailableAutoTarget(),null,'blocked prey does not expose the toggle');
near.blocked=false;near.x=50;targetContext.gameFrameSerial++;
assert.equal(targetContext.findAvailableAutoTarget(),null,'out-of-range prey does not expose the melee toggle');
near.x=15;targetContext.equipmentSlots.weapon=null;targetContext.gameFrameSerial++;
assert.equal(targetContext.findAvailableAutoTarget(),null,'an unequipped weapon has no potential autotarget');
console.log('executed disabled-mode prey acquisition preview checks passed');

const lifecycleListeners = {};
const lifecycle = {isDesktop:false,inCombat:false,weaponOut:false,enabled:false,transitions:0,window:{dispatchEvent(event){lifecycleListeners[event.type]?.();},Combat:{input:{autoTargetAvailable:true,setAutoTargetEnabled(value){lifecycle.enabled=value;lifecycle.transitions++;}}}},CustomEvent:function(type){this.type=type;},isPlayerInCombat:()=>lifecycle.inCombat,shoulderSurfCombatStanceActive:()=>lifecycle.weaponOut};
const lifecycleStart = game.indexOf('      let mobileAutoTargetWasInCombat');
vm.createContext(lifecycle);
vm.runInContext(game.slice(lifecycleStart,game.indexOf('      function syncMobileAutoTargetButton()',lifecycleStart)),lifecycle);
function combatTick() { vm.runInContext('syncMobileAutoTargetCombatState()',lifecycle); }
lifecycle.window.Combat.input.autoTargetAvailable=false;
const previousCombatCheck=lifecycle.isPlayerInCombat;
lifecycle.isPlayerInCombat=()=>{throw Error('unavailable feature must not check combat state');};
combatTick();
lifecycle.isPlayerInCombat=previousCombatCheck;
lifecycle.window.Combat.input.autoTargetAvailable=true;
combatTick();lifecycle.inCombat=true;lifecycle.weaponOut=true;combatTick();
assert.equal(lifecycle.enabled,false,'combat entry never enables assist');
lifecycle.enabled=true;combatTick();assert.equal(lifecycle.enabled,true,'explicit activation survives active combat');
lifecycle.inCombat=false;combatTick();assert.equal(lifecycle.enabled,false,'encounter ending switches off');
lifecycle.inCombat=true;combatTick();assert.equal(lifecycle.enabled,false,'next encounter stays off');
lifecycle.enabled=true;lifecycle.weaponOut=false;combatTick();assert.equal(lifecycle.enabled,false,'stowing weapon switches off even while enemies chase');
lifecycle.inCombat=false;combatTick();lifecycle.enabled=true;combatTick();assert.equal(lifecycle.enabled,true,'explicit prey targeting works outside combat');
const gestureListeners={};
gesture.window.addEventListener=(name,fn)=>{gestureListeners[name]=fn;};
vm.runInNewContext(game.slice(gestureStart,game.indexOf('      const desktopTapWindowMs',gestureStart)),gesture);
handlers.pointerdown(event(20));gestureListeners['hobunji-auto-target-combat-end']();
const beforeExitRelease=transitions;handlers.pointerup(event(20));
assert.equal(transitions,beforeExitRelease,'combat exit cancels a pending toggle');
assert.equal(timers.size,0,'combat exit clears hold timer');
console.log('manual activation and combat-exit lifecycle checks passed');

for (const area of ['map_i_den_test','map_i_story_cave']) {
  targetContext.currentArea=area;targetContext.isDesktop=false;targetContext.enabled=true;
  near.areaId=area;near.x=15;near.y=0;near.health=10;near.blocked=false;
  targetContext.hostileObjects=[near];targetContext.equipmentSlots.weapon='sword';
  targetContext.manualAutoTarget=null;
  for (const tool of ['weapon','ranged']) {
    targetContext.activeTool=tool;
    assert.equal(targetContext.computeAutoTarget(),near,`${area}: ${tool} acquires cave resident`);
    near.areaId='map_western_slope';targetContext.manualAutoTarget=null;
    assert.equal(targetContext.computeAutoTarget(),null,'exterior actors never become indoor targets');
    near.areaId=area;
  }
}
console.log('cave resident auto-target acquisition checks passed');

// Desktop/controller Lock-On reuses the same selector: off by default on
// desktop, a toggle acquires what the camera points at, and it releases.
{
  const area = 'map_i_dev_random_ruin';
  Object.assign(targetContext, { currentArea: area, isDesktop: true, enabled: false, activeTool: 'weapon', heldMode: 'tool', manualAutoTarget: null, setActiveTool() {} });
  const ahead = { id: 'ahead', health: 10, x: 40, y: 2, areaId: area };
  const behind = { id: 'behind', health: 10, x: -15, y: 0, areaId: area };
  targetContext.hostileObjects = [ahead, behind];
  assert.equal(targetContext.computeAutoTarget(), null, 'desktop has no target until lock-on is pressed');
  assert.equal(targetContext.toggleLockOn(), true, 'lock-on acquires');
  assert.equal(targetContext.manualAutoTarget, ahead, 'lock-on picks the enemy the camera faces, not the nearer one behind');
  assert.equal(targetContext.computeAutoTarget(), ahead, 'the shared selector keeps the lock');
  assert.equal(targetContext.toggleLockOn(), false, 'pressing again releases');
  assert.equal(targetContext.computeAutoTarget(), null, 'released lock clears the target');
  targetContext.hostileObjects = [behind];
  assert.equal(targetContext.toggleLockOn(), false, 'nothing in front: no lock');
}
console.log('desktop lock-on checks passed');


 // Execute the actual manual ranged friction owner; the fake camera-local transform is identity.
 {
   const c = { now: 0, paused: false, heldMode:'tool', activeTool:'ranged', equipmentSlots:{ranged:'bow'},
     menuOpen:false, dialogueOpen:false, sitInteraction:null, farmEditMode:false, characterViewMode:{enabled:false},
     window:{}, currentArea:'farm', hostileObjects:[], autoTargetRange:()=>100,
     mobileAutoTargetEnabled:()=>c.locked === true, performance:{now:()=>c.now},
     camera:{matrixWorldInverse:{},updateMatrixWorld(){}},
     THREE:{Vector3:class { applyMatrix4(){return this;} }},
     autoTargetCandidateValid:(a,range)=>!!a && a.health>0 && a.areaId===c.currentArea && a.distance<=range && !a.hidden && !a.companion,
     autoTargetVisible:a=>!a.blocked,
     resolveAutoTargetAimPoint:(a,out)=>Object.assign(out,a.point) };
   const start=game.indexOf('      const rangedFrictionView =');
   const end=game.indexOf('      function meleeWeaponOut()',start);
   assert(start>=0 && end>start,'ranged assist production owner exists');
   vm.createContext(c);
   vm.runInContext(game.slice(start,end),c);
   const enemy={id:'enemy',health:10,areaId:'farm',distance:30,point:{x:0,y:0,z:-10}};
   const sample=()=>c.rangedLookFriction();
   assert.equal(sample(),1,'no target means no friction');
   c.hostileObjects=[enemy]; c.now=66;
   assert.equal(sample(),0.5,'centered enemy halves manual camera speed');
   assert.equal(c.rangedFrictionSnapshot().target,'enemy');
   const scanned = c.rangedFrictionSnapshot().scans;
   for(let n=0;n<30;n++) assert.equal(sample(),0.5);
   assert.equal(c.rangedFrictionSnapshot().scans,scanned,'high-rate mouse input never rescans within 65ms');
   enemy.point.x=1; // About 5.7 degrees from center.
   assert(sample()>0.5 && sample()<1,'outer assist feathers smoothly');
   enemy.point.x=2;
   assert.equal(sample(),1,'looking away restores speed before next scan');
   enemy.point.x=0; enemy.blocked=true;
   assert.equal(sample(),1,'obstruction releases friction');
   enemy.blocked=false; enemy.health=0;
   assert.equal(sample(),1,'dead cached target is never assisted');
   enemy.health=10; enemy.point.z=10; c.now+=66;
   assert.equal(sample(),1,'behind-camera target is excluded');
   enemy.point.z=-10; enemy.distance=110; c.now+=66;
   assert.equal(sample(),1,'outside weapon range is excluded');
   enemy.distance=30; c.now+=66;
   assert.equal(sample(),0.5);
   c.locked=true;
   assert.equal(sample(),1,'mounted lock-on does not stack friction');
   c.locked=false;
   assert.equal(sample(),0.5);
   c.activeTool='weapon';
   assert.equal(sample(),1,'melee remains unchanged');
   c.activeTool='ranged'; c.paused=true;
   assert.equal(sample(),1,'pause releases assist');
   c.paused=false; c.currentArea='cave';
   assert.equal(sample(),1,'area change invalidates cached target');
   assert.equal(c.rangedFrictionSnapshot().target,null);
   c.currentArea='farm'; c.menuOpen=true;
   assert.equal(sample(),1,'menu ownership bypasses assist');
   c.menuOpen=false; c.now+=200;
   assert.equal(sample(),0.5,'first look after idle reacquires');
   c.equipmentSlots.ranged='sling'; enemy.distance=110;
   assert.equal(sample(),1,'weapon switch revalidates range immediately');
   c.equipmentSlots.ranged='bow'; enemy.distance=30;
   assert.equal(sample(),0.5);
   c.activeTool='weapon';
   assert.equal(c.rangedFrictionSnapshot().scale,1,'diagnostics do not report stale friction after switching tools');
   assert.match(game,/CAMERA_JOYSTICK_DEG_PER_SEC \* turnMultiplier \* rangedLookFriction\(\)/);
   assert.match(game,/CONTROLLER_LOOK_DEG_PER_SEC \* s_controllerLookSensitivity \* turnMultiplier \* rangedLookFriction\(\)/);
   assert.match(game,/cameraTrackingSpeed = 1\.75/);
 }
