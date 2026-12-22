#!/usr/bin/env node
'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

const camera = read('docs/js/dev-random-ruin-bootstrap.js');
const motion = read('docs/js/dev-random-ruin-motion-runtime.js');
const coverage = read('docs/js/dev-random-ruin-runtime-coverage.js');
const api = read('docs/tools/debris-ifier/debrisifier-v50-api.js');
const debrisBootstrap = read('docs/tools/debris-ifier/debrisifier-01.js');
const debrisIndex = read('docs/tools/debris-ifier/index.html');
const debrisSource = read('docs/tools/debris-ifier/debrisifier-v50-source.js');
const embeddedTree = JSON.parse(read('docs/tools/debris-ifier/debrisifier-v50-embedded-tree.json'));
const interior = read('docs/js/dev-random-ruin-interior-map.js');
const occupancy = read('docs/js/dev-random-ruin-tile-occupancy.js');
const solvability = read('docs/js/dev-random-ruin-solvability.js');
const dynamicSurfaces = read('docs/js/dynamic-surfaces.js');
const hooks = read('docs/js/dev-random-ruin-prototype-hooks.js');
const renderProxy = read('docs/js/dev-random-ruin-wall-render-proxy.js');
const interactions = read('docs/js/dev-random-ruin-interactions.js');
const inputClaims = read('docs/js/world-action-input-claims.js');
const simplePuzzles = read('docs/js/dev-random-ruin-simple-puzzles.js');
const ropeCore = read('docs/js/rope-core.js'); // The rope swing arithmetic and constants (ROPE_BODY_RADIUS etc.) now live here; the ruin runtime delegates to it.
const cloudFog = read('docs/js/cloud-forest-fog.js');
const gameIndex = require('./classic-script-group-index.js').expandClassicScriptGroups();
const actionPromptUi = read('docs/js/action-prompt-ui.js'); // Shared input-to-arch mapper is no longer implemented inside game.js.
const game = read('docs/game.js');
const climbSystem = read('docs/js/climb-system.js');
const audioSystem = read('docs/js/audio-system.js');

