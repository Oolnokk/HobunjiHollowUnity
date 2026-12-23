'use strict';

const assert = require('node:assert/strict'); // Checks public playback behavior without replacing scheduler helpers.
const fs = require('node:fs'); // Reads the shipped module, config, and cue manifests.
const path = require('node:path'); // Resolves fixture URLs relative to the real docs root.
const vm = require('node:vm'); // Runs the entire music module with a controllable browser boundary.

async function createRuntime(area = 'map_northern_cliffs') {
  const docs = path.join(__dirname, '../docs'); // Root used by the real cue-index loader.
  const live = { now: 1000, area, hour: 14, combat: false, media: [], logs: [], requests: [], failures: new Map() }; // Controls browser time, network failures, area, and media-event ordering.
  class Media extends EventTarget {
    constructor(url) {
      super();
      Object.assign(this, { src: url, dataset: {}, currentTime: 0, duration: 180, paused: true, ended: false, volume: 1, muted: false, readyState: 4 });
      live.media.push(this);
    }
    load() {}
    play() { this.paused = false; this.dispatchEvent(new Event('playing')); return Promise.resolve(); }
    pause() { this.paused = true; }
    complete(dispatch = true) {
      this.currentTime = this.duration;
      this.ended = true;
      this.paused = true;
      if (dispatch) this.dispatchEvent(new Event('ended'));
    }
  }
  const window = { addEventListener() {} }; // Browser namespace receives the production Music API.
  const statusButton = { addEventListener(_event, handler) { this.click = handler; } }; // Captures the real in-game report button handler.
  const statusOutput = { hidden: true, textContent: '' }; // Models the visible/mobile-selectable report if copying fails.
  const context = vm.createContext({
    window, Audio: Media, URL, console, location: { href: 'https://example.test/docs/' },
    document: { baseURI: 'https://example.test/docs/', addEventListener() {}, scripts: [], createElement: () => ({}), head: { appendChild() {} }, getElementById: id => id === 'debugMusicStatusBtn' ? statusButton : id === 'musicDiagnosticsStatus' ? statusOutput : null },
    navigator: { clipboard: { async writeText(text) { live.copied = text; } } },
    performance: { now: () => live.now },
    requestAnimationFrame() {}, setTimeout() {}, clearTimeout() {}, setInterval() {}, clearInterval() {},
    fetch: async url => {
      const file = new URL(url, 'https://example.test/docs/').pathname.replace(/^\/docs\//, ''); // Maps actual resolved requests to shipped manifests.
      live.requests.push(file);
      if (live.failures.has(file)) return { ok: false, status: live.failures.get(file) };
      return { ok: true, json: async () => JSON.parse(fs.readFileSync(path.join(docs, file), 'utf8')) };
    },
  }); // Only browser I/O is mocked; loading, selection, transport, and transitions run unchanged.
  vm.runInContext('Math.random = () => 0.999;', context); // Top roll draws the rarest (longest, 16 s) authored inter-cue gap so the clock checks are reproducible.
  for (const file of ['config/scratchbones-config.js', 'js/condition-registry.js', 'js/music-system.js']) {
    vm.runInContext(fs.readFileSync(path.join(docs, file), 'utf8'), context, { filename: file });
  }
  const config = window.SCRATCHBONES_CONFIG.game.assets.audio; // Uses actual Northern Cliffs authoring and cue timing.
  window.AudioSystem = { gameAudioConfig: () => ({ ...config, startupBgm: null }) };
  const player = { x: 64, y: 64, health: 100, wind: 0 }; // Actual local listener and eligible Windblown actor.
  window.Music.init({
    getCurrentArea: () => live.area, getHour: () => live.hour, getPaused: () => false, getGameStarted: () => true,
    player, TILE: 64, // Positional door-audio regression uses a listener one tile from its source.
    isPlayerInCombat: () => live.combat, _isZoneArea: area => area === 'map_northern_cliffs' || area === 'map_western_slope', // Generated ruins are interior maps, not exterior zones.
    EXTERIOR_ZONES: { map_northern_cliffs: {}, map_western_slope: {} }, getWorkspaceMaps: () => [],
    calendar: { day: 1, weather: 'clear', isRaining: false }, MORNING_HOUR: 6,
    clamp: (v, min, max) => Math.min(max, Math.max(min, v)),
    debugLog: message => live.logs.push(message),
  });
  return { live, window, statusButton, statusOutput, player, context };
}

async function run() {
  const { live, window } = await createRuntime(); // Full production module used by the original media-event regression.
  await window.Music.loadAudioCueIndexes();
  window.Music.resetAmbientCueTimer();
  window.Music.updateAmbientCues();
  const song = live.media.at(-1); // Actual media element allocated by the production transport.
  assert.match(song.src, /bgm_what_the_winds_carry\.mp3$/);
  assert.equal(song.loop, false);
  assert.equal(song.crossOrigin, 'anonymous', 'CORS is set before CDN audio can be routed into Web Audio');
  song.complete(false); // Browser state can report ended before its queued ended event is dispatched.
  window.Music.updateAmbientCues();
  const cue = live.media.at(-1); // The next scheduler frame must enter B even when the event is delayed.
  assert.match(cue.src, /northern_cliffs\/mas\d+\.ogg$/, 'ended-state polling must not restart the Northern Cliffs song');
  assert.equal(song._musicRetired, true, 'polling completion retires the old transport');
  song.dispatchEvent(new Event('ended')); // A later native event must be harmless after polling already completed A.
  assert.equal(live.media.at(-1), cue);
  live.now += 1000;
  cue.complete(false);
  window.Music.updateAmbientCues();
  assert.equal(live.media.at(-1), cue, 'polling a completed cue must retain the authored quiet gap');
  assert.equal(cue._musicRetired, true, 'polling completion retires the cue');
  cue.dispatchEvent(new Event('ended'));
  live.now += 15000;
  window.Music.updateAmbientCues();
  assert.equal(live.media.at(-1), cue, 'the drawn sixteen-second inter-cue gap is honored');
  live.now += 1001;
  window.Music.updateAmbientCues();
  const secondCue = live.media.at(-1); // A second motif verifies that B remains a series of cues.
  assert.match(secondCue.src, /northern_cliffs\/mas\d+\.ogg$/);
  assert.notEqual(secondCue.src, cue.src);
  live.now += 110000;
  window.Music.updateAmbientCues();
  assert.equal(live.media.at(-1), secondCue, 'a playing final cue finishes after the phase deadline');
  secondCue.complete(false);
  window.Music.updateAmbientCues();
  const nextSong = live.media.at(-1); // Stage C must resume song selection only after the final cue finishes.
  assert.match(nextSong.src, /bgm_what_the_winds_carry\.mp3$/);
  secondCue.dispatchEvent(new Event('ended'));
  window.Music.updateAmbientCues();
  assert.equal(live.media.at(-1), nextSong, 'a stale cue event cannot advance or replace the next song');
  nextSong.complete(); // Also exercise the ordinary event-first completion order.
  window.Music.updateAmbientCues();
  assert.match(live.media.at(-1).src, /northern_cliffs\/mas\d+\.ogg$/);
  live.media.at(-1).complete(); // Exercise event-first cue completion as well as song completion.
  window.Music.updateAmbientCues();
  assert.equal(live.media.filter(media => !media._musicRetired).length, 0, 'the event-first cue enters a silent gap without overlapping or restarting music');
  window.Music.logAudioTickDiagnostics();
  assert.ok(live.logs.some(line => line.includes('cuePool=14')), 'mobile diagnostics report the loaded Northern Cliffs library');
  assert.ok(live.logs.some(line => line.includes('schedulerRevision=cue-load-retry-2')), 'mobile diagnostics identify the updated scheduler');
  assert.ok(window.Music.getMusicDebugState().cuePlayback.started > 0, 'the report counts actual playing events');

  const recovery = await createRuntime(); // A failed initial regional manifest fetch reproduces the user's suspected skipped B stage.
  const northernPath = 'assets/audio/music/cues/northern_cliffs/index.json'; // Targets one library while the general library succeeds.
  recovery.live.failures.set(northernPath, 503);
  await recovery.window.Music.loadAudioCueIndexes();
  assert.equal(recovery.window.Music.getMusicDebugState().manifest.status, 'failed');
  assert.match(recovery.window.Music.getMusicDebugState().manifest.errors.join(), /HTTP 503/);
  await recovery.statusButton.click();
  assert.equal(recovery.statusOutput.hidden, false, 'the diagnostic report is visible without devtools');
  assert.equal(recovery.live.copied, recovery.statusOutput.textContent, 'the button copies the same report it displays');
  assert.match(recovery.live.copied, /HTTP 503/, 'the copy contains the exact manifest failure');
  assert.equal(recovery.window.Music.getMusicDebugState().manifest.loaded.join(), 'general', 'one failed library cannot discard another successful library');
  recovery.window.Music.updateAmbientCues();
  recovery.live.media.at(-1).complete();
  recovery.window.Music.updateAmbientCues();
  assert.equal(recovery.window.Music.getMusicDebugState().stage, 'cue_wait', 'a failed manifest must not immediately restart the same song');
  assert.equal(recovery.live.media.length, 1, 'there is no replacement song while waiting for a cue manifest retry');
  recovery.live.now += 15000;
  recovery.live.failures.delete(northernPath);
  await recovery.window.Music.loadAudioCueIndexes();
  recovery.window.Music.updateAmbientCues();
  assert.match(recovery.live.media.at(-1).src, /northern_cliffs\/mas\d+\.ogg$/, 'a recovered manifest starts a cue in the existing B stage');
  assert.equal(recovery.live.requests.filter(file => file.includes('/general/')).length, 1, 'successful libraries are not fetched again on retry');
  assert.equal(recovery.window.Music.getMusicDebugState().manifest.attempts, 2);

  const registryFailure = await createRuntime(); // The top-level registry can fail independently of the regional file.
  registryFailure.live.failures.set('assets/audio/music/cues/index.json', 404);
  await registryFailure.window.Music.loadAudioCueIndexes();
  assert.match(registryFailure.window.Music.getMusicDebugState().manifest.errors.join(), /registry: HTTP 404/);
  registryFailure.live.now += 15000;
  registryFailure.live.failures.clear();
  await registryFailure.window.Music.loadAudioCueIndexes();
  assert.equal(registryFailure.window.Music.getMusicDebugState().pool.total, 14, 'registry failure recovers without reloading the game');

  const slope = await createRuntime('map_western_slope'); // Unauthored daytime music must fall straight through from A to regional cues in B.
  await slope.window.Music.loadAudioCueIndexes();
  slope.window.Music.updateAmbientCues();
  assert.equal(slope.live.media.length, 0, 'stage A does not invent a daytime song for Western Slope');
  assert.equal(slope.window.Music.getMusicDebugState().stage, 'cue_wait', 'no eligible song proceeds directly to stage B');
  slope.window.Music.updateAmbientCues();
  const slopeCue = slope.live.media.at(-1); // The first audio is a regional cue without a song or song-length wait.
  assert.match(slopeCue.src, /northern_cliffs\/mas\d+\.ogg$/);
  slopeCue.error = { code: 2, message: 'transient network error' };
  slopeCue.dispatchEvent(new Event('error'));
  assert.equal(slope.window.Music.audioUrlFailed(slopeCue.src), true);
  assert.match(slope.window.Music.getMusicDebugState().cuePlayback.lastError, /media code=2.*transient network error/);
  slope.live.now += 30000;
  assert.equal(slope.window.Music.audioUrlFailed(slopeCue.src), false, 'temporary network errors do not blacklist cues for the entire session');
  slope.live.now += 120000;
  slope.window.Music.updateAmbientCues();
  slope.window.Music.updateAmbientCues();
  assert.ok(slope.live.media.every(media => /northern_cliffs\/mas\d+\.ogg$/.test(media.src)), 'later daytime cycles also skip A and play only authored regional cues');

  const slopeNight = await createRuntime('map_western_slope'); // The authored night song still plays in its existing time window.
  slopeNight.live.hour = 22;
  await slopeNight.window.Music.loadAudioCueIndexes();
  slopeNight.window.Music.updateAmbientCues();
  assert.match(slopeNight.live.media.at(-1).src, /bgm_snow_and_darkness\.m4a$/);

  const ruin = await createRuntime('map_i_dev_random_ruin'); // Exercises the real music scheduler with the Great Door's unlock signal.
  let lichFightActive = false; // Simulate the live encounter, independently of the generic combat signal.
  let greatDoorUnlocked = false; // Simulates the sanctum composer switching from sealed to awake; used by the scheduler bridge.
  ruin.window.DevRandomRuinSanctum = { isGreatDoorUnlocked: () => greatDoorUnlocked, bossFightMusicActive: () => lichFightActive };
  ruin.window.Music.updateAmbientCues();
  const ruinSong = ruin.live.media.at(-1); // Current ruin BGM must relinquish ownership once the Great Door awakens.
  assert.match(ruinSong.src, /bgm_of_bygone_Kings\.ogg$/);
  const doorSource = ruin.window.Music.registerFurnitureSfxSource('map_i_dev_random_ruin', 1, 1, {
    url: 'assets/audio/music/bgm/bgm_just_beyond_the_torchlight.ogg', rangeTiles: 16, volume: .8,
  }); // Matches the actual positional BGS registered by awakenDoor().
  greatDoorUnlocked = true;
  ruin.window.Music.updateAmbientCues();
  assert.equal(ruin.window.Music.ambientDiagnostics().bgm, null, 'unlocking retires the selected ruin BGM slot');
  assert.equal(ruinSong._musicTarget, 0, 'unlocked Great Door fades the old BGM to silence');
  assert.equal(ruin.window.Music.ambientDiagnostics().ruinVaultSilenced, true, 'ambient snapshot exposes the source of soundtrack silence');
  assert.equal(ruin.window.Music.getMusicDebugState().ruinVaultSilenced, true, 'mobile-copyable music report identifies Great Door suppression');
  ruin.window.Music.updateFurnitureSfxSources();
  assert.equal(doorSource.audio.paused, false, 'unlocked door positional audio remains able to play');
  assert.ok(doorSource.audio.volume > 0, 'nearby player hears the positional door source');
  ruin.live.now += 10000;
  ruin.window.Music.updateAmbientCues();
  assert.equal(ruin.live.media.filter(sound => /bgm_of_bygone_Kings/.test(sound.src)).length, 1, 'later scheduler ticks cannot restart the ruin score');
  lichFightActive = true;
  ruin.window.Music.updateAmbientCues();
  assert.match(ruin.live.media.at(-1).src, /bgm_lichfight\.m4a$/, 'boss fight bypasses unlocked door silence even without a generic combat flag');
  lichFightActive = false;
  ruin.window.Music.updateAmbientCues();
  assert.equal(ruin.live.media.at(-1)._musicTarget, 0, 'victory immediately retires the boss soundtrack');
  ruin.live.now += 10000;
  ruin.live.area = 'map_northern_cliffs';
  ruin.window.Music.updateAmbientCues();
  assert.equal(ruin.window.Music.ambientDiagnostics().ruinVaultSilenced, false, 'other maps are not silenced by an unlocked Great Door');
  assert.match(ruin.window.Music.ambientDiagnostics().bgm || '', /bgm_what_the_winds_carry/, 'leaving the ruin resumes normal area music');
  ruin.live.area = 'map_i_dev_random_ruin';
  ruin.window.Music.updateAmbientCues();
  assert.equal(ruin.window.Music.ambientDiagnostics().bgm, null, 'returning to the unlocked ruin remains silent');
  greatDoorUnlocked = false;
  ruin.live.now += 10000;
  ruin.window.Music.updateAmbientCues();
  assert.match(ruin.window.Music.ambientDiagnostics().bgm || '', /bgm_of_bygone_Kings/, 'a fresh sealed ruin is allowed to play its score');

  const unsupported = await createRuntime(); // A whole library of unplayable media must leave an explicit explanation in the copied report.
  await unsupported.window.Music.loadAudioCueIndexes();
  unsupported.window.Music.updateAmbientCues();
  unsupported.live.media.at(-1).complete();
  for (let attempt = 0; attempt < 14; attempt++) { // Exercises each authored cue once before returning to song selection.
    unsupported.window.Music.updateAmbientCues();
    const failedCue = unsupported.live.media.at(-1); // Current cue owns the error callback being tested.
    assert.match(failedCue.src, /northern_cliffs\/mas\d+\.ogg$/);
    failedCue.error = { code: 4, message: 'unsupported media' };
    failedCue.dispatchEvent(new Event('error'));
    unsupported.live.now += 3000;
  }
  unsupported.window.Music.updateAmbientCues();
  assert.equal(unsupported.window.Music.getMusicDebugState().pool.failed, 14);
  assert.match(unsupported.window.Music.getMusicDebugState().cuePlayback.lastPhaseExit, /no playable cues:.*pool=14 failed=14/);

  const windy = await createRuntime('map_northern_cliffs'); // Real proximity transport with a deterministic media clock.
  const enemy = { x: 64, y: 64, areaId: windy.live.area, health: 100, wind: 50 };
  const enemies = new Set([enemy]); // Live actor membership prevents stale targets from allocating sources.
  windy.window.Combat = { deps: { hostileObjects: enemies } };
  windy.window.ResourceSystem = { getAffliction: actor => actor.wind };
  const music = windy.window.Music;
  const initialMedia = windy.live.media.length;
  music.syncWindblownSource({ ...enemy });
  assert.equal(windy.live.media.length, initialMedia, 'unregistered actor copies cannot allocate wind transports');
  enemy.x = 64 * 10;
  music.syncWindblownSource(enemy);
  assert.equal(windy.live.media.length, initialMedia, 'distant windblown enemies allocate no media');
  enemy.x = 64;
  music.syncWindblownSource(enemy);
  const loop = windy.live.media.at(-1);
  assert.equal(windy.live.media.length, initialMedia + 1);
  assert.equal(loop.loop, true);
  music.syncWindblownSource(enemy);
  assert.equal(windy.live.media.length, initialMedia + 1, 'resource ticks reuse the same source');
  windy.live.now += 100;
  music.updateFurnitureSfxSources();
  const halfVolume = loop.volume;
  assert(halfVolume > 0 && !loop.paused, 'nearby afflicted enemy plays the existing wind recording');
  enemy.wind = 100;
  music.updateFurnitureSfxSources();
  assert(Math.abs(halfVolume - .775) < .001 && Math.abs(loop.volume - .9) < .001, 'body wind is loud even at partial severity and grows with buildup');
  enemy.x = 128;
  music.updateFurnitureSfxSources();
  assert(loop.volume < .9 && loop.volume > 0, 'wind follows the actor and attenuates with distance');
  loop.currentTime = 7;
  music.restartWindblownSource(enemy);
  windy.live.now += 32;
  music.updateFurnitureSfxSources();
  const fadingVolume = loop.volume;
  assert(fadingVolume > 0 && fadingVolume < .9 && loop.currentTime === 7, 'fade begins before the seek');
  music.restartWindblownSource(enemy); // A second hit during the short fade cannot indefinitely postpone the pending restart.
  windy.live.now += 33;
  music.updateFurnitureSfxSources();
  assert.equal(loop.volume, 0, 'the seek is silent');
  assert.equal(loop.currentTime, 0, 'the same media transport restarts from its beginning');
  for (let i = 0; i < 5; i++) {
    music.restartWindblownSource(enemy); // Flurry reapplications during fade-in must not mute the voice.
    windy.live.now += 20;
    music.updateFurnitureSfxSources();
    assert(loop.volume > 0, 'fade-in cannot be interrupted into sustained silence');
  }
  assert(loop.volume > fadingVolume, 'the restarted loop fades back in');
  assert.equal(windy.live.media.length, initialMedia + 1, 'reapplication never creates a second media element');
  assert.equal(music.getMusicDebugState().windblownSources.length, 1, 'mobile report exposes the active source');
  enemy.x = 64 * 11;
  music.updateFurnitureSfxSources();
  assert(loop.paused && music.getMusicDebugState().windblownSources.length === 0, 'leaving the audible radius releases the transport');
  enemy.x = 64;
  music.syncWindblownSource(enemy);
  enemy.health = 0;
  music.updateFurnitureSfxSources();
  assert.equal(music.getMusicDebugState().windblownSources.length, 0, 'dead enemies retire their source');
  enemy.health = 100;
  music.syncWindblownSource(enemy);
  music.unregisterFurnitureSfxSourcesForArea(enemy.areaId);
  assert.equal(music.getMusicDebugState().windblownSources.length, 0, 'area teardown removes the actor lease');
  music.syncWindblownSource(enemy);
  const resumedLoop = windy.live.media.at(-1);
  windy.live.now += 100;
  music.updateFurnitureSfxSources();
  assert(resumedLoop._musicTarget > 0, 'autoplay unlock can see the desired audible target');
  resumedLoop.currentTime = 7;
  music.restartWindblownSource(enemy);
  windy.live.now += 150;
  music.updateFurnitureSfxSources();
  assert(resumedLoop.volume > 0 && resumedLoop.currentTime === 7, 'a low-FPS frame cannot skip directly to the silent seek');
  windy.live.now += 150;
  music.updateFurnitureSfxSources();
  assert.equal(resumedLoop.currentTime, 0, 'second slow frame completes the fade before the seek');
  assert.equal(resumedLoop.volume, 0);
  windy.live.now += 100;
  music.updateFurnitureSfxSources();
  const endLoading = music.beginQuietLoading({ areaLoad: true });
  assert.equal(music.getMusicDebugState().windblownSources.length, 0, 'travel removes actor sources before collecting resume transports');
  assert(resumedLoop.paused && resumedLoop._musicRetired);
  endLoading();
  assert(resumedLoop.paused, 'the loading resume closure cannot resurrect retired sources');

  const local = windy.player; // No areaId: local player area follows the real listener.
  local.wind = 1;
  music.syncWindblownSource(local);
  const playerLoop = windy.live.media.at(-1);
  windy.live.now += 100;
  music.updateFurnitureSfxSources();
  assert.match(playerLoop.src, /sfx_windblown_body_bright\.ogg$/);
  assert(playerLoop.volume >= .65 && !playerLoop.paused, 'even a single Windblown point makes the local body audibly windy');
  assert.equal(music.getMusicDebugState().windblownSources[0].localPlayer, true);
  music.syncWindblownSource(local);
  assert.equal(windy.live.media.at(-1), playerLoop, 'the local player reuses one transport');
  const companion = { x: 64, y: 64, health: 100, areaId: windy.live.area, wind: 25 }; // Live companion also owns a resource-driven body loop.
  windy.window.Combat.deps.companionObjects = new Set([companion]);
  music.syncWindblownSource(companion);
  assert.equal(music.getMusicDebugState().windblownSources.length, 2);
  windy.window.Combat.deps.companionObjects.delete(companion);
  music.updateFurnitureSfxSources();
  assert.equal(music.getMusicDebugState().windblownSources.length, 1, 'despawned companion releases its loop');
  const crowd = [7, 6, 5, 4, 2].map(tiles => ({ x: 64 + tiles * 64, y: 64, health: 100, areaId: windy.live.area, wind: 50 }));
  windy.window.Combat.deps.companionObjects = new Set(crowd);
  crowd.forEach(actor => music.syncWindblownSource(actor));
  const heard = music.getMusicDebugState().windblownSources;
  assert.equal(heard.length, 4, 'a crowd is capped');
  assert.equal(heard.filter(source => source.localPlayer).length, 1, 'the player keeps their own loop');
  assert.deepEqual(heard.filter(source => !source.localPlayer).map(source => source.distanceTiles).sort().join(), '2,4,5', 'nearest bodies win');
  windy.window.Combat.deps.companionObjects = new Set();
  music.updateFurnitureSfxSources();
  local.wind = 0;
  music.updateFurnitureSfxSources();
  assert(playerLoop.paused && music.getMusicDebugState().windblownSources.length === 0, 'player recovery retires the sound');
  local.wind = 10;
  music.syncWindblownSource(local);
  windy.live.area = 'map_western_slope';
  music.updateFurnitureSfxSources();
  assert.equal(music.getMusicDebugState().windblownSources.length, 0, 'area change retires the old local transport');
  music.syncWindblownSource(local);
  assert.equal(music.getMusicDebugState().windblownSources[0].area, windy.live.area, 'local wind can reacquire in the new area');


  // Actual ResourceSystem -> Music -> AudioSystem pipeline, in a cave and a ruin.
  for (const area of ['map_i_dev_random_ruin', 'map_i_town_mine_f_1', 'map_i_den_banubu']) {
    const interior = await createRuntime(area);
    const { window: w, live, player, context } = interior;
    const nodes = []; // Fake only browser audio nodes; production panner routing and resource application run unchanged.
    const node = (kind, props = {}) => {
      const n = { kind, targets: [], connect(target) { this.targets.push(target); return target; },
        disconnect() { this.targets.length = 0; }, ...props };
      nodes.push(n);
      return n;
    };
    const param = () => ({ value: 0, setTargetAtTime(value) { this.value = value; } });
    const ctx = { state: 'running', currentTime: 0, destination: node('destination'),
      createGain: () => node('gain', { gain: param() }),
      createMediaElementSource: media => node('media', { media }),
      createPanner: () => node('panner', { positionX: param(), positionY: param(), positionZ: param() }) };
    w._footstepAudioCtx = ctx;
    let updateDirections;
    w.RuntimeFrameScheduler = { register(name, fn) { if (name === 'combat-spatial-listener') updateDirections = fn; } };
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../docs/js/audio-system.js'), 'utf8'), context);
    w.AudioSystem.init({ player, TILE: 64, getCurrentArea: () => live.area, worldSurfaceY: () => 0 });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../docs/js/combat/resource-system.js'), 'utf8'), context);
    const target = { x: player.x + 4 * 64, y: player.y, areaId: area, health: 100, maxHealth: 100, stamina: 100, maxStamina: 100, footing: 100 };
    w.Combat = { deps: { player, hostileObjects: new Set([target]) } };
    w.ResourceSystem.initEntity(target);
    w.ResourceSystem.addAffliction(target, 'windblownStamina', 50);
    assert.equal(w.Music.getMusicDebugState().windblownSources.length, 1, 'application creates the interior loop even before the first resource tick');
    live.now += 100;
    w.Music.updateFurnitureSfxSources();
    const report = w.Music.getMusicDebugState().windblownSources[0];
    assert.equal(report.backend, 'equalpower');
    assert.match(report.url, /sfx_windblown_body_bright\.ogg$/);
    assert(report.volume > .35 && !report.paused, 'wind is audible four tiles away in a quiet interior');
    const panner = nodes.find(n => n.kind === 'panner');
    const mediaNode = nodes.find(n => n.kind === 'media');
    const gain = mediaNode.targets[0]; // Media is routed through controlled gain and then the actual shared directional panner.
    assert.equal(gain.targets[0], panner);
    assert.equal(panner.positionX.value, 4);
    assert.equal(gain.gain.value, report.volume);
    target.x = player.x - 2 * 64;
    live.now += 100;
    updateDirections(live.now);
    w.Music.updateFurnitureSfxSources();
    assert.equal(panner.positionX.value, -2, 'moving across the listener moves the actual directional emitter');
    assert(gain.gain.value > report.volume, 'moving nearer increases the actual routed gain');
    target.x = player.x;
    target.worldY = 12; // Directly above the listener on a different shaft floor.
    live.now += 100;
    w.Music.updateFurnitureSfxSources();
    assert.equal(w.Music.getMusicDebugState().windblownSources.length, 0, 'vertical separation alone retires far-away wind');
    assert.equal(gain.gain.value, 0);
    target.worldY = 0;
    live.now += 100;
    w.Music.updateFurnitureSfxSources(); // No ResourceSystem tick or fresh hit.
    live.now += 100;
    w.Music.updateFurnitureSfxSources();
    assert.equal(w.Music.getMusicDebugState().windblownSources.length, 1, 'already afflicted actor reacquires when it returns within 3D range');
    const reacquired = nodes.filter(n => n.kind === 'media').at(-1);
    assert.notEqual(reacquired, mediaNode, 'retired media cannot be resurrected');
    assert(reacquired.targets[0].gain.value > .65);
    const finishLoad = w.Music.beginQuietLoading({ areaLoad: true });
    assert.equal(w.Music.getMusicDebugState().windblownSources.length, 0);
    finishLoad();
    w.Music.updateFurnitureSfxSources();
    assert.equal(w.Music.getMusicDebugState().windblownSources.length, 1, 'loading completion reacquires even with no resource tick');
    const finalMedia = nodes.filter(n => n.kind === 'media').at(-1);
    const finalGain = finalMedia.targets[0];
    const finalPanner = finalGain.targets[0];
    w.ResourceSystem.removeAffliction(target, 'windblownStamina', 100);
    assert.equal(finalGain.gain.value, 0);
    assert.equal(finalMedia.targets.length, 0);
    assert.equal(finalPanner.targets.length, 0);
    assert.equal(w.Music.getMusicDebugState().windblownSources.length, 0, 'cleanse releases the interior sound and panner');
  }

  console.log('music-cycle-runtime: event ordering, real config/manifests, HTTP recovery, playback reporting, ruin vault BGM handoff, and Western Slope day/night passed');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
