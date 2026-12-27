// The Hakaru twins' story scenes, unlocked by friendship with Namu'i or Taku'a:
//   1. "argument" — entering the temple while both twins are inside, the player
//      overhears them in their room.
//   2. "papers"   — entering the Watchhouse, the player catches Spearhead
//      burning the twins' bounty notices in his office.
// Both are ordinary AuthoredCutsceneRuntime scenes; the paper throw, the burnt
// paper sliding out of the hearth and the bounty picture are custom beats
// registered on window.CutsceneCustomStages. Seen flags live in the world's
// story record (OpeningStoryCutscene.getStory/updateStory).
(function (global) {
  'use strict';

  const TWINS = Object.freeze(['namui_u_hakaru', 'takua_ao_hakaru']);
  const SPEARHEAD = 'spearhead_unumanuk';
  const BOUNTY_IMAGE = 'assets/hud/akahu_bounty.png';
  const IMAGE_HOLD_MS = 3200;
  const BOUNTY_TEXT = "NAMU'I U HAKARU and TAKU'A AO HAKARU ---- WANTED for MURDER\nREWARD: 50,000 TBU EACH.\nWill take DEAD or ALIVE";
  const POLL_MS = 500;
  const HEARTH = Object.freeze({ x: 18, y: 0.28, z: 4.05 }); // Mouth of f_watch_office_hearth (map_i_watchhouse), just clear of its own flames so each burst reads.
  const SLIDE_END = Object.freeze({ x: 17.6, z: 4.6 }); // Where the escaped paper stops, just short of the player's last tile.

  // `places`: arriving anywhere in this set from outside it is what triggers the scene.
  // `together`: NPCs who must also be somewhere in that set (any room of it).
  const TEMPLE = Object.freeze(['map_i_temple', 'map_i_temple_basement', 'map_i_temple_basement_twins', 'map_i_temple_basement_hunundi']);
  const SCENES = Object.freeze({
    argument: Object.freeze({ mapId: 'map_i_temple_basement_twins', places: TEMPLE, together: TWINS, hearts: 2, flag: 'hakaruArgumentSeen' }),
    papers: Object.freeze({ mapId: 'map_i_watchhouse', places: Object.freeze(['map_i_watchhouse']), hearts: 4, flag: 'hakaruPapersSeen', after: 'argument' }),
  });

  const debug = { playing: null, lastPlayed: null, lastError: null, imageLoaded: null };
  let attemptedPlaces = null; // One attempt per visit; a failed or interrupted scene waits for the next entry.

  const runtime = () => global.AuthoredCutsceneRuntime;
  const profile = () => global.__hobunjiPlayerProfile;
  const story = () => global.OpeningStoryCutscene?.getStory?.(profile()) || {};
  const log = (message, level = 'info') => global.__farmLog?.('[hakaru-story] ' + message, level);
  const hearts = () => Math.max(...TWINS.map(id => Number(global.NpcFavorBalance?.relationshipHeartsForNpc?.(id)) || 0));

  // ── Scene payloads ───────────────────────────────────────────────────
  const talk = (id, speakerId, text) => ({ id, type: 'talk', speakerId, text, next: '__next__' });
  const turn = (id, actorId, targetActorId, duration = 0.3) => ({ id, type: 'turn', actorId, mode: 'actor', targetActorId, duration, next: '__next__' });
  const move = (id, actorId, c, r, extra) => ({ id, type: 'move', actorId, targetWorld: { c, r }, speed: 'normal', navigate: true, next: '__next__', ...extra });
  const door = (id, doorId, doorState) => ({ id, type: 'furniture', doorId, doorState, duration: 0.45, next: '__next__' });
  const shot = (id, position, target, fovDeg = 52) => ({ id, type: 'camera', cameraMode: 'authored', duration: 0.1, camera: { id, position, target, fovDeg, blendSeconds: 0.6 }, next: '__next__' });

  function buildArgumentScene(records, player) {
    const npc = (id, npcId, name, c, r, rotation) => ({ id, name, npcId, npcRecord: records.get(npcId), worldC: c, worldR: r, rotation, pose: 'standing' });
    // Authored shots: the automatic dialogue close-up lands inside the other twin in a room this small.
    // Characters stand ~0.7 units tall; aiming at floor height keeps them above the dialogue box.
    const both = id => shot(id, { x: 9.5, y: 1.3, z: 6.3 }, { x: 9.5, y: 0.02, z: 8.5 }, 55);
    const onTakua = id => shot(id, { x: 9.1, y: 0.95, z: 7.1 }, { x: 10.5, y: 0.05, z: 8.5 }, 48);
    const onNamui = id => shot(id, { x: 9.9, y: 0.95, z: 7.1 }, { x: 8.5, y: 0.05, z: 8.5 }, 48);
    return {
      version: 6, title: 'Hakaru — the argument', mapId: SCENES.argument.mapId,
      actors: [
        { id: 'player', name: String(player?.nickname || 'Farmer'), isPlayer: true, visible: false, worldC: 9, worldR: 6, rotation: 0, pose: 'standing' },
        npc('namui', TWINS[0], 'Namu’i', 8, 8, 90),
        npc('takua', TWINS[1], 'Taku’a', 10, 8, 270),
      ],
      stages: [
        both('arg_open'),
        { id: 'arg_fade_in', type: 'fade', direction: 'in', duration: 0.8, next: '__next__' },
        onTakua('arg_shot_1'),
        talk('arg_job', 'takua', 'A job at the watchhouse? The WATCHHOUSE? Have you lost your mind?'),
        onNamui('arg_shot_2'),
        talk('arg_fit_in', 'namui', 'I’m just trying to fit in! This is what you wanted, remember? To settle down and live a normal life.'),
        talk('arg_forgives', 'namui', 'Spearhead knows about what happened, what we did, and he forgives us, even wants to protect us.'),
        onTakua('arg_shot_3'),
        talk('arg_told', 'takua', 'You told him? Did you fall on your head when I wasn’t looking? How could you possibly trust a guard?'),
        talk('arg_career', 'takua', 'What in Muun-dai makes you think a watchman would put kindness ahead of his career? He’s probably just waiting for our bounty to increase so he can turn in a bigger reward, and probably get a promotion.'),
        onNamui('arg_shot_4'),
        talk('arg_father', 'namui', 'No, Tak. I didn’t tell him. Father Hunundi did.'),
        talk('arg_different', 'namui', 'And the people here are different. Hobunji Hollow isn’t Ahanu’ey’i.'),
        onTakua('arg_shot_5'),
        talk('arg_parapuki', 'takua', 'Na, people like that exist only in Parapuki-stories. Everyone is selfish. It’s always been true and always will be.'),
        shot('arg_door_shot', { x: 12.4, y: 1.6, z: 8.9 }, { x: 9.2, y: 0, z: 7.5 }, 55),
        door('arg_door', 'door_9_5', 'open'),
        { id: 'arg_enter', type: 'animation', actorId: 'player', animKind: 'none', resultPose: 'standing', duration: 0.1, visible: true, next: '__next__' },
        move('arg_walk_in', 'player', 9, 7),
        turn('arg_namui_turns', 'namui', 'player', 0),
        turn('arg_takua_turns', 'takua', 'player', 0.9),
        { id: 'arg_hush', type: 'caption', speakerName: '', text: 'The argument stops dead.', next: '__next__' },
        { id: 'arg_fade_out', type: 'fade', direction: 'out', duration: 0.8, next: '__end__' },
      ],
    };
  }

  function buildPapersScene(records, player) {
    return {
      version: 6, title: 'Hakaru — old paperwork', mapId: SCENES.papers.mapId,
      hideNpcIds: [TWINS[0]], // Namu'i works the front desk here by day; she must not watch her own notice burn.
            actors: [
        { id: 'player', name: String(player?.nickname || 'Farmer'), isPlayer: true, worldC: 17, worldR: 7, rotation: 180, pose: 'standing' },
        { id: 'spearhead', name: 'Spearhead', npcId: SPEARHEAD, npcRecord: records.get(SPEARHEAD), worldC: 17, worldR: 5, rotation: 180, pose: 'standing' },
      ],
      stages: [
        { id: 'papers_fade_in', type: 'fade', direction: 'in', duration: 0.8, next: '__next__' },
        shot('papers_watch', { x: 16.3, y: 1.45, z: 7.7 }, { x: 17.8, y: 0.06, z: 4.5 }, 46),
        { id: 'papers_throw', type: 'custom', action: 'hakaru_throw', actorId: 'spearhead', count: 4, next: '__next__' },
        turn('papers_notice', 'spearhead', 'player', 0.8),
        shot('papers_caught', { x: 16.7, y: 1.1, z: 7.5 }, { x: 17.6, y: 0.02, z: 5.4 }, 46),
        talk('papers_oh', 'spearhead', 'Oh! I, uh… didn’t see you come in.'),
        talk('papers_excuse', 'spearhead', 'Just clearing out some old paperwork. Trying to keep, um… organized.'),
        move('papers_step_aside', 'player', 16, 7),
        door('papers_office_open', 'door_17_8', 'open'),
        { ...move('papers_to_hall', 'spearhead', 17, 9), cameraMode: 'follow', followActorIds: ['spearhead'], cameraOffset: { x: -1.2, y: 2.2, z: 3.2 }, fovDeg: 50, blendSeconds: 0.8 },
        door('papers_front_open', 'door_10_19', 'open'),
        move('papers_leave', 'spearhead', 10, 19, { waitForArrival: false }),
        { id: 'papers_leave_beat', type: 'camera', duration: 3, waitForActors: ['spearhead'], next: '__next__' },
        { id: 'papers_gone', type: 'animation', actorId: 'spearhead', animKind: 'none', resultPose: 'standing', duration: 0.1, visible: false, next: '__next__' },
        shot('papers_hearth', { x: 16.6, y: 1.3, z: 6.6 }, { x: 17.7, y: 0.05, z: 4.4 }, 46),
        { id: 'papers_slide', type: 'custom', action: 'hakaru_slide', next: '__next__' },
        move('papers_approach', 'player', 17, 5),
        turn('papers_face_fire', 'player', 'player', 0),
        { id: 'papers_image', type: 'custom', action: 'hakaru_image', next: '__next__' },
        { id: 'papers_read', type: 'caption', speakerName: '', text: BOUNTY_TEXT, next: '__next__' },
        { id: 'papers_image_clear', type: 'custom', action: 'hakaru_image_clear', next: '__next__' },
        { id: 'papers_fade_out', type: 'fade', direction: 'out', duration: 0.8, next: '__end__' },
      ],
    };
  }

  // ── Custom beats ─────────────────────────────────────────────────────
  // Runs step(seconds, dt) every frame for `duration` seconds or until the scene stops.
  function animate(context, duration, step) {
    return new Promise(resolve => {
      const start = performance.now();
      let last = start;
      const frame = () => {
        if (!context.isRunning()) return resolve();
        const now = performance.now(), elapsed = (now - start) / 1000;
        step(Math.min(duration, elapsed), Math.min(0.05, (now - last) / 1000));
        last = now;
        if (elapsed >= duration) return resolve();
        requestAnimationFrame(frame);
      };
      frame();
    });
  }

  function own(context, object) {
    context.scene.add(object);
    context.cleanups.push(() => {
      object.parent?.remove(object);
      object.geometry?.dispose?.();
      for (const material of [].concat(object.material || [])) { material.map?.dispose?.(); material.dispose?.(); }
    });
    return object;
  }

  // A sheet that hits the fire: the shared campfire flame flares on it while it shrinks away.
  async function burn(context, sheet) {
    const THREE = global.THREE;
    const anchor = own(context, new THREE.Group());
    anchor.position.copy(sheet.position);
    const flame = global.PersistentGroundFire?.attachCampfireFlame?.(anchor, { scale: 1.1, rateScale: 1.4 });
    let disposed = false;
    const disposeFlame = () => { if (!disposed) { disposed = true; flame?.dispose(); } };
    context.cleanups.push(disposeFlame);
    await animate(context, 0.7, (t, dt) => {
      flame?.update(dt, t < 0.45);
      sheet.scale.setScalar(Math.max(0.001, 1 - t / 0.45));
      sheet.visible = t < 0.45;
    });
    disposeFlame();
  }

  // Spearhead's ninja-star flick: the sheet is drawn across the chest, whipped
  // forward, and spins flat into the hearth.
  async function throwPapers(context) {
    const THREE = global.THREE, gear = global.NpcHeldEquipment;
    const walker = context.entities.get(context.stage.actorId)?.walker;
    if (!walker) return;
    context.cleanups.push(() => gear?.releaseScriptedHands?.(walker));
    const height = Number(walker.avatarHeight) || 1.1;
    const origin = walker.root.position, hearth = new THREE.Vector3(HEARTH.x, origin.y + HEARTH.y, HEARTH.z);
    const forward = new THREE.Vector3(hearth.x - origin.x, 0, hearth.z - origin.z).normalize();
    const right = new THREE.Vector3(-forward.z, 0, forward.x);
    const yaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(forward.x, forward.z));
    const handQ = new THREE.Quaternion(), hand = new THREE.Vector3();
    const at = (side, up, ahead) => new THREE.Vector3().copy(origin).addScaledVector(right, side * height).addScaledVector(forward, ahead * height).setY(origin.y + up * height);
    const rest = at(0.22, 0.45, 0.08), cocked = at(-0.12, 0.66, 0.16), released = at(0.36, 0.68, 0.34);
    const place = position => {
      gear?.handQuaternion?.(walker, handQ);
      handQ.premultiply(yaw);
      gear?.poseHand?.(walker, 'right', position, handQ);
    };
    const count = Math.max(1, Number(context.stage.count) || 4), burns = [];
    for (let i = 0; i < count && context.isRunning(); i++) {
      const sheet = own(context, global.TownProposals.makeSheet(THREE));
      await animate(context, 0.34, t => {
        const k = t / 0.34;
        place(hand.lerpVectors(i ? released : rest, cocked, k * k * (3 - 2 * k)));
        sheet.position.copy(hand).addScaledVector(forward, 0.08);
      });
      await animate(context, 0.12, t => {
        place(hand.lerpVectors(cocked, released, t / 0.12));
        sheet.position.copy(hand).addScaledVector(forward, 0.08);
        sheet.rotation.y += 0.5;
      });
      const from = sheet.position.clone();
      const to = hearth.clone().addScaledVector(right, (i % 2 ? 1 : -1) * 0.12);
      burns.push(animate(context, 0.42, (t, dt) => {
        const k = t / 0.42;
        sheet.position.lerpVectors(from, to, k);
        sheet.position.y += Math.sin(Math.PI * k) * 0.22;
        sheet.rotation.y += dt * 34;
        sheet.rotation.z = Math.sin(k * Math.PI * 2) * 0.12;
      }).then(() => burn(context, sheet)));
      await animate(context, 0.2, () => place(released));
    }
    await animate(context, 0.3, t => place(hand.lerpVectors(released, rest, t / 0.3)));
    gear?.releaseScriptedHands?.(walker);
    await Promise.all(burns);
  }

  function burntPaperMaterial(THREE) {
    const canvas = document.createElement('canvas');
    canvas.width = 256; canvas.height = 180;
    const ctx = canvas.getContext('2d');
    let seed = 7;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647; // Same scorch every time.
    const edge = [];
    for (let i = 0; i <= 10; i++) edge.push([i * 25.6, rand() * 16]);
    for (let i = 1; i <= 7; i++) edge.push([256 - rand() * 18, i * 25.7]);
    for (let i = 9; i >= 0; i--) edge.push([i * 25.6, 180 - rand() * (i > 6 ? 46 : 14)]);
    for (let i = 6; i >= 1; i--) edge.push([rand() * 14, i * 25.7]);
    const outline = () => { ctx.beginPath(); edge.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](x, y)); ctx.closePath(); };
    outline(); ctx.fillStyle = '#e7dcc4'; ctx.fill();
    ctx.save(); ctx.clip();
    ctx.strokeStyle = '#4a3d2c'; ctx.lineWidth = 3;
    for (let y = 46; y < 140; y += 22) {
      ctx.beginPath(); ctx.moveTo(34, y);
      for (let x = 34; x < 220; x += 9) ctx.lineTo(x, y + (rand() - 0.5) * 9);
      ctx.stroke();
    }
    for (const [width, color] of [[38, 'rgba(150,88,32,.45)'], [20, '#5a2f12'], [9, '#140b06']]) { outline(); ctx.lineWidth = width; ctx.strokeStyle = color; ctx.stroke(); }
    ctx.restore();
    const surface = global.HobunjiSpritePngSurface;
    return surface.makeMaterial(THREE, surface.makeCanvasTexture(THREE, canvas, 'hakaru_burnt_paper'), 'hakaru_burnt_paper');
  }

  async function slidePaper(context) {
    const THREE = global.THREE;
    const sheet = own(context, global.TownProposals.makeSheet(THREE, burntPaperMaterial(THREE)));
    const floorY = context.entities.get('player')?.root.position.y || 0;
    await animate(context, 1.5, t => {
      const k = 1 - Math.pow(1 - t / 1.5, 3);
      sheet.position.set(HEARTH.x + (SLIDE_END.x - HEARTH.x) * k, floorY + 0.012 + Math.max(0, 1 - t / 0.4) * (HEARTH.y - 0.012), HEARTH.z + 0.1 + (SLIDE_END.z - HEARTH.z - 0.1) * k);
      sheet.rotation.y = k * 1.9;
    });
    await animate(context, 0.6, () => {});
  }

  // The notice itself, whole and uncropped: full screen first, then fitted above the
  // dialogue box and left there while its translation is read. A missing file is
  // logged and skipped; the translation still tells the player what it says.
  const INSERT_ID = 'hakaruBountyInsert';
  function clearBountyImage() {
    document.getElementById(INSERT_ID)?.remove();
    document.body.classList.remove('hakaru-poster-up');
  }

  function showBountyImage(context) {
    return new Promise(resolve => {
      const root = document.createElement('div');
      root.id = INSERT_ID;
      const image = document.createElement('img');
      image.alt = 'A scorched notice written in an unfamiliar script';
      let timer = null, done = false;
      const finish = keep => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (keep === true) root.classList.add('beside-dialogue'); else clearBountyImage();
        resolve();
      };
      context.cleanups.push(() => { finish(); clearBountyImage(); });
      image.onload = () => {
        if (done) return;
        debug.imageLoaded = true;
        clearTimeout(timer);
        root.classList.add('shown');
        timer = setTimeout(() => finish(true), IMAGE_HOLD_MS + 350);
      };
      image.onerror = () => {
        debug.imageLoaded = false;
        log(BOUNTY_IMAGE + ' could not be loaded', 'warn');
        finish();
      };
      timer = setTimeout(finish, 8000); // A stalled download must not hang the scene.
      root.appendChild(image);
      document.body.appendChild(root);
      document.body.classList.add('hakaru-poster-up'); // Lifts the dialogue box over the insert (style.css).
      image.src = BOUNTY_IMAGE;
    });
  }

  global.CutsceneCustomStages = Object.assign(global.CutsceneCustomStages || {}, {
    hakaru_throw: throwPapers,
    hakaru_slide: slidePaper,
    hakaru_image: showBountyImage,
    hakaru_image_clear: clearBountyImage,
  });

  // ── Unlocking and playback ───────────────────────────────────────────
  async function loadRecords() {
    const db = global.LocalDBOverrides
      ? await global.LocalDBOverrides.loadDatabase('npcDatabase')
      : await fetch('config/npcs/hobunji-starter-npc-database.json').then(response => response.json());
    const records = new Map((db?.npcs || []).map(record => [record.id, record]));
    const missing = [...TWINS, SPEARHEAD].filter(id => !records.has(id));
    if (missing.length) throw new Error('Missing NPC records: ' + missing.join(', '));
    return records;
  }

  async function play(key) {
    const scene = SCENES[key];
    if (!scene || debug.playing || !runtime()?.run) return false;
    debug.playing = key;
    debug.lastError = null;
    document.body.classList.add('hakaru-story-scene');
    try {
      const records = await loadRecords();
      const build = key === 'argument' ? buildArgumentScene : buildPapersScene;
      const result = await runtime().run(build(records, profile()));
      if (!result?.ok) throw new Error(result?.reason || 'The scene did not finish.');
      global.OpeningStoryCutscene?.updateStory?.(profile(), { [scene.flag]: true });
      debug.lastPlayed = key;
      return true;
    } catch (error) {
      debug.lastError = error?.message || String(error);
      log(key + ' failed: ' + debug.lastError, 'warn');
      return false;
    } finally {
      debug.playing = null;
      document.body.classList.remove('hakaru-story-scene');
    }
  }

  // Which scene (if any) is due on arriving at `area`.
  function dueScene(area) {
    const seen = story();
    return Object.keys(SCENES).find(key => {
      const scene = SCENES[key];
      return scene.places.includes(area) && !seen[scene.flag] && (!scene.after || seen[SCENES[scene.after].flag])
        && hearts() >= scene.hearts
        && (scene.together || []).every(id => scene.places.includes(runtime()?.npcArea?.(id)));
    }) || null;
  }

  function poll() {
    if (!global.__hobunjiGameStarted || global.__hobunjiCutscenePreview || profile()?.isWorldOwner !== true) return;
    const area = runtime()?.currentArea?.();
    if (attemptedPlaces && !attemptedPlaces.includes(area)) attemptedPlaces = null; // Moving between a place's rooms is not a new arrival.
    if (!area || attemptedPlaces || debug.playing || !runtime().canStart?.()) return;
    const places = Object.values(SCENES).find(scene => scene.places.includes(area))?.places;
    if (!places) return;
    attemptedPlaces = places; // Judged once on arrival, so a scene never ambushes the player mid-visit.
    const key = dueScene(area);
    if (key) void play(key);
  }

  global.setInterval?.(poll, POLL_MS);
  global.HakaruStory = Object.freeze({
    SCENES, BOUNTY_TEXT, play, dueScene, buildArgumentScene, buildPapersScene,
    debugSnapshot: () => ({ ...debug, hearts: hearts(), seen: Object.fromEntries(Object.entries(SCENES).map(([key, scene]) => [key, !!story()[scene.flag]])) }),
  });
  global.DevCompanion?.registerStateProvider?.('hakaruStory', () => global.HakaruStory.debugSnapshot());
})(window);