const loadOrder = [
  'dynamic-surfaces.js',
  'dev-random-ruin-config.js',
  'furniture-decal-runtime.js',
  'dev-random-ruin-furniture-pieces.js',
  'dev-random-ruin-hit-puzzles.js',
  'dev-random-ruin-prototype-hooks.js',
  'dev-random-ruin-solid-footprints.js',
  'dev-random-ruin-tile-occupancy.js',
  'dev-random-ruin-solvability.js',
  'dev-random-ruin-interior-map.js',
  'dev-random-ruin-motion-runtime.js',
  'dev-random-ruin-dungeon-chests.js',
  'ruin-melody-glyph-decal.js', // Glyph inscription helper must be loaded before the composer builds its pressure plate.
  'dev-random-ruin-simple-puzzles.js',
  'dev-random-ruin-rope-rewards.js',
  'dev-random-ruin-sanctum.js',
  'dev-random-ruin-interactions.js',
  'dev-random-ruin-glyph-circuits.js',
  'dev-random-ruin-runtime-coverage.js',
].map(name => camera.indexOf(name));
assert(!/if \(!devMode/.test(camera), 'ruin runtime loads for every player so wilderness ruin sites can generate ruins');
assert(/if\(!devModeEnabled\(\)\)return;/.test(interior) && /if \(\(!devModeEnabled\(\)&&!opts\.site\)/.test(interior), 'dev Settings controls stay Dev Mode only; only ruin sites may generate outside Dev Mode');
assert(/dev-random-ruin-interactions\.js\?v=[A-Za-z0-9_-]+/.test(camera), 'ruin interaction adapter must be cache-busted with the arch-priority/popup-list fix');
{
  const refreshStart = interactions.indexOf('function refreshRows(');
  const outsideBranch = interactions.slice(interactions.indexOf('if (!inRuin()) {', refreshStart), interactions.indexOf('prepareSemanticObjects();', refreshStart));
  assert(/if\(hadRows\)\{[\s\S]*clearInteractionPrompts/.test(outsideBranch), 'outside the ruin, the 12.5 Hz row refresh may clear shared prompts only once on exit');
  assert.equal((outsideBranch.match(/clearInteractionPrompts/g) || []).length, 1, 'no unconditional prompt clear may run every tick outside the ruin (it made ordinary prompts flicker)');
}
assert(/dev\-random\-ruin\-simple\-puzzles\.js\?v=[A-Za-z0-9_-]+/.test(camera), 'simple puzzle interior-parity runtime must be cache-busted in the dev bootstrap');
assert(/dev-random-ruin-wall-render-proxy\.js\?v=\w+/.test(camera), 'native ruin render verifier must be cache-busted in the dev bootstrap');
assert(/js\/dev-random-ruin-bootstrap\.js\?v=\w+/.test(gameIndex), 'game page must load the updated ruin bootstrap');
assert(/game\.js\?v=[A-Za-z0-9_-]+/.test(gameIndex), 'game page must load the footprint-aware movement collision');
assert(gameIndex.indexOf('js/area-footprint-blockers.js') >= 0 && gameIndex.indexOf('js/area-footprint-blockers.js') < gameIndex.indexOf('game.js?v='), 'sub-tile footprint registry must load before game.js');
assert(game.includes('window.AreaFootprintBlockers?.blocksBox(currentArea, wx / TILE, wy / TILE, radius / TILE, worldY)'), 'canOccupyAt must test the whole mover square against prop footprints');
assert(/js\/climb\-system\.js\?v=[A-Za-z0-9_-]+/.test(gameIndex), 'game page must cache-bust the shared climb animation used by authored ruin ladders');
assert(loadOrder.every(index => index >= 0), 'ruin bootstrap must load every Random Test Ruin runtime module');
for (let i = 1; i < loadOrder.length; i++) {
  assert(loadOrder[i] > loadOrder[i - 1], 'Random Test Ruin runtime modules must preserve dependency order');
}

assert(interior.includes("const RUIN_TILE_SCALE = 2"), 'generated ruin must retain 2x horizontal cells');
assert(interior.includes("map_i_dev_random_ruin"), 'generated ruin must remain a real session-only interior map');
assert(interior.includes("wallStyle:'cavern'"), 'Random Test Ruin must opt into the existing cavern combat-interior classification');
assert(game.includes("_buildingScenes.get(area)?.wallStyle === 'cavern'"), 'game cavern classification must recognize a session building record with cavern wallStyle');
assert(game.includes("_isCavernBuildingArea(currentArea) && heldMode === 'tool'"), 'cavern interiors must expose normal tool/ranged action-arch buttons on mobile');
assert(interior.includes("materialTexture:'carved_smooth.png'"), 'generated ruin stone must reuse authored brazier stone');
assert(interior.includes('new THREE.Color(0x2a1a0a)'), 'generated ruin may retain the den-colored empty background while geometry stays unlit');
assert(!/new THREE\.(?:AmbientLight|DirectionalLight|PointLight|SpotLight|HemisphereLight)\(/.test(interior), 'Random Test Ruin must not create real Three.js lights');
assert(interior.includes('function applyUnlitRuinMaterials'), 'Random Test Ruin must normalize all generated materials at the runtime boundary');
assert(interior.includes('window.ProceduralFurniture.makePartMaterial'), 'shared ruin stone must use the furniture material authority');
assert(interior.includes("materialTextureIdentity(material).includes('carved_smooth')"), 'V50 carved_smooth stone clones must be recognized even when they no longer share the wall material object');
assert(interior.includes("material.color.getHex?.()===0x545039"), 'V50 RUIN_STONE_FILL fallback must be recognized as legacy stone');
assert(interior.includes('legacyStoneMaterials'), 'material diagnostics must prove no old dark V50 stone texture remains after cliff conversion');
assert(interior.includes('spritePngSurface.makeMaterial(THREE,source.map||null'), 'non-stone lit V50 materials must use the same canonical unlit PNG material factory as cliffs');
assert(interior.includes('remainingLitMaterials'), 'material diagnostics must explicitly count any lit material that escapes normalization');
assert((cloudFog.match(/map_i_dev_random_ruin/g)||[]).length>=2, 'Random Test Ruin must opt into the shared den no-sky and den darkness/lantern classifications');
assert(/js\/cloud-forest-fog\.js\?v=[A-Za-z0-9_-]+/.test(gameIndex), 'test-ruin darkness override must be cache-busted in the game page');
assert(/dev\-random\-ruin\-interior\-map\.js\?v=[A-Za-z0-9_-]+/.test(camera), 'test-ruin generator/runtime changes must be cache-busted in the dev bootstrap');
assert(interior.includes('Solvability.audit'), 'candidate ruins must run the pre-entry solvability audit');
assert(interior.includes('MAX_SOLVABILITY_ATTEMPTS = 6'), 'unsolvable candidates must have a bounded deterministic retry budget');
assert(interior.includes('getLastSolvabilityAudit'), 'rejected seed diagnostics must remain inspectable without devtools');
assert(solvability.includes('function flood('), 'solvability audit must flood-fill actual runtime floor/support reachability');
assert(solvability.includes('canSolvePressurePlate'), 'solvability audit must validate push-block pressure-plate routes');
assert(solvability.includes('const reachable = flood(playerPoint);'), 'sequential push solvability must continue from the player\'s post-push region instead of restarting at the ruin entrance');
assert(solvability.includes('playerPoint = pushSide;'), 'sequential push solvability must carry the chosen interaction side into the next push step');
assert(solvability.includes('canSolveBrazier'), 'solvability audit must validate torch source/carry routes');
assert(solvability.includes('canSolveGlyphGroup'), 'solvability audit must validate required projectile targets');
assert(solvability.includes("bridge ON/OFF sequence reachable in order"), 'solvability audit must validate ordered bridge controls');
assert(solvability.includes('unsolvedMechanisms'), 'solvability audit must reject candidates with puzzle mechanisms that cannot be solved');
assert(interior.includes('linkedSignal?.userData?.solveProgress'), 'projectile glyph solveProgress must drive linked door/platform animation progress');
assert(interior.includes('__devRuinPhysicalDoorBlocker=false') && !interior.includes("id:'devruin-physical-door-'+m.id"), 'generated stone doors must stay on the single aggregate tile-occupancy collision path instead of registering duplicate per-door blockers');
assert(interior.includes("kind:'stoneDoor'") && interior.includes("'Open Stone Door'"), 'ungated stone doors must expose the standard ruin interaction list action');
assert(interior.includes("kind:'transitDoor'") && interior.includes("'Open Hallway Door'"), 'plain hallway exit doors must use the same WorldPopupText interaction-list path as other world objects');
assert(interior.includes('__devRuinTransitDoorState') && interior.includes('updateTransitDoors(dt)'), 'transit doors must own explicit closed/open runtime state so collision matches their visible panel');
assert(/js\/world\-action\-input\-claims\.js\?v=[A-Za-z0-9_-]+/.test(gameIndex), 'shared world-input claim registry must load the selector-priority fix before gameplay dispatch');
assert(interactions.includes("control.claimAction1===true?'action1'") && interactions.includes('registry.setClaims(INPUT_CLAIM_OWNER,claims)'), 'ruin interactions must publish explicit Action 1 ownership into the shared registry while normal game input remains the sole dispatcher');
assert(interactions.includes('const reserved=new Set(') && interactions.includes('const availableSlots=slotActions.filter(action=>!reserved.has(action))'), 'explicit rope/door input claims must reserve their arch slot before generic ruin interactions receive remaining slots');
assert(interactions.includes('entry.nativeInput?null:(fixedIndex>=0?TOUCH_BUTTON_IDS[fixedIndex]:null)'), 'explicit contextual claims must retain the matching physical touch slot');
assert(interactions.includes('const slotActions=SLOT_ACTIONS'), 'nearby ruin interactions must be allowed to occupy Action 1–3 as well as Item Action 1–2 instead of reserving combat slots');
assert(!simplePuzzles.includes("label:'Grab Rope'") && !simplePuzzles.includes('function attachRope(') && !simplePuzzles.includes('function canGrabShaftRope('), 'rope riding is airborne-only and must not claim weapon Action 1');
assert(interior.includes("kind:'transitDoor'") && interior.includes("claimAction1:true"), 'hallway doors must be able to replace weapon Action 1 while nearby');
assert(game.includes("window.DevRandomRuinInteractions?.getActionButtons?.()"), 'normal building-interior action resolution must consume ruin context actions before held attacks/items');
assert(game.includes('const promptInputs = window.ActionPromptUI.resolveWorldPromptInputs(promptButtons, archLayout, lastInputDevice, worldInputForButton)')
  && game.includes('window.ActionPromptUI.createActionArchLayout(btns, heldMode, sitInteraction)')
  && actionPromptUi.includes('function resolveWorldPromptInputs(buttons, archLayout = null, device = getLastInputDevice(), worldInputForButton = null)')
  && actionPromptUi.includes('const physicalSlot = archLayout?.slots?.indexOf(button)'),
  'normal WorldPopupText prompts must resolve semantic inputs through the extracted physical action-arch mapper (behavior covered by test-interaction-prompt-input-colors.js)');
assert(interactions.includes('normalActionBarProvider:true') && interactions.includes('function syncWorldPopup(rows)') && interactions.includes('syncWorldPopup(rows)'), 'ruin interactions must keep the floating WorldPopupText list synchronized directly with proximity/claim updates while the normal action bar owns physical arch layout');
assert(game.includes("window.GameplayInputRouter.canStartSelector(actionId, () => {") && game.includes("const button = equipmentActionButtonForSlot(3)") && game.includes("window.GameplayInputRouter.canStartSelector(actionId, () => equipmentActionButtonForSlot(2)") && inputClaims.includes("return !isClaimed(actionId) && available()"), 'potion/ammo selectors must yield their physical buttons through the canonical router');
assert(inputClaims.includes('hasClaim:isClaimed'), 'shared claim registry must expose the hasClaim semantic consumed by early potion/ammo selector arbitration');
assert(game.includes("dispatchWorldInputClaim(actionId,'press',source)") && game.includes("routeGameplayInput(boundDesktopAction, 'press', 'keyboard:' + event.code, event)") && game.includes("routeBoundGameplayPress('controller', button, 'controller:' + button"), 'keyboard/controller gameplay dispatch must consult world-input claims before weapon actions');
assert(game.includes("routeBoundGameplayPress('desktop', 'Mouse' + e.button, 'mouse:' + e.button, e)"), 'desktop mouse weapon input must consult the same contextual claim registry');
assert(game.includes("dispatchWorldInputClaim(claimInput,'press','touch-arch:' + ev.pointerId)"), 'touch action-arch input must consult the same contextual claim registry');

assert(interior.includes('m.manualFallback=true') && interior.includes("'Raise Stone Platform'") && interior.includes("if(gated)continue;\n        m.manualFallback=true;"), 'only puzzle-free moving daises get a manual Raise/Lower control; puzzle-linked ones move only through their puzzle');
assert(solvability.includes('manual lift fallback reachable'), 'pre-entry audit must understand the simple-mode lift fallback');
assert(!debrisBootstrap.includes('runtimePuzzleBypass?1:'), 'disabled V50 puzzle families must leave mechanisms manual/closed rather than silently auto-solving them');
assert(debrisBootstrap.includes('skip standalone editor startup in embedded gameplay runtime'), 'hidden gameplay V50 must skip standalone editor startup work that is irrelevant to generation');
assert(debrisBootstrap.includes('selfTestNeedle') && debrisBootstrap.includes('selfTestReplacement'), 'standalone startup suppression must be an exact-string embedded patch, not a mutation of protected V50 source');
assert(debrisBootstrap.includes('headless embedded renderer') && debrisBootstrap.includes('window.__debrisEmbeddedRuntime?{setPixelRatio(){}'), 'hidden V50 generation must avoid creating a second WebGLRenderer beside the live game renderer');
assert(debrisBootstrap.includes('disable embedded preview RAF') && debrisBootstrap.includes("if(!window.__debrisEmbeddedRuntime)renderPreview();"), 'hidden V50 generation must not start the standalone preview RAF loop');
assert(debrisBootstrap.includes('headlessEmbeddedPreview: true'), 'embedded transport diagnostics must report headless preview mode');
assert(debrisBootstrap.includes("new XMLHttpRequest()") && debrisBootstrap.includes("request.open('GET', 'debrisifier-v50-source.js', false)"), 'hidden V50 source loading must be parser-blocking so game startup asset traffic cannot starve the generator fetch');
assert(/request\.open\('GET', 'debrisifier-v50-api\.js\?v=[A-Za-z0-9_-]+', false\)/.test(debrisBootstrap) && debrisBootstrap.includes("sourceURL=debrisifier-v50-api.embedded.js"), 'hidden V50 API loading must be synchronous in the same iframe realm as its patched source');
assert(/api\.src = 'debrisifier-v50-api\.js\?v=[A-Za-z0-9_-]+'/.test(debrisBootstrap), 'standalone Debris-ifier usage must retain its ordinary external API script path');
assert(!/if \(embeddedRuntime\) \{\s*fetch\('debrisifier-v50-source\.js'/.test(debrisBootstrap), 'hidden V50 bootstrap must not regress to the starvation-prone async source fetch');
assert(debrisIndex.includes("event?.message||event?.error?.message"), 'hidden generator diagnostics must capture source/API execution errors, not only failed script URLs');
assert(debrisBootstrap.includes("glyphNicheNeedle") && debrisBootstrap.includes("hideDecals:false"), 'simple projectile glyphs must runtime-patch pillar-niche targets to keep their authored decals');
assert(debrisBootstrap.includes("glyphGlowNeedle") && debrisBootstrap.includes('THREE.AdditiveBlending'), 'activated projectile glyph decals must glow through the unlit material path instead of a scene light');
assert(debrisSource.includes("profile:'pillarHoused',hideDecals:true"), 'protected V50 source must retain its original concealed pillar-niche target behavior; the gameplay change belongs only in the runtime patch');
assert(/debrisifier\-01\.js\?v=[A-Za-z0-9_-]+/.test(debrisIndex), 'hidden V50 runtime patch must be cache-busted for deterministic source/API bootstrap');
assert(renderProxy.includes("mesh.userData.runtimeRuinRenderRealm = 'game-scene-source'"), 'V50 source meshes must render directly in the parent game realm');
assert(renderProxy.includes('frustumCulled = true'), 'native ruin source meshes must restore ordinary frustum culling');
assert(renderProxy.includes('nativeSourceMeshCount:') && renderProxy.includes('totalProxyCount: 0'), 'render diagnostics must prove direct-source rendering owns zero duplicate proxy meshes');
assert(renderProxy.includes('glyphDecalSourceCount:') && renderProxy.includes('glowingGlyphDecalSourceCount:'), 'native-source diagnostics must still prove glyph decals exist and enter their glow state');
assert(!renderProxy.includes('cloneGeometry(') && !renderProxy.includes('cloneTexture('), 'native rendering must not clone V50 geometry or textures into a second graph');
assert(!renderProxy.includes('updateMatrixWorld?.(true)') && !renderProxy.includes('copySourceWorldTransform'), 'render hot path must not perform the former proxy scene-wide matrix synchronization');
assert(simplePuzzles.includes('new THREE.InstancedMesh(sharedBoxGeometry(plateSize,.055,plateSize)'), 'safe-path pressure plates must render as one instanced batch instead of one Mesh per cell');
assert(simplePuzzles.includes('const sharedPrimitiveGeometry = new Map()'), 'simple puzzle primitives must share immutable geometry instead of reallocating identical boxes/cylinders/spheres');
assert(simplePuzzles.includes('if(length>maxSafeLength-.02)return null'), 'rope construction must reject spans whose pendulum bottom would pass through the floor');
assert(simplePuzzles.includes('const authoredDoorways=roomDoorways(context,room)'), 'compound puzzle completion must choose onward doors from the current room graph rather than the globally farthest door');
assert(interactions.includes('now-lastInteractionListAt>=80'), 'world interaction row reconstruction must be throttled off the render hot path');
assert(simplePuzzles.includes('now-lastBadgeAt<250'), 'simple puzzle diagnostics must not rewrite DOM every render frame');
assert(simplePuzzles.includes('const GRID_WALL_CLEARANCE = 0.52') && simplePuzzles.includes('const crossMargin = GRID_WALL_CLEARANCE'), 'safe-path pressure plates must stay inside the player-clear hallway lane instead of hugging collision walls');
assert(dynamicSurfaces.includes("const scope = options.scope == null ? null : String(options.scope)"), 'support sampling must support an exact scope filter for pre-entry audits');
assert(interior.includes("hobunji.devRandomRuinPuzzleOptions.v2"), 'simple-mode defaults must use a fresh storage version so old all-on puzzle settings cannot leak forward');
assert(interior.includes("pressurePlate:false") && interior.includes("brazier:false") && interior.includes("stackedObelisk:false") && interior.includes("linkedCubePillars:false") && interior.includes("nestedRoom:false"), 'fragile V50 puzzle families must default off in the simple first pass');
assert(interior.includes("glyphObelisk:true") && interior.includes("safePath:true") && interior.includes("ropeSwing:true") && interior.includes("hallwayTraps:false"), 'simple puzzles retain glyph and rope traversal but permanently retire alternating hallway projectiles');
assert(interior.includes("getRuntimeContext"), 'parent-runtime simple puzzles need the generated scene/metadata context without reaching into V50 internals');
assert(interior.includes('getPuzzleGenerationOptions') && interior.includes('setPuzzleGenerationOptions'), 'simple-mode Settings state must be directly inspectable/persistable for deterministic runtime tests');
assert(interior.includes("checkbox.addEventListener('change'"), 'each simple puzzle checkbox must commit directly instead of depending on delegated Settings events');
assert(interior.includes("DevRandomRuinSimplePuzzles?.ownsPlayerMotion?.()"), 'rope swing / ballistic release must temporarily own player motion without floor reconciliation fighting it');
assert(simplePuzzles.includes("anchorY=ceilingBase+wallHeight-.035"), 'rope anchors must use the authored room ceiling datum instead of floating at a derived mid-room height');
assert(simplePuzzles.includes("dev_ruin_swing_rope_ceiling_mount_"), 'rope traversal must render an explicit ceiling attachment');
assert(game.includes("ropeRide ? 'Jump Off Rope' : 'Dodge'"), 'native Dodge must advertise jump-off during a rope ride');
const dodgeHandler = game.slice(game.indexOf('function performContextAction()'), game.indexOf('function performJumpAction()'));
assert(dodgeHandler.includes('window.DevRandomRuinSimplePuzzles?.releaseActiveRope?.()'), 'native Dodge actually dismounts the active rope');
assert(simplePuzzles.includes('catchAirborneRope, // Called by PlayerJump') && simplePuzzles.includes('function ropeCatchPoint(rope,point)'), 'every ruin rope must be catchable through the PlayerJump airborne route');
assert(!simplePuzzles.includes('tryAutoGrabRope') && simplePuzzles.includes('RopeCore.catchesAirborne(rope,point'), 'only the physical PlayerJump airborne catch attaches the player; no grounded auto-snap or Action 1 grab');
assert(simplePuzzles.includes('ropes.forEach(registerRuinRope)') && simplePuzzles.includes('registerRuinRope(rope)') && simplePuzzles.includes('HangingRopes?.adoptRope?.(rope'), 'all generated and furniture ruin ropes must register the same rope instance for swinging burdens');
assert(simplePuzzles.includes('ROPE_BODY_RADIUS = RopeCore.BODY_RADIUS') && ropeCore.includes('BODY_RADIUS: 0.045') && simplePuzzles.includes('sharedCylinderGeometry(ROPE_BODY_RADIUS,ROPE_BODY_RADIUS,1,8)'), 'rope must render as a thick world-space cylinder rather than a one-pixel THREE.Line');
assert(simplePuzzles.includes('sweptRopePoint') && simplePuzzles.includes('ropeBlockedAt') && simplePuzzles.includes('ROPE_ROUTE_SAMPLES'), 'rope generation, swinging, and release flight must use the shared interior occupancy instead of tunnelling through solids');
assert(simplePuzzles.includes("String(door?.to)===String(hall.id)") && simplePuzzles.includes('approachAtMin'), 'safe-path reveal pedestal must derive the player-approach side from the actual room-to-hall doorway rather than always using the low-coordinate end');
assert(simplePuzzles.includes('ROPE_DESTINATION_RISE = .78') && simplePuzzles.includes('ROPE_GRAB_ABOVE_LAUNCH = .86'), 'rope traversal must visibly separate the unreachable destination height from the reachable launch-side grip height');
assert(simplePuzzles.includes('topRise:COMPOUND_ELEVATOR_TOP_RISE'), 'compound rope/elevator landing must start above ordinary step height so the rope has an obvious traversal purpose');
assert(simplePuzzles.includes('nearestGeneratedStoneDoorMechanism(context,doorway)') && simplePuzzles.includes('reusesGeneratedDoor:!!generatedMechanismId'), 'ossuary/chord locks must reuse the generated doorway mechanism instead of stacking a second blocking door over it');
assert(simplePuzzles.includes("window.DevRandomRuin?.setMechanismTarget?.(module.generatedMechanismId,module.targetOpen?1:0)"), 'ossuary completion must open the same generated stone door that visually seals the room');
assert(interior.includes('mechanism.externalTarget=normalized') && interior.includes('if(hasExternalTarget)'), 'explicit modular door unlocks must override stale V50 puzzle signals and drive visible mechanism progress');
assert(simplePuzzles.includes("playObjectSfxKey?.('puzzleComplete')") && simplePuzzles.includes('playStoneUnlockKchunk();'), 'four-note completion must play an unmistakable low stone unlock cue');
assert(simplePuzzles.includes("recordModulePlacement('timedMelodyTrigger'") && simplePuzzles.includes('notes:melody'), 'the retired chord collection must be replaced by a one-trigger timed melody module');
assert(simplePuzzles.includes("mesh.name='dev_ruin_rope_lava'") && simplePuzzles.includes('PlanarSurfaces.createLavaMaterial') && read('docs/js/planar-surfaces.js').includes("textureUrl: 'assets/textures/wibbly_surface.png'"), 'rope fall/burn zones must be visibly represented by the existing animated water surface treatment recolored as lava');
assert(read('docs/js/planar-surfaces.js').includes("HobunjiDrenkirraPellet?.sfx?.acidSizzle") && simplePuzzles.includes('PlanarSurfaces.playLavaSizzle()'), 'visible lava contact must reuse the Drenkirra pellet acid-sizzle cue');
assert(!simplePuzzles.includes("recordModulePlacement('projectileHallwayTrap'") && !simplePuzzles.includes('spawnTrapProjectile(') && !simplePuzzles.includes('updateHallwayTraps('), 'fireball/poison-dart obstacle courses must neither generate nor tick');
assert(simplePuzzles.includes("recordModulePlacement('timedMelodyTrigger'") && simplePuzzles.includes('set.session=composer.createSession(song') && simplePuzzles.includes('set.session?.step(dt,down)') && simplePuzzles.includes("window.addEventListener('hobunji-kurraya-puzzle-note'"), 'timed melody triggers must work in hallways and rooms with plate-gated instrument notes');
assert(simplePuzzles.includes('RuinMelodyGlyphDecal?.create?.(') && simplePuzzles.includes('notes:melody') && simplePuzzles.includes('advanceGlyphGlow?.('), 'the exact generated timed score must create in-world Scratchbone clues with animated light');
assert(camera.includes('ruin-melody-glyph-decal.js?'), 'load the procedural inscription renderer before the ruin composer');
assert(simplePuzzles.includes("recordModulePlacement('stoneCanopy'"), 'stone canopies must exist as independent modules instead of rope-only geometry');
assert(simplePuzzles.includes("recordModulePlacement('sarcophagusSpawner'"), 'sarcophagus skeleton spawners must exist as independent modules');
assert(simplePuzzles.includes("recordModulePlacement('lockableStoneDoor'"), 'lockable room doors must exist as independently wired modules');
assert(simplePuzzles.includes("recordModulePlacement('ceilingProjectileGlyph'"), 'ceiling projectile targets must exist as independent trigger modules');
assert(simplePuzzles.includes("recordModulePlacement('cyclingElevator'"), 'cycling elevators must exist as independent sunken-floor modules');
assert(simplePuzzles.includes('buildSwappableHallwayModules'), 'generic hallway slots must be able to choose non-trap modules');
assert(simplePuzzles.includes("recordModulePlacement('hallwayGlyphGate'"), 'the reusable ceiling glyph must also be eligible as a hallway replacement module');
assert(simplePuzzles.includes("buildCyclingElevatorModule(context,room,{region:outermostSunkenRegionForRoom(context,room),ambientLift:true,startActive:true"), 'cycling elevators must also be eligible as standalone traversal machinery');
assert(simplePuzzles.includes('installModularProjectileHook'), 'reusable canopies and ceiling glyphs must share one ranged-projectile collision seam');
assert(simplePuzzles.includes('buildBalconyRopeElevatorComposer'), 'the long balcony/rope/elevator possibility must be composed from reusable modules');
assert(simplePuzzles.includes('occludePoint') && simplePuzzles.includes('crossX') && simplePuzzles.includes('crossZ'), 'a composed balcony canopy must size itself from the real balcony-to-target ray rather than being decorative only');
assert(simplePuzzles.includes('buildSunkenRoomShell'), 'the lower ossuary must use a reusable sunken-room shell rather than bespoke full-sequence geometry');
assert(simplePuzzles.includes("window.MinionCombat?.makeEntity?.({") && simplePuzzles.includes("speciesId:'harlyao-skeleton'"), 'sarcophagus modules must spawn the existing Harlyao Skeleton Minion class');
assert(simplePuzzles.includes('spawnedMinions:new Set()') && simplePuzzles.includes('disposeSpawnedMinion(entity)'), 'sarcophagus-spawned minions must be owned and torn down by the generated ruin run');
assert(game.includes('c.surfaceYOverride?.()') && simplePuzzles.includes('creature.surfaceYOverride=()=>'), 'sarcophagus Minions must render against live ruin DynamicSurfaces instead of the flat building grid');
assert(simplePuzzles.includes('state===ownerState') && simplePuzzles.includes('ownerState.sarcophagusModules.includes(module)'), 'late async skeleton spawns must not leak across ruin rerolls');
assert(simplePuzzles.includes('notes:melody') && simplePuzzles.includes("const scoreId='ruin:'")
  && simplePuzzles.includes('composer.generate(scoreId,') && simplePuzzles.includes('state.context?.tier')
  && simplePuzzles.includes('song.notes.map(note=>note.index)'),
  'every ruin melody must derive its score from a stable seed and ruin tier, then display the exact Scratchbone notes');
assert(audioSystem.includes('playGeneratedStoneKchunk'), 'four-note completion must expose a generated placeholder kchunk until a recorded cue replaces it');
assert(simplePuzzles.includes('opensUpstairsMechanism') && interior.includes('setMechanismTarget'), 'compound lower-room completion must be able to open an ordinary generated stone door upstairs');
assert(simplePuzzles.includes('onwardGeneratedStoneDoorMechanism') && simplePuzzles.includes('const authoredDoorways=roomDoorways(context,room)'), 'compound completion must choose an onward door only from the current room graph');
assert(simplePuzzles.includes('holsterRopeEquipment') && simplePuzzles.includes('putAwayHeldEquipment({silent:true})'), 'grabbing a rope must silently put away the current weapon/tool');
assert(simplePuzzles.includes('restoreHeldToolSnapshot') && simplePuzzles.includes('restoreRopeEquipment()'), 'rope release/fall/clear must restore the exact held tool snapshot');
assert(game.includes("DevRandomRuinSimplePuzzles?.releaseActiveRope?.()"), 'the canonical Dodge/context action must release an attached ruin rope');
assert(interactions.includes("nativeInput:row.nativeInput===true"), 'fixed Dodge rope input must remain a prompt-only native action in the normal action-bar provider');
assert(!interactions.includes("window.addEventListener('keydown'") && !interactions.includes("document.addEventListener('pointerdown'"), 'ruin interactions must not install a second keyboard/touch dispatcher on top of normal game input handling');
assert(interior.includes('devRandomRuinPuzzleOptions'), 'Random Test Ruin Settings must expose the collapsed puzzle-generation panel');
assert(interior.includes('data-ruin-puzzle-option'), 'puzzle-generation panel must render per-family checkboxes');
assert(interior.includes('devRandomRuinMaxPuzzlesPerRoom'), 'puzzle-generation panel must expose a per-room puzzle cap');
assert(interior.includes("DEFAULT_DARKNESS_SETTINGS = Object.freeze({ enabled:false, severity:1 })"), 'Random Test Ruin darkness must default off while retaining full authored severity');
assert(interior.includes('devRandomRuinDarknessEnabled') && interior.includes('devRandomRuinDarknessSeverity'), 'Random Test Ruin Settings must expose a darkness toggle and severity slider');
assert(interior.includes('getDarknessSettings'), 'Random Test Ruin must expose its live darkness settings to the shared lighting authority');
assert(cloudFog.includes("window.DevRandomRuin?.getDarknessSettings?.()"), 'shared enclosed lighting must consult the Random Test Ruin override');
// Execute the actual darkness policy with the production profile compiler and constants,
 // rather than requiring the pre-mist ternary expression to remain verbatim.
const darknessScope={window:{DevRandomRuinLichThemes:{activeTheme:()=>theme},DevRandomRuin:{getDarknessSettings:()=>settings}},THREE:null};
let theme='hronal',settings={enabled:false,severity:.5};
const darknessCode=cloudFog.slice(cloudFog.indexOf('  function enclosedDarknessOverlayAlpha('),cloudFog.indexOf('  function enclosedDarknessKind('));
const profileCode=cloudFog.slice(cloudFog.indexOf('  const DUNGEON_MIST_DEFAULTS ='),cloudFog.indexOf('  function dungeonMistSnapshot('));
const policy=new Function('window','dungeonMistEnabled','DEN_DARKNESS_OVERLAY_ALPHA','clamp01','finiteOr',profileCode+'\n'+darknessCode+'\nreturn enclosedDarknessOverlayAlpha("map_i_dev_random_ruin");');
const clamp=value=>Math.max(0,Math.min(1,Number(value)||0));
const sample=enabled=>policy(darknessScope.window,enabled,.91,clamp,(value,fallback)=>Number.isFinite(Number(value))?Number(value):fallback);
for(const [tradition,on,off] of [['hronal',.24,.91],['tothal',.22,.73],['kanthic',1,1]]){
  theme=tradition;settings={enabled:false,severity:.5};
  assert.strictEqual(sample(true),on,'mist-on darkness follows '+theme);
  assert.strictEqual(sample(false),off,'mist-off restores authored darkness for '+theme);
  settings.enabled=true;
  assert.strictEqual(sample(true),on*.5,'dev severity scales mist-on darkness');
  assert.strictEqual(sample(false),off*.5,'dev severity scales mist-off darkness');
}
assert(cloudFog.includes('refreshLightingOverlay'), 'test lighting controls must be able to redraw the existing lighting overlay immediately');
assert(interior.includes('puzzles:singleVestibule?{') && interior.includes('...Object.fromEntries(Object.keys(puzzleOptions).map(key=>[key,false]))')
  && interior.includes('...(nativeSoloType?{[nativeSoloType]:true')
  && interior.includes('}:puzzleOptions,') && interior.includes('const puzzleOptions=readPuzzleGenerationOptions()'),
  'Normal V50 single-room entries remain puzzle-free; only a chosen dev-lab fixture enables a native V50 puzzle, while multi-room ruins keep their saved options');
assert(!interior.includes('devruin-wall-${object.id}'), 'wall meshes must not register object-wide blockers');
assert(!interior.includes('devruin-solid-${o.id}'), 'solid furniture must not register object-wide blockers');
assert(interior.includes("d.activatorType === 'stackedObelisk' || d.activatorType === 'linkedCubePillars'"), 'rotating cube towers must join the authoritative solid-object occupancy set');
assert(interior.includes("object.userData.blockerPurpose = 'puzzle_tower_' + d.activatorType"), 'tower collision sources must remain identifiable in Pixel Probe occupancy diagnostics');
assert(interior.includes("d.squarePillarHousing || d.hiddenActivatorMount === 'pillarNiche'") && interior.includes("'puzzle_target_pillar'"), 'a glyph target recessed into a pillar must retain the ordinary pillar collision envelope');
assert(interior.includes('const occlusionMeshes=[]') && interior.includes('occlusionMeshes,'), 'generated walls, door frames, and pillars must join the normal map_i_* camera boom obstruction list');
assert(interior.includes("promptRoot:e.segment") && interior.includes("touchIcon:'↻'"), 'linked cube controls must expose explicit cube-level world prompt anchors and touch input');
assert(interior.includes("promptRoot:topSegment||a"), 'stacked rotating obelisks must anchor their world prompt above the cube tower');
assert(interior.includes('range:Number.isFinite(Number(control.range))'), 'per-control interaction range must survive the base provider export');
assert(interactions.includes('control.promptRoot || control.object'), 'shared ruin interactions must honor explicit tower prompt anchors');
assert(interactions.includes('horizontalDistanceToOwner'), 'tower interaction range must be measured from the physical object footprint rather than only its origin');
assert(interactions.includes("['simple', window.DevRandomRuinSimplePuzzles]"), 'simple runtime controls must join the same WorldPopupText interaction provider list');
assert(interactions.includes("typeof control.onHoldStart") && interactions.includes("onHoldEnd"), 'ruin input claims must support held rope brake/adjust controls');
assert(game.includes("dispatchWorldInputClaim(actionId,'release',source)") && game.includes("routeGameplayInput(null, 'release', 'controller:' + button)") && game.includes("routeGameplayInput(null, 'release', 'keyboard:' + event.code, event)"), 'normal keyboard/controller input release must pair with held ruin interaction claims');
assert(game.includes("dispatchWorldInputClaim(_claimedInputAction,'release'") || game.includes("dispatchWorldInputClaim(_claimedInputAction"), 'normal touch arch must pair claimed world-interaction press/release without a ruin-only pointer listener');
assert(simplePuzzles.includes("'burningHealth',GRID_BURNING"), 'unsafe path plates must apply the existing Burning Health affliction');
assert(!simplePuzzles.includes('HALL_FIRE_BURNING') && !simplePuzzles.includes('HALL_POISON') && !simplePuzzles.includes('dev_ruin_hall_projectile_'), 'retired fireball/poison-dart hallway emitters must not apply afflictions or create projectiles');
assert(simplePuzzles.includes('safePathCells') && simplePuzzles.includes('GRID_REVEAL_MS'), 'safe-path grids must generate one continuous route and reveal it only temporarily');
assert(simplePuzzles.includes('devRandomRuinMandatoryTraversal') && simplePuzzles.includes('usedHallways.add(hall.id)'), 'safe-path grids must occupy a required hallway crossing rather than a bypassable room-center square');
assert(simplePuzzles.includes('updateAttachedRope') && simplePuzzles.includes('ROPE_GRAVITY') && ropeCore.includes('rope.omega'), 'rope traversal must use a real pendulum state rather than teleporting between platforms');
assert(inputClaims.includes("'Hold to Stop / Adjust Rope'"), 'shared rope control projection labels the held brake/adjust action');
assert(simplePuzzles.includes('adjustmentIntent(rope)'), 'the ruin routes held adjustment into RopeCore');
{
  const RC=require('../docs/js/rope-core.js'); // Exercise the real adjustment math instead of pinning its clamp implementation.
  const rope=RC.create({anchor:{x:2,y:4,z:2},length:2.2,maxLength:2.5,angle:.4});
  rope.braking=true;rope.omega=1;
  RC.stepAttached(rope,{forward:1,side:0,cameraYaw:1},.05);
  assert(rope.yaw===1 && rope.length<2.2 && rope.omega===0,'held rope braking allows camera reorientation and length adjustment while clearing momentum');
}
assert(simplePuzzles.includes('player?.inputX') && simplePuzzles.includes('player?.inputY') && simplePuzzles.includes('player?.inputStrength'), 'rope pumping/reorientation must consume the game-published movement intent rather than velocity the rope runtime zeroes');
assert(simplePuzzles.includes('doorwayCrossing') && simplePuzzles.includes("activateCheckpoint('ruin-entry'"), 'ruin entry and every doorway must feed session checkpoint tracking');
assert(game.includes("function respawnPlayer(reason = 'death')") && game.includes("window.DevRandomRuinSimplePuzzles?.respawnAtCheckpoint?.(reason)"), 'canonical respawnPlayer must offer every death source to the active ruin checkpoint before mine/totem/farm recovery while preserving its diagnostic reason');
assert(simplePuzzles.includes("if(!inRuin()||!state?.checkpoints?.active||!deps?.player)return false"), 'ruin checkpoint override must refuse deaths after the player has left the ruin');
assert(!simplePuzzles.includes('Combat.init.__devRandomRuinCheckpointWrapped') && !simplePuzzles.includes('PlayerVitals.init.__devRandomRuinCheckpointWrapped'), 'simple checkpointing must not stack fragile death-init wrappers around canonical respawn');
assert(simplePuzzles.includes("removeAffliction(player,id") && simplePuzzles.includes("player.health=Math.max(1,Math.round"), 'checkpoint respawn must clear lethal buildup and restore half Health');
assert(!simplePuzzles.includes('HALL_SHOT_PERIOD') && !simplePuzzles.includes('station.side *= -1'), 'the rejected repeating projectile obstacle course must not remain in the simulation');
assert(simplePuzzles.includes('DS.addBeforeRenderClient(update)'), 'simple puzzles must share the game frame authority instead of starting their own RAF loop');
assert(interior.includes('TileOccupancy.create'), 'ruin must create the shared tile occupancy snapshot');
assert(interior.includes('getOccupancySnapshot'), 'ruin must expose the exact gameplay snapshot to diagnostics');
assert(occupancy.includes("const BLOCKER_ID = 'devruin-tile-occupancy'"), 'tile occupancy must own one aggregate gameplay blocker');
assert(occupancy.includes('if (!model.floorSet.has(tileKey)) result.add(tileKey);'), 'wall rasterization must place wall collision on the non-floor side');
assert(occupancy.includes('dataset.ruinFog = \'disabled\''), 'test ruin Map renderer must explicitly reveal the entire interior');
assert(occupancy.includes("'#e74c3c'"), 'Map renderer must draw blocked tiles red');
assert(occupancy.includes("'#35c96f'"), 'Map renderer must draw activator tiles green');
assert(occupancy.includes("'#3498db'"), 'Map renderer must draw mechanism tiles blue');
assert(occupancy.includes('doorIsClosed'), 'door collision must use logical open/closed state instead of rendered height');
assert(occupancy.includes('function doorTiles(door, model)') && occupancy.includes('const runMin = alongX ? box.min.x : box.min.z'), 'closed door collision must rasterize the full visible doorway run instead of falling back to one center tile');
assert(occupancy.includes('syncGridCollision(model)') && occupancy.includes('tile.type = blocked ? model.solidType : baseType'), 'generated blockers must stamp the ordinary interior grid so player/creature movement, dodge/lunge, and swept knockback share one collision authority');
assert(interior.includes('function positionInfo(px,py') && !interior.includes('blocker:DS.blockerAt(x,z,{radius:PLAYER_RADIUS'), 'ruin player reconciliation must not run a second post-movement horizontal blocker pass after the normal interior grid has resolved collision');
assert(interior.includes('grid:ruin.grid') && interior.includes("ROCK??'rock'"), 'ruin occupancy must mutate the actual registered map_i_* grid using the normal solid tile type');
assert(occupancy.includes('nearestFloorAnchor'), 'mechanism diagnostics must use compact logical anchor tiles');
assert(interior.includes('transitDoors:ruin.transitDoors'), 'transit doors must join the shared tile occupancy snapshot');
assert(hooks.includes('base interior adapter owns state, animation, prompt, and collision') && !hooks.includes('door.userData.__devRuinTransitDoorState = state'), 'prototype hooks must not overwrite the base interior transit-door state with a second animation/collision owner');
assert(interior.includes('motion === \'elevatorPushBlock\''), 'elevator push blocks must join dynamic tile occupancy');
assert(!interior.includes('if (d.elevatorWellSocket) furnitureBlockers.push(object);'), 'low elevator-well rims must not become full-height 2D blockers that prevent stepping onto moving platforms');
assert(renderProxy.includes("data.previewMotion?.type === 'stoneDoor'"), 'native render verifier must discover stone-door meshes');
assert(renderProxy.includes("add(mesh, 'doorArch', object)"), 'native render verifier must include complete stone arch frames');
assert(renderProxy.includes('normalizeDoorAssemblies'), 'door panels must be aligned to their matching arch and floor');
assert(renderProxy.includes("add(mesh, 'activator', object)"), 'native render verifier must discover linked activator meshes');
assert(renderProxy.includes('visibleDoorSources'), 'mobile diagnostics must expose visible native door coverage');
assert(renderProxy.includes('visibleActivatorSources'), 'mobile diagnostics must expose visible native activator coverage');
assert(renderProxy.includes("mesh.userData.runtimeRuinRenderRealm = 'game-scene-source'"), 'generated V50 geometry must remain the directly rendered game-realm source');
assert(renderProxy.includes('allNativeMainRealmMaterials'), 'native render diagnostics must prove source materials belong to the game THREE realm');
assert(renderProxy.includes('litSourceMaterials:'), 'native render diagnostics must expose any accidentally relit source materials');
assert(!renderProxy.includes('new THREE.Mesh(geometry, material)'), 'native render verifier must not allocate a duplicate visible mesh graph');
assert(interior.includes('tools/debris-ifier/index.html?devRuntime=1'), 'hidden generator must request embedded V50 runtime mode');
assert(interior.includes('await enterRuin(opts.canEnter); updateBadge();'), 'generate must await the actual ruin transition midpoint before reporting success');
{
  // Exercise the actual scene-switch callback with a delayed transition, not a string-only assertion.
  const start=interior.indexOf('  function enterRuin(canEnter) {');
  const end=interior.indexOf('  function leaveRuin() {',start);
  assert(start>=0&&end>start);
  let stillInCave=true,midpoint=null,detaches=0;
  const enter=vm.runInNewContext(interior.slice(start,end)+'\nenterRuin',{
    ruin:{spawn:{x:0,z:0}},runSceneTransition:callback=>{midpoint=callback;},
    playerSceneObjects:()=>[{}],detach:()=>{detaches++;},
  });
  enter(()=>stillInCave);
  assert.equal(typeof midpoint,'function');
  stillInCave=false;
  assert.throws(()=>midpoint(),/left the cave entrance/);
  assert.equal(detaches,0,'an abandoned cave generation must not detach or teleport the player');
}

assert(interior.includes('const entering=ruin;'), 'ruin entry transition must capture the generated instance it is entering');
assert(interior.includes('if(!entering||ruin!==entering)return;'), 'stale ruin-entry transition callbacks must be identity-guarded');
assert(interior.includes('if(removeMap) removeGeneratorFrame();'), 'rerolls must retain the V50 iframe while full clear/leave removes it');
assert(interior.includes('restorePreviewRoots()'), 'reroll lifecycle comment must retain the V50 preview-root restore contract');
assert(hooks.includes("generatedAccessType === 'stoneLadder'"), 'prototype hook layer must discover V50 ladders');
assert(hooks.includes("motion === 'elevatorPushBlock'"), 'prototype hook layer must discover elevator push blocks');
assert(hooks.includes('moving-platform grounded child'), 'grounded moving-platform children must not produce false unhandled warnings');
assert(!hooks.includes('registerBlocker(`devruin-transit-door-'), 'transit doors must not retain a second object-wide blocker');
assert(!hooks.includes('registerBlocker(`devruin-elevator-'), 'elevator objects must not retain object-wide blockers outside the Map snapshot');
assert(interactions.includes("matchMedia?.('(pointer: coarse)')"), 'mobile ruin actions must recognize coarse-pointer desktop-view devices');
assert(!interactions.includes("source:'semantic-glyph'"), 'glyph targets are shot with the ordinary ranged input; the list must not add a generic "Fire <weapon>" row');
assert(interactions.includes('window.InteractionTargeting.focusCandidates(list, 6'), 'ruin interactions must use the shared reticle focus, listing only the aimed object\'s actions');
assert(interior.includes('function getPlayerSupportY(') && interior.includes('syncPlayerPresentationHeight:syncRuinPresentationHeight'), 'multi-level ruin presentation must expose one authoritative support height to the normal player renderer');
assert(game.includes('window.DevRandomRuin?.getPlayerSupportY?.(') && game.includes('Number.isFinite(ruinStandY) ? ruinStandY'), 'game.js must consume ruin support before positioning body, shadow, resources, held equipment, and shoulder pets');
assert(interior.includes('ruin.supportY=climbY') && interior.includes('ruin.lastAcceptedPx={x:deps.player.x,y:deps.player.y}'), 'ladder motion must advance the ruin step baseline so the landing cannot be rejected as an oversized step');
assert(!interior.includes('RUIN_ELEVATION_CHANNEL'), 'ruin elevation must not post-correct attachments through a second composer channel');
assert(interactions.includes('ClimbSystem?.startScriptedWorldClimb'), 'authored stone ladders must use the shared cliff-climb animation instead of teleporting by default');
assert(climbSystem.includes('function startScriptedWorldClimb') && climbSystem.includes('startScriptedWorldClimb,'), 'ClimbSystem must expose the reusable staggered hop/lerp climb path');
assert(hooks.includes('DevRandomRuinInteractions owns the single climb control'), 'prototype hooks must not install a competing ladder action');
new vm.Script(interior, { filename:'dev-random-ruin-interior-map.js' });
new vm.Script(solvability, { filename:'dev-random-ruin-solvability.js' });
new vm.Script(dynamicSurfaces, { filename:'dynamic-surfaces.js' });
new vm.Script(occupancy, { filename:'dev-random-ruin-tile-occupancy.js' });
new vm.Script(renderProxy, { filename:'dev-random-ruin-wall-render-proxy.js' });
new vm.Script(interactions, { filename:'dev-random-ruin-interactions.js' });
new vm.Script(inputClaims, { filename:'world-action-input-claims.js' });
{
  const claimWindow={};
  vm.runInNewContext(inputClaims,{window:claimWindow,console});
  const ropeControls = claimWindow.GameplayInputRouter.ropeControlButtons({ attached: true });
  assert.deepEqual(Array.from(ropeControls, button => [button.action, button.inputAction]), [['rope_brake', 'action2']],
    'brake owns only Action 2; native Dodge stays outside the action arch');
  let presses=0,releases=0;
  claimWindow.WorldActionInputClaims.setClaims('test',[{actionId:'action1',label:'Test Interaction',priority:5,onPress:()=>presses++,onRelease:()=>releases++}]);
  assert.equal(claimWindow.WorldActionInputClaims.isClaimed('action1'),true,'registered world interaction must claim Action 1');
  assert.equal(claimWindow.WorldActionInputClaims.hasClaim('action1'),true,'selector arbitration alias must report the same active world claim');
  assert.equal(claimWindow.WorldActionInputClaims.dispatch('action1','press',{source:'test'}),true,'claimed Action 1 press must be consumed');
  assert.equal(presses,1,'claimed press must invoke exactly once');
  assert.equal(claimWindow.WorldActionInputClaims.dispatch('action1','press',{source:'repeat'}),true,'repeated held press stays consumed');
  assert.equal(presses,1,'repeated held press must not double-fire the interaction');
  claimWindow.WorldActionInputClaims.clearClaims('test');
  assert.equal(claimWindow.WorldActionInputClaims.dispatch('action1','release',{source:'test'}),true,'release must remain paired to the original claim after proximity ownership clears');
  assert.equal(releases,1,'paired world interaction release must fire exactly once');
  assert.equal(claimWindow.WorldActionInputClaims.dispatch('action1','release',{source:'unmatched'}),false,'unmatched release must not suppress a weapon release');
}


assert(api.includes("root?.userData?.activatorType === 'glyphObelisk'") && api.includes('setDecalMaterialsProgress(root.userData.decalMaterials, normalizedProgress)'), 'direct projectile glyph progress must update its leaf decal state through the V50 API boundary');
assert(api.includes('createRuntimeStoneLadder'), 'V50 bridge must expose the real stone ladder constructor');
assert(api.includes('auditInteriorSeeds'), 'V50 bridge must expose multi-seed runtime-tag auditing');
assert(api.includes('inspectRuntimeTags'), 'V50 bridge must classify runtime-tagged prototype output');
assert(api.includes('prepareRuntimeWallPlanes'), 'V50 bridge must explicitly prepare the prototype wall planes for game rendering');
assert(api.includes('runtimeWallPlaneRendered'), 'prototype wall planes must be tagged after runtime render preparation');
assert(api.includes('THREE.DoubleSide'), 'prototype wall planes must render from either game-camera side');
assert(api.includes('runtimeHallwayState'), 'V50 bridge must expose generated hallway clearance metadata');
assert(api.includes('window.__devRuinPuzzleOptions = puzzleOptions'), 'V50 bridge must publish normalized puzzle options to the embedded source');
assert(api.includes('window.__devRuinPuzzleCounts = new Map()'), 'each generated ruin must start with a fresh per-room puzzle counter');
assert(api.includes('window.__devRuinPuzzleClaimedMechanisms = new Set()'), 'fallback activators must not double-count one mechanism against the room cap');
assert(api.includes('minCrossCells < 5'), 'embedded runtime must reject hallway width regressions below five prototype cells');
assert(!motion.includes('    ensureSunkenEgress();'), 'simplified ruins must not inject a second runtime ladder style');
assert(motion.includes('authoredLadderCount'), 'motion diagnostics must count the authored V50 stone ladders that now own traversal');
assert(motion.includes('ridesMovingDais'), 'motion runtime must carry V50 elevator blocks with moving daises');
assert(motion.includes('pushElevatorBlock'), 'elevator push blocks must remain interactable in-game');
assert(motion.includes('auditSeeds'), 'game-side motion runtime must expose isolated multi-seed auditing');
assert(coverage.includes("entry.activatorType === 'alwaysLitTorch'"), 'cross-layer audit must recognize V50 always-lit fuel torches');
assert(coverage.includes('registeredTorchSources'), 'always-lit audit coverage must be backed by actual Batch 2 torch-source discovery');
assert(coverage.includes('data.groundedToMovingPlatform && object?.parent'), 'platform-parented displays must be recognized as transform-driven');
assert(coverage.includes('effectiveUnhandled'), 'cross-layer audit must retain truly unhandled prototype objects');
assert(coverage.includes('filterSeedAudit'), 'multi-seed audit must reconcile known cross-layer activator classes');

// The recovered prototype file is immutable source-of-truth. Embedded mode reads
// these exact bytes and applies only verified in-memory game-runtime patches.
assert.equal(
  crypto.createHash('sha256').update(debrisSource).digest('hex'),
  '038a5d54c66b0ae2a9ceeb66967b9e5c32b616040f40b503eec59d5331885f40',
  'readable V50 source must remain byte-for-byte identical to the recovered prototype source',
);
assert(interior.includes('GENERATOR_FRAME_TIMEOUT_MS = 30000') && interior.includes('performance.now() - started < GENERATOR_FRAME_TIMEOUT_MS'), 'hidden V50 generation must retain a bounded but slow-browser-safe startup timeout');
assert(debrisBootstrap.includes("params.get('devRuntime') === '1'"), 'Debris-ifier bootstrap must recognize hidden dev runtime mode');
assert(debrisIndex.includes('window.__debrisEmbeddedRuntime&&parent!==window&&parent.THREE'), 'hidden Debris-ifier must reuse the already-loaded parent THREE realm without requiring WebGLRenderer or CDN fallback');
assert(debrisIndex.includes('window.__debrisUsedParentThree=true'), 'hidden generator dependency diagnostics must prove the parent THREE path was selected');
assert(interior.includes('usedParentThree:child?.__debrisUsedParentThree===true'), 'generator timeout diagnostics must expose whether local parent THREE was used');
assert(debrisBootstrap.includes("const EMBEDDED_TREE = 'debrisifier-v50-embedded-tree.json'"), 'embedded runtime must name the committed local tree');
assert(debrisBootstrap.includes('const width=randomIntInclusive(rng,5,6),puzzleSlots=')
  &&debrisBootstrap.includes('randomIntInclusive(rng,2,4)')
  &&debrisBootstrap.includes('runtimeHallwayWidthCells: [5, 6]')
  &&debrisBootstrap.includes('keepLong=!!window.__devRuinLayoutReservation'),
  'embedded V50 hallways must retain player width while shortening only non-puzzle connectors');
assert(debrisBootstrap.includes('hallLen=window.__devRuinLayoutReservation?10+rooms.length*3:6'),
  'fallback hallways must start short while keeping the retry-based collision escape');
assert(debrisBootstrap.includes('Math.max(3,Number(door.widthCells)||3)'), 'hallway door arches must consume the authored doorway width instead of a fixed 3-cell span');
assert(debrisBootstrap.includes('Math.max(3,Number(chosen.door.widthCells)||3)'), 'focus doorway arches must consume the authored doorway width');
assert(debrisBootstrap.includes("new URL('../../'+fromDocsRoot,location.href)"), 'embedded runtime must map repo asset paths to the local docs origin');
const rawAssetHelper=JSON.parse(debrisBootstrap.match(/const rawReplacement = ("(?:\\.|[^"\\])*");/)[1]); // Execute the shipped URL helper rather than pinning a particular retry token.
const assetUrlFor=attempt=>vm.runInNewContext(rawAssetHelper+";rawTextureUrl('docs/assets/models/Roughbrick1.glb')",{
  URL,URLSearchParams,location:new URL('https://raw.githack.com/Oolnokk/HobunjiHollowUnity/pinned/docs/tools/debris-ifier/index.html?devRuntime=1'+(attempt?'&assetAttempt='+attempt:''))});
assert.equal(assetUrlFor(''),'https://raw.githack.com/Oolnokk/HobunjiHollowUnity/pinned/docs/assets/models/Roughbrick1.glb',
  'ordinary gameplay generation keeps its established cacheable asset URLs');
assert.notEqual(assetUrlFor('first'),assetUrlFor('retry'),'a recovery attempt must not reuse a parent-THREE FileLoader request that is still pending');
assert.equal(new URL(assetUrlFor('retry')).searchParams.get('assetAttempt'),'retry');
assert(debrisBootstrap.includes('refusing an unverified embedded patch'), 'embedded runtime patching must fail closed if exact V50 bindings drift');
assert(debrisBootstrap.includes("source.src = 'debrisifier-v50-source.js'"), 'direct Debris-ifier mode must keep loading the exact readable source file');
assert(debrisBootstrap.includes('patchedBindings: patches.length'), 'embedded runtime must report the verified patch count');
assert(debrisBootstrap.includes('runtimePuzzleFamilyEnabled'), 'embedded runtime must filter puzzle families without modifying V50 source');
assert(debrisBootstrap.includes('runtimePuzzleRoomAvailable'), 'embedded runtime must enforce the configured room puzzle cap');
assert(debrisBootstrap.includes('runtimePuzzleBypass'), 'capped/disabled puzzle mechanisms must be put in a solved bypass state');
assert(debrisBootstrap.includes('runtimeChoosePressureFallbackType'), 'pressure plates without a valid push route must fall back to another enabled puzzle family');
assert(debrisBootstrap.includes('invalid pressure-plate fallback'), 'embedded V50 patch set must include the pressure-route fallback seam');
assert(debrisBootstrap.includes('pressure-puzzle prior reserved space'), 'new pressure puzzles must avoid earlier reserved puzzle space');
assert(debrisBootstrap.includes('doorway flank push-route avoidance'), 'doorway flank pillars must not occupy reserved push corridors');
assert(debrisBootstrap.includes('wall display push-route avoidance'), 'wall displays must not occupy reserved push corridors');
assert(debrisBootstrap.includes('pressure prior-obstacle clearance'), 'pressure routes must honor full clearance reserved by earlier puzzle geometry');
assert(debrisBootstrap.includes('push reserved point footprint clearance'), 'push route point reservations must cover full block/socket footprint clearance');
assert(debrisBootstrap.includes('push reserved segment footprint clearance'), 'continuous push corridors must retain the same full footprint clearance');
assert(debrisBootstrap.includes('elevator socket authored exit'), 'nested elevator sockets must have a physical opening for the raised block');
assert(debrisBootstrap.includes('elevator socket first-push direction'), 'the socket opening must follow the generated first push direction');
assert(debrisBootstrap.includes("runtimePuzzleFamilyEnabled('nestedRoom')"), 'nested room chains must have an independent generation toggle');
assert(debrisBootstrap.includes("type==='linkedCubePillars'"), 'linked cube pillars must be selectable independently from simple rotating obelisks');
assert(debrisBootstrap.includes("bridgeSequence'){const p=activation"), 'bridge sequences must consume linked activation so solved/bypassed state reaches the bridge');
assert.equal((debrisSource.match(/REPO_RAW_ROOT/g) || []).length, 4, 'V50 source gained an unaudited direct raw-repo transport use');
assert(debrisSource.includes('const width=randomIntInclusive(rng,3,4),length=randomIntInclusive(rng,5,8);'), 'source-of-truth V50 hallway sizing unexpectedly changed');
assert(debrisSource.includes('hallWidth=randomIntInclusive(rng,3,4),hallLen=10+rooms.length*3;'), 'source-of-truth V50 fallback hallway sizing unexpectedly changed');
new vm.Script(debrisBootstrap, { filename:'debrisifier-01.js' });
new vm.Script(debrisSource, { filename:'debrisifier-v50-source.js' });
new vm.Script(api, { filename:'debrisifier-v50-api.js' });
new vm.Script(simplePuzzles, { filename:'dev-random-ruin-simple-puzzles.js' });
new vm.Script(interactions, { filename:'dev-random-ruin-interactions.js' });

const furnitureRoots = ['docs/config/furniture-authored/', 'docs/assets/models/furniture/data/'];
const ruinRe = /(pillar|stone|obelisk|ruin|statue|buttress|arch|pedestal|support)/i;
const treePaths = embeddedTree.tree.filter(entry => entry.type === 'blob').map(entry => entry.path);
const furniturePaths = treePaths.filter(file => furnitureRoots.some(dir => file.startsWith(dir)) && /\.json$/i.test(file));
assert.equal(furniturePaths.length, 11, 'embedded V50 tree must contain the exact 11 ruin-friendly furniture paths');
assert(furniturePaths.every(file => ruinRe.test(path.basename(file))), 'embedded furniture manifest must contain only V50 ruin-friendly candidates');
assert(furniturePaths.includes('docs/config/furniture-authored/statue.json'), 'embedded candidate pool must retain authored statue furniture');
assert(furniturePaths.includes('docs/assets/models/furniture/data/pillar_square.json'), 'embedded candidate pool must retain authored square pillars');
assert(furniturePaths.includes('docs/assets/models/furniture/data/stone_arch.json'), 'embedded candidate pool must retain stone arches');
for (const asset of [
  'docs/assets/textures/carved_smooth.png',
  'docs/assets/textures/inn_sign_text.png',
  'docs/assets/textures/general_store_sign_text.png',
  'docs/assets/models/Roughbrick1.glb',
]) assert(treePaths.includes(asset), `embedded V50 tree must retain ${asset}`);
assert.equal(embeddedTree.truncated, false, 'embedded V50 tree must be complete');

const hitSource = read('docs/js/dev-random-ruin-hit-puzzles.js');
assert(hitSource.startsWith('// Dev Random Test Ruin'), 'decoded hit-puzzle source header must be intact');
assert(hitSource.includes('window.DevRandomRuinHitPuzzles'), 'decoded hit runtime must export its public API');
assert(hitSource.includes('debugActivateGlyph(object = null)') && hitSource.includes('return target ? activateGlyph(target) : false'), 'hit runtime diagnostics must exercise the same authoritative glyph state transition as real projectile hits');
assert(!hitSource.includes('TORCH_BURN_MS') && !hitSource.includes('harpoon_fishingmace.png'),
  'V50 must not recreate its retired 12-second fishing-mace torch pickup');
assert(!hitSource.includes('installCombatAbility') && !hitSource.includes('loadout.getSlot ='),
  'V50 must not patch combat loadouts for the removed temporary-torch attack');
assert(hitSource.includes('glyphObelisk'), 'hit runtime must support projectile glyph targets');
assert(hitSource.includes('brazier'), 'hit runtime must support physical brazier ignition');
assert(hitSource.includes('alwaysLitTorch') && hitSource.includes('source.userData.fireHazard = true'),
  'V50 always-lit source braziers must be reusable fire hazards, not torch supplies');
assert(hitSource.includes('isIgnitionSourceAlongSegment') && hitSource.includes('contactAdventuringTorchSegment'),
  'permanent adventuring-torch swing and throw contacts must ignite V50 physical mechanisms');
assert(hitSource.includes('temporaryTorchPickupsDisabled:true'), 'diagnostics must report that old puzzle torch supplies are disabled');
assert(hitSource.includes('installRanged'), 'hit runtime must retain the ranged-projectile glyph seam');
new vm.Script(hitSource, { filename: 'dev-random-ruin-hit-puzzles.js' });
new vm.Script(coverage, { filename: 'dev-random-ruin-runtime-coverage.js' });

assert(audioSystem.includes("if ('preservesPitch' in snd) snd.preservesPitch = false"), 'pitched object SFX must disable browser pitch preservation so playbackRate changes are audible as actual pitch changes');
assert(/js\/audio\-system\.js\?v=[A-Za-z0-9_-]+/.test(gameIndex), 'pitched object-SFX fix must be cache-busted in the game page');
const lootPools = JSON.parse(read('docs/config/loot/loot-pools.json')).pools;
for (let tier = 1; tier <= 4; tier++) assert(Array.isArray(lootPools[`dungeonChest_tier${tier}`]?.entries), `Dungeon Chest tier ${tier} loot pool must exist (empty until authored)`);
const ropeRewards = read('docs/js/dev-random-ruin-rope-rewards.js');
assert(ropeRewards.includes("SimplePuzzles.registerComposer({ id:'ropeRewards'"), 'rope payoffs / lava basins must register as a simple-puzzle composer');
assert(/\bgrantLoot\s*:\s*(?:\([^)]*\)|\w+)\s*=>/.test(game), 'DevSpawner deps must expose grantLoot for Dungeon Chests');
new vm.Script(ropeRewards, { filename: 'dev-random-ruin-rope-rewards.js' });
new vm.Script(read('docs/js/dev-random-ruin-dungeon-chests.js'), { filename: 'dev-random-ruin-dungeon-chests.js' });
const sanctum = read('docs/js/dev-random-ruin-sanctum.js');
const lich = read('docs/js/combat/combat-lich.js');
assert(sanctum.includes("SP.registerComposer({\n    id:'sanctum'"), 'braziers / Great Door / boss sanctum must register as a simple-puzzle composer');
assert(interior.includes('window.DevRandomRuinSanctum?.reserve?.(cols,rows,')&&interior.includes('sanctumPlan:projected.sanctumPlan'),
  'floor projection must reserve the exact sanctum geometry and preserve its orientation-aware location for runtime construction');
assert(sanctum.includes('bgm_just_beyond_the_torchlight.ogg'), 'awakened Great Door must emit Just Beyond the Torchlight as its BGS');
assert(lich.includes('allowArea:') && lich.includes('const allowedAreas = new Set([ARENA_ID])'), 'liches stay arena-confined unless an area opts in');
assert(/js\/combat\/combat-lich\.js\?v=[A-Za-z0-9_-]+/.test(gameIndex), 'lich area opt-in must be cache-busted in the game page');
new vm.Script(sanctum, { filename: 'dev-random-ruin-sanctum.js' });
const ruinPieces = read('docs/js/dev-random-ruin-furniture-pieces.js');
new vm.Script(ruinPieces, { filename: 'dev-random-ruin-furniture-pieces.js' });
for (const key of ['ruinDoorSeal', 'ruinGlyphTarget', 'ruinGreatDoor', 'ruinBlueBrazierBowl', 'ruinStandingBrazier', 'ruinSanctumLadder', 'ruinSanctumCoffin', 'ruinDungeonChestT1', 'ruinDungeonChestT2', 'ruinDungeonChestT3', 'ruinDungeonChestT4', 'ruinRewardPlate', 'ruinDisplayPedestal', 'ruinDisplayCoffin']) {
  const piece = JSON.parse(read(`docs/config/furniture-authored/${key}.json`));
  assert(piece.schema === 'hobunji_furniture_authored_runtime.v1', `${key} must be an authored furniture piece`);
  if (['ruinDoorSeal', 'ruinGlyphTarget', 'ruinGreatDoor'].includes(key)) assert(piece.decals?.some(decal => decal.glow?.off?.length && decal.glow?.on?.length), `${key} must carry state-glow decals`);
  assert(ruinPieces.includes(`'${key}'`), `${key} must be placed by the ruin furniture-pieces module`);
}
assert(sanctum.includes("buildAuthoredDoor"), 'the sanctum Great Door must be built from ruinGreatDoor.json');
assert(read('docs/js/furniture-decal-runtime.js').includes('function setGlowState'), 'decal runtime must expose per-state glow colours');
const ruinConfig = JSON.parse(read('docs/config/random-ruin/ruin-config.json'));
assert(ruinConfig.schema === 'hobunji_random_ruin_config.v1' && ruinConfig.sanctum?.boss && ruinConfig.moduleChances, 'ruin tuning lives in docs/config/random-ruin/ruin-config.json');
new vm.Script(read('docs/js/dev-random-ruin-config.js'), { filename: 'dev-random-ruin-config.js' });
assert(interactions.includes('registerWorldClimbProvider') && !interactions.includes("label:'Climb Up'"), 'ruin ledges climb from a forward dodge (ClimbSystem world-climb provider), not a listed prompt');
// The ordinary wilderness and dev entry points feed the same room planner.
assert(interior.includes('plinthTrial:trialRequested')&&interior.includes("theme==='hronal'&&moduleRoll(candidateSeed"),
  'seeded Hronal ruins feed plinth trial selection into the physical layout');
assert(interior.includes('composedTrial:ruin?.composedTrialForced===true?true:undefined'),
  'reroll retains a forced trial without suppressing natural rolls');
assert(!interior.includes('Enter Ruin Trial')&&!interactions.includes('composed-passage'),
  'ruin input cannot teleport to a trial');
// The rope-chain corridor adds no fake landing platform. Its empty floor must
// use the same physical pit authority and direct-death path as the real ruin.
{
  new vm.Script(simplePuzzles, { filename:'dev-random-ruin-simple-puzzles.js' });
  new vm.Script(interior, { filename:'dev-random-ruin-interior-map.js' });
  assert(simplePuzzles.includes('function buildRopeChainHallway(')
    && simplePuzzles.includes('crossCells<5'), 'rope-chain halls keep the same minimum width as the reveal grid');
  assert(simplePuzzles.includes('state.ropeChains.push(chain)') && simplePuzzles.includes('DS.registerPit({id:pitId,scope:SCOPE,bounds})'),
    'rope-chain module must claim an actual bottomless pit');
  assert(simplePuzzles.includes('DS.registerSurface({...cell.record,enabled:false})')
    && simplePuzzles.includes('ropeChainDisabledSurfaces'), 'rope chain must actually disable the existing floor surfaces and retain restoration records');
  assert(simplePuzzles.includes('const forward=ropes.every(') && simplePuzzles.includes('const reverse=ropes.every('),
    'every chain requires both directional release-and-catch checks');
  assert(simplePuzzles.includes('instantRopeChainDeath') && simplePuzzles.includes("dieImmediately?.('rope-chain-abyss')"),
    'falling must bypass PlayerDowned and immediately enter the existing fatal respawn path');
  assert(interior.includes('isInstantDeathPit?.(info.x,info.z)') && interior.includes('instantRopeChainDeath?.()===true'),
    'the real player floor reconciliation must take the fatal chain path before recoverable footing falls');
  assert(simplePuzzles.includes('updateRopeChainCheckpoints();') && simplePuzzles.includes("'rope-chain-'+hall.id+'-start'")
    && simplePuzzles.includes("'rope-chain-'+hall.id+'-end'"), 'both bank checkpoints must mutually replace the active ruin checkpoint');
  assert(simplePuzzles.includes('buildSwappableHallwayModules(context,rng,usedHallways);')
    && simplePuzzles.includes('buildRopeChainHallway(context,rng,hall,usedHallways)')
    && !simplePuzzles.includes('if(!allowTraps)continue;'),
    'hallway slots now choose rope, glyph or melody without ever falling back to an obsolete projectile trap');
  assert(interior.includes("['ropeChain','Bottomless rope-to-rope hallways']") && interior.includes('ropeChain:true'),
    'mobile puzzle settings must offer the new hallway type without removing the existing safe-path grid');
  assert(!simplePuzzles.slice(simplePuzzles.indexOf('function buildRopeChainHallway('),simplePuzzles.indexOf('function ropeChainPitAt(')).includes('createPlatform('),
    'rope-chain module must not generate intermediate landing platforms');
}

console.log('Random Test Ruin integration static audit passed.');
const interactionsSource = read('docs/js/dev-random-ruin-interactions.js');
assert(interactionsSource.includes('function freeLandingNear') && interactionsSource.includes('if (top.blocked) top = freeLandingNear(ladder, top) || top;'), 'a prop filling the ladder head must not make the ladder unclimbable');
assert(read('docs/js/locale-terrain-placement.js').includes('compiled.requiredPregate'), 'terrain-aware placement pre-gates required probes before the full-footprint floor scan');

// Rope variants, ceiling-rail targets and the target hum load through the
// bootstrap and register as simple-puzzle composers; executed in a stub host.
{
  const bootstrap = read('docs/js/dev-random-ruin-bootstrap.js');
  for (const name of ['dev-random-ruin-rope-variants', 'dev-random-ruin-rail-targets', 'dev-random-ruin-target-hum']) {
    assert(new RegExp(`js/${name}\\.js\\?v=[A-Za-z0-9_-]+`).test(bootstrap), `${name}.js must load from the ruin bootstrap`);
  }
  const composers = [];
  const host = { THREE:{ Vector3:class { constructor(){ this.x=0; this.y=0; this.z=0; } }, Box3:class {} }, DevRandomRuinSimplePuzzles:{ registerComposer:composer => { composers.push(composer); return true; } } };
  host.window = host;
  vm.createContext(host);
  for (const name of ['dev-random-ruin-rope-variants', 'dev-random-ruin-rail-targets', 'dev-random-ruin-target-hum']) vm.runInContext(read(`docs/js/${name}.js`), host, { filename:`${name}.js` });
  assert.deepEqual(composers.map(composer => composer.id), ['ropeVariants', 'ceilingRailTargets', 'targetHum']);
  assert.equal(typeof host.DevRandomRuinRopeVariants.buildStandalone, 'function');
  assert.equal(typeof composers[1].buildLate, 'function', 'rail targets build after the standalone modules take their rooms');
  const hum = host.DevRandomRuinTargetHum;
  const level = d => Math.pow(Math.max(0, 1 - d / hum.HUM_RADIUS), hum.FALLOFF_POWER);
  assert(level(1) > 4 * level(3) && level(5) < .01, 'target hum volume must rise and fall sharply with distance');
  // No basin teleport: lava burns, the ledge climb gets the player out.
  assert(!ropeRewards.includes('You scramble out of the lava') && ropeRewards.includes('lavaClimbRise'), 'falling into basin lava must not teleport the player out');
}
