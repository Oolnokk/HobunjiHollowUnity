// CoopCombat: what fights leave lying around, shown and felt in every window of a co-op session (see MULTIPLAYER.md).
//
//   Traps, barricades  stand in every window there. A trap is sprung by whoever runs the creature that steps in it; a
//                      barricade counts the hits from all windows, and each hit is reported by the one that made it.
//   Ground fire        burns in every window. Each window burns only what it runs itself: its player, pets and creatures.
//   Flasks             fly in every window, but shatter where the thrower's shatters. The thrower's window splashes the
//                      creatures; every other window decides what the splash does to its own player.
//   Blasts             the same: creatures from the window that set it off, each player in their own.
//   Hooks              whoever swings the hook carries and throws the creature in their window; the window that runs it holds
//                      it still and puts it where it hangs. Damage of the landing travels as an ordinary hit.
//   Talons             a Tzatzul's own window flies it; the carried player's window hangs its player on the copy of the bird.
//   Trails and sounds  of a fight are only for show.
//
// Everything here goes to the players in the same area. Someone who walks in is told what is already standing and burning.
// Messages are `world` messages (js/coop-session.js) whose `k` starts with "c:".
(() => {
  'use strict';
  const MAX_TRAIL_TILES = 24, // Longer than any weapon.
     MAX_BLAST_TILES = 12;
  let link = null, applying = 0, serial = 0; // applying: inside a received message, so nothing is sent back.
  const arrived = new Map();     // peer id -> area, to greet whoever walks in.
  const stats = { sent: 0, taken: 0, refused: 0, greeted: 0 };

  const finite = value => typeof value === 'number' && Number.isFinite(value);
  const all = (...values) => values.every(finite);
  const r2 = value => Math.round(value * 100) / 100;
  const r3 = value => Math.round(value * 1000) / 1000;
  const point = p => [r3(p.x), r3(p.y), r3(p.z)];
  const isPoint = p => Array.isArray(p) && p.length === 3 && p.every(finite);
  const xyz = p => ({ x: p[0], y: p[1], z: p[2] });
  const deps = () => window.Combat?.deps || null;
  const here = () => deps()?.getCurrentArea?.() ?? null;
  const me = () => window.ActorRegistry?.getLocalPlayer?.() || deps()?.player || null;
  const tile = () => deps()?.TILE || 55;

  function audience(area) {
    if (!link || applying || !area) return false;
    for (const id of link.peers()) if (link.areaOf(id) === area) return true;
    return false;
  }
  function tell(k, area, body, options) {
    if (!audience(area)) return false;
    link.send({ k, area, ...body }, null, options);
    stats.sent++;
    return true;
  }
  // Runs something that other windows find out for themselves.
  function quietly(fn) { applying++; try { return fn(); } finally { applying--; } }
  const newId = () => (link ? link.selfId : 'own') + ':' + (++serial);

  // Who did it, for the other windows: 0 the player, n one of our creatures, null nobody.
  const refOf = actor => (!actor ? null : actor === me() ? 0 : window.CoopCreatures?.refOf?.(actor) ?? null);
  const actorOf = (author, ref) => (ref === 0 ? link.entityOf(author) : Number.isInteger(ref) ? window.CoopCreatures?.copyOf?.(author, ref) ?? null : null);

  // ── Traps (js/combat/battle-tactics.js) ─────────────────────────────
  const trapBody = trap => ({ id: trap.id, x: r2(trap.x), y: r2(trap.y), s: r2(trap.remaining), shut: !!trap.target || !!trap.shut });
  function noteTrap(trap) { trap.id ||= newId(); tell('c:trap', trap.area, trapBody(trap)); }
  function noteTrapShut(trap, c) { if (trap.id) tell('c:trap-shut', trap.area, { id: trap.id, by: refOf(c) }); }
  function noteTrapGone(trap) { if (trap.id) tell('c:trap-gone', trap.area, { id: trap.id }); }

  // ── Barricades (js/combat/battle-barricades.js) ──────────────────────────
  const wallBody = b => ({ at: [b.col, b.row, b.dx, b.dz], hits: b.hits, lit: b.burnLeft });
  const noteWall = b => tell('c:wall', b.area, wallBody(b));
  const noteWallHit = (b, from, source) => tell('c:wall-hit', b.area, { at: [b.col, b.row], p: point(from), why: source });
  const noteWallLit = b => tell('c:wall-lit', b.area, { at: [b.col, b.row] });
  const noteWallGone = (b, reason) => tell('c:wall-gone', b.area, { at: [b.col, b.row], why: reason });

  // ── Fire (js/persistent-ground-fire.js) ───────────────────────────────
  function noteFire({ killCreditAttacker, ...fire }) { tell('c:fire', String(fire.area), { fire, by: refOf(killCreditAttacker) }); }
  function noteDoused({ area, x, z, y }) { tell('c:douse', area, { p: [x, y, z] }); }

  // ── Flasks (js/alchemy-flasks.js) ───────────────────────────────────
  function noteFlask(shot) {
    shot.coopId = newId();
    const f = shot.flight;
    tell('c:flask', shot.area, { id: shot.coopId, by: refOf(shot.sourceEntity), recipe: shot.payload.recipeId, tier: shot.payload.potencyTier, o: point(shot.origin), to: point(shot.target),
      v: f ? [r3(f.vx), r3(f.vy), r3(f.vz)] : null, s: r3(shot.durationS), wait: r3(shot.releaseDelayS || 0), r: r3(shot.flaskmasterRadius || 1), foe: shot.playerOwned === false });
  }
  function noteBurst(shot, radius, factor) {
    tell('c:burst', shot.area, { id: shot.coopId, by: refOf(shot.sourceEntity), recipe: shot.payload.recipeId, tier: shot.payload.potencyTier, p: point(shot.target), r: r3(radius), f: r3(factor), foe: shot.playerOwned === false });
  }
  const noteShatter = (recipeId, { area, x, y, z, radiusTiles }) => tell('c:shatter', area, { recipe: recipeId, p: [r3(x), r3(y), r3(z)], r: radiusTiles }, { reliable: false });

  // ── Blasts (js/shattercasks.js) ───────────────────────────────────────
  const BLAST_FIELDS = ['y', 'radius', 'damage', 'minimumDamage', 'knockbackPxS', 'tag', 'reason', 'afflictionBonuses', 'afflictionScale', 'burningHealth', 'footingDamage', 'footingDamageScale', 'footingDamageMultiplier', 'sourceId'];
  // True when other windows will decide for their own players.
  function noteBlast(area, x, z, options, fruit = false) {
    const o = {};
    for (const key of BLAST_FIELDS) if (options[key] != null) o[key] = options[key];
    return tell('c:blast', String(area), { x: r3(x), z: r3(z), o, by: refOf(options.responsibleActor), fruit });
  }
  const noteLook = (kind, area, x, z, y, variant) => tell('c:look', String(area), { kind, p: [r3(x), r3(y), r3(z)], variant }, { reliable: false });

  // ── Hooks (js/combat/battle-tactics.js) ─────────────────────────────────
  const HELD_MS = 50;
  let heldSentAt = -Infinity;
  const tellRunner = (k, c, body, options) => { // To the window that runs this copy, and only for copies.
    const copy = c?.coopCopy, area = copy && here();
    if (!area || applying || !link || link.areaOf(copy.author) !== area) return;
    link.send({ k, area, n: copy.num, ...body }, copy.author, options); stats.sent++;
  };
  function noteGrab(c) { heldSentAt = -Infinity; tellRunner('c:grab', c); }
  function noteHeld(c, p, q, flightS = 0) {
    if (!c?.coopCopy || performance.now() - heldSentAt < HELD_MS) return;
    heldSentAt = performance.now();
    tellRunner('c:held', c, { p: point(p), q: q ? [r3(q.x), r3(q.y), r3(q.z), r3(q.w)] : null, fly: r2(flightS) }, { reliable: false });
  }
  const noteLetGo = (c, at) => tellRunner('c:letgo', c, { at: at && all(at.x, at.y) ? [r2(at.x), r2(at.y)] : null });

  // ── Talons (js/tzatzul-flight-runtime.js) ───────────────────────────────
  // Our bird struck that player and wants to lift them. Their window answers c:lifted, or nothing.
  const noteTalons = (bird, player) => { if (link && player?.coopOwner) link.send({ k: 'c:lift', area: bird.areaId, bird: refOf(bird) }, player.coopOwner); };
  const noteTalonsOpen = (bird, player, reason, nestMapId) => { if (link && player?.coopOwner && !applying) link.send({ k: 'c:drop', area: bird.areaId, why: reason, nest: nestMapId || null }, player.coopOwner); };
  const noteSlipped = bird => tellRunner('c:slipped', bird);

  // ── Liches and headtakers ───────────────────────────────────────────────
  // js/combat/combat-lich.js, combat-special-liches.js and combat-maskbound-headtaker.js say what they cast. It flies, falls and bursts
  // in every window, and hurts in each only that window's own player. [kind] -> how many numbers it takes.
  const MAGIC = { bolt: 6, earth: 3, pillar: 2, ice: 3, stage: 1, trail: 3, stop: 2, mark: 2, head: 0, behead: 0, throw: 1 };
  const victimRef = actor => (actor?.isNetworkPlayer ? actor.coopOwner : refOf(actor)); // A player's id, 0 our player, or the number of a creature of ours.
  const victimOf = (author, ref) => (typeof ref === 'string' ? (ref === link.selfId ? me() : link.entityOf(ref)) : actorOf(author, ref));
  function noteMagic(kind, caster, v, target) {
    const by = caster?.coopCopy ? null : refOf(caster);
    if (by) tell('c:magic', caster.areaId || here(), { kind, by, v: v.map(r3), to: target ? victimRef(target) : null });
  }
  function seeMagic(author, m) {
    const caster = m.by ? actorOf(author, m.by) : null, victim = victimOf(author, m.to ?? null);
    if (!caster || !Object.hasOwn(MAGIC, m.kind) || !Array.isArray(m.v) || m.v.length !== MAGIC[m.kind] || !all(...m.v)) return;
    if (m.kind === 'behead') {
      if (victim === me() && caster.maskboundTroop === 'headtaker' && Math.hypot(caster.x - victim.x, caster.y - victim.y) < 4 * tile()) window.PlayerDowned?.dieImmediately?.('maskbound-headtaker');
    } else if (m.kind === 'mark' || m.kind === 'head') window.MaskboundHeadtaker?.showMagic(m.kind, caster, m.v, victim);
    else if (m.kind === 'throw') window.BossRadialThrow?.showBurst?.(caster, m.v[0] ? 'lich' : 'veteran', deps());
    else {
      window.HarlyaoLichCombat?.allowArea?.(m.area);
      if (m.kind === 'bolt' || m.kind === 'earth') window.HarlyaoLichCombat?.showSpell?.(m.kind, caster, victim, m.v);
      else window.SpecialHarlyaoLiches?.showMagic?.(m.kind, caster, m.v, deps());
    }
  }

  // ── For show: swings, stamps, sounds, voices ──────────────────────────────
  const SHOW = { reliable: false };
  function noteTrail(actor, yaw, pitch, o) {
    const by = refOf(actor);
    if (by !== null) tell('c:trail', actor.areaId || here(), { by, a: r3(yaw), up: r3(pitch), px: r2(o.rangePx || 0), cone: r3(o.halfConeRad || 0), color: finite(o.color) ? o.color : null, hold: o.holdS, fade: o.fadeS, thick: o.halfThickness, arch: o.archUnits }, SHOW);
  }
  const noteStamp = (area, x, y, z, color) => tell('c:stamp', area, { p: [r3(x), r3(y), r3(z)], color }, SHOW);
  // Sounds other windows would not make themselves: [function of AudioSystem] -> how its arguments travel.
  const SOUNDS = {
    playWeaponSlashSfx: { out: a => [finite(a[0]) ? a[0] : null, Number.isInteger(a[1]) ? a[1] : null, refOf(a[2] || me())], in: (author, a) => { const c = actorOf(author, a[2]); return c && [a[0] ?? undefined, a[1] ?? undefined, c]; } },
    playCreatureClawHit: { out: a => [refOf(a[0])], in: (author, a) => { const c = actorOf(author, a[0]); return c && [c]; } },
    playCreatureBark: { out: a => [refOf(a[0])], in: (author, a) => { const c = actorOf(author, a[0]); return c && [c]; } },
    playWeaponHitSfx: { at: 1, height: 7 }, playQuickAttackBonusSfx: { at: 0, height: 3 }, playComboFinisherBonusSfx: { at: 0, height: 3 }, playCounterShieldBlockSfx: { at: 0, height: 3 },
    playThrownCoverChopSfx: { at: 0, height: 3 }, playRangedImpactSfx: { at: 0, height: 4 },
  };
  function noteSound(name, area, args) {
    const how = SOUNDS[name];
    if (!how || !audience(area)) return;
    let list;
    if (how.out) list = how.out(args);
    else {
      list = Array.from(args, value => (value === undefined || typeof value === 'object' ? null : value));
      const origin = args[how.height];
      if (origin != null) list[how.height] = finite(origin) ? r3(origin) : window.AudioSystem?.captureImpactHeight?.(origin) ?? null;
    }
    tell('c:sound', area, { name, args: list }, SHOW);
  }
  function hearSound(author, m) {
    const how = typeof m.name === 'string' && Object.hasOwn(SOUNDS, m.name) ? SOUNDS[m.name] : null;
    if (!how || !Array.isArray(m.args) || m.args.length > 9) return;
    const args = how.in ? how.in(author, m.args) : m.args.map(value => value ?? undefined);
    if (!args || (!how.in && !(finite(args[how.at]) && finite(args[how.at + 1]) && args[how.at + 2] === m.area))) return;
    window.AudioSystem?.[m.name]?.(...args);
  }
  function noteVoice(actor, kind, args) { const by = link ? refOf(actor) : null; if (by !== null) tell('c:voice', actor.areaId || here(), { by, kind, args }, SHOW); }

  // ── Being told ───────────────────────────────────────────────────
  const isCell = at => Array.isArray(at) && at.length >= 2 && at.slice(0, 4).every(Number.isInteger);
  const flaskOf = m => { const d = window.AlchemySystem?.RECIPE_DEFS; return typeof m.recipe === 'string' && d && Object.hasOwn(d, m.recipe) && d[m.recipe].useMode === 'throw' ? d[m.recipe] : null; };
  const onePlace = m => m.area === here();

  const HANDLERS = {
    'c:trap': (author, m) => all(m.x, m.y, m.s) && typeof m.id === 'string' && window.BattleTactics?.mirrorTrap({ id: m.id, by: author, area: m.area, x: m.x, y: m.y, remaining: Math.min(20, m.s), shut: m.shut === true }),
    'c:trap-shut': (author, m) => window.BattleTactics?.shutMirroredTrap(m.id, actorOf(author, m.by)),
    'c:trap-gone': (author, m) => window.BattleTactics?.removeMirroredTrap(m.id),
    'c:wall': (author, m) => isCell(m.at) && m.at.length === 4 && Math.abs(m.at[2]) + Math.abs(m.at[3]) === 1
      && window.BattleBarricades?.raiseShared({ area: m.area, col: m.at[0], row: m.at[1], dx: m.at[2], dz: m.at[3], hits: Number.isInteger(m.hits) ? m.hits : 0, burnLeft: finite(m.lit) ? m.lit : null, by: author }),
    'c:wall-hit': (author, m) => isCell(m.at) && isPoint(m.p) && window.BattleBarricades?.applyShared('hit', m.area, m.at[0], m.at[1], xyz(m.p), String(m.why || 'melee')),
    'c:wall-lit': (author, m) => isCell(m.at) && window.BattleBarricades?.applyShared('lit', m.area, m.at[0], m.at[1]),
    'c:wall-gone': (author, m) => isCell(m.at) && window.BattleBarricades?.applyShared('gone', m.area, m.at[0], m.at[1], null, String(m.why || '')),
    'c:fire': (author, m) => m.fire && window.PersistentGroundFire?.ignite({ ...m.fire, area: m.area, killCreditAttacker: actorOf(author, m.by) }),
    'c:douse': (author, m) => isPoint(m.p) && window.PersistentGroundFire?.extinguishTile({ area: m.area, ...xyz(m.p) }),
    'c:flask': (author, m) => flaskOf(m) && typeof m.id === 'string' && isPoint(m.o) && isPoint(m.to) && all(m.s, m.wait, m.r) && (!m.v || isPoint(m.v))
      && window.AlchemyFlasks?.showFlight({ id: m.id, recipeId: m.recipe, tier: m.tier, area: m.area, sourceEntity: actorOf(author, m.by), origin: xyz(m.o), target: xyz(m.to), velocity: m.v ? xyz(m.v) : null, durationS: m.s, waitS: m.wait, radius: m.r, playerOwned: !m.foe }),
    'c:burst': (author, m) => flaskOf(m) && isPoint(m.p) && all(m.r, m.f) && m.r <= MAX_BLAST_TILES
      && window.AlchemyFlasks?.showBurst({ id: m.id, recipeId: m.recipe, tier: m.tier, area: m.area, target: xyz(m.p), radiusTiles: m.r, factor: Math.min(50, m.f), sourceEntity: actorOf(author, m.by) }),
    'c:shatter': (author, m) => flaskOf(m) && isPoint(m.p) && finite(m.r) && window.AlchemyFlasks?.shatterBurst(m.recipe, { area: m.area, ...xyz(m.p), radiusTiles: Math.min(MAX_BLAST_TILES, m.r) }),
    'c:blast': (author, m) => m.o && all(m.x, m.z) && !(m.o.radius > MAX_BLAST_TILES) && window.Shattercasks?.blastOwnPlayer(m.area, m.x, m.z, { ...m.o, responsibleActor: actorOf(author, m.by) }, m.fruit === true),
    'c:grab': (author, m) => {
      const c = window.CoopCreatures?.ownOf?.(author, m.n);
      if (!c || window.BattleTactics?.holdForOther(c) !== true) link.send({ k: 'c:grab-no', area: m.area, n: m.n }, author);
    },
    'c:grab-no': (author, m) => { const c = window.CoopCreatures?.copyOf?.(author, m.n); if (c) window.BattleTactics?.releaseHook('refused', c); },
    'c:held': (author, m) => {
      const c = window.CoopCreatures?.ownOf?.(author, m.n);
      if (c && isPoint(m.p) && (!m.q || (Array.isArray(m.q) && m.q.length === 4 && m.q.every(finite)))) window.BattleTactics?.placeForOther(c, xyz(m.p), m.q ? new window.THREE.Quaternion(...m.q).normalize() : null, finite(m.fly) ? Math.min(2, m.fly) : 0);
    },
    'c:letgo': (author, m) => {
      const c = window.CoopCreatures?.ownOf?.(author, m.n);
      if (c) window.BattleTactics?.releaseForOther(c, Array.isArray(m.at) && all(m.at[0], m.at[1]) ? { x: m.at[0], y: m.at[1] } : null);
    },
    'c:lift': (author, m) => {
      const bird = window.CoopCreatures?.copyOf?.(author, m.bird), hurt = window.CoopCreatures?.hurtLanded?.();
      const struck = hurt && hurt.by === m.bird && performance.now() - hurt.at < 1500; // A dodged or blocked dive lifts nobody.
      if (bird && struck && window.TzatzulFlightRuntime?.hangOnCopy?.(bird)) link.send({ k: 'c:lifted', area: m.area, bird: m.bird }, author);
    },
    'c:lifted': (author, m) => { const bird = window.CoopCreatures?.ownOf?.(author, m.bird); if (!bird || window.TzatzulFlightRuntime?.liftRemote?.(bird, link.entityOf(author)) !== true) link.send({ k: 'c:drop', area: m.area, why: 'hunting drop', nest: null }, author); },
    'c:drop': (author, m) => window.TzatzulFlightRuntime?.dropFromCopy?.(author, String(m.why || ''), typeof m.nest === 'string' ? m.nest : null),
    'c:slipped': (author, m) => { const bird = window.CoopCreatures?.ownOf?.(author, m.n); if (bird) window.TzatzulFlightRuntime?.remoteSlipped?.(bird); },
    'c:trail': (author, m) => {
      const actor = actorOf(author, m.by);
      if (!actor || !all(m.a, m.up, m.px, m.cone) || m.px > MAX_TRAIL_TILES * tile()) return;
      window.Combat?.spawnMeleeTrail?.({ actor, yaw: m.a, pitch: m.up, rangePx: m.px, halfConeRad: m.cone, color: m.color ?? (m.by === 0 ? 0xffffff : undefined), holdS: m.hold, fadeS: m.fade, halfThickness: m.thick, archUnits: m.arch, debug: false, showOnly: true });
    },
    'c:stamp': (author, m) => isPoint(m.p) && Number.isInteger(m.color) && deps()?.stampLungeTrail?.(m.p[0], m.p[1], m.p[2], m.color),
    'c:magic': seeMagic,
    'c:sound': hearSound,
    'c:voice': (author, m) => { const actor = actorOf(author, m.by); if (actor && Array.isArray(m.args)) window.CombatVocalizations?.hear?.(actor, String(m.kind), m.args); },
    'c:look': (author, m) => {
      if (!isPoint(m.p)) return;
      if (m.kind === 'bomb') window.HronalWitchBombs?.showBlast?.(m.area, m.p[0], m.p[2], m.p[1], m.variant);
      else window.Shattercasks?.showBlast?.(m.kind, m.area, m.p[0], m.p[2], m.p[1]);
    },
  };

  function receive(author, message) {
    const handler = Object.hasOwn(HANDLERS, message.k) ? HANDLERS[message.k] : null;
    if (!link || !handler || !link.entityOf(author) || !onePlace(message)) { stats.refused++; return; }
    stats.taken++;
    quietly(() => handler(author, message));
  }

  // Somebody walked into our area: what stands and burns here.
  function greet(id, area) {
    stats.greeted++;
    const say = (k, body) => link.send({ k, area, ...body }, id);
    for (const trap of window.BattleTactics?.liveTraps?.() || []) if (trap.area === area) { trap.id ||= newId(); say('c:trap', trapBody(trap)); }
    for (const b of window.BattleBarricades?.list?.() || []) if (b.area === area && !b.fixed) say('c:wall', wallBody(b));
    for (const fire of window.PersistentGroundFire?.describe?.(area) || []) say('c:fire', { fire, by: null });
  }

  function frame() {
    if (!link) return;
    window.TzatzulFlightRuntime?.carryOwn?.();
    const area = here();
    for (const id of link.peers()) {
      const theirs = link.areaOf(id);
      if (arrived.get(id) === theirs) continue;
      arrived.set(id, theirs);
      if (theirs && theirs === area) greet(id, area);
    }
  }

  function begin(nextLink) { link = nextLink; arrived.clear(); }
  function end() { link = null; arrived.clear(); }

  window.CoopCombat = Object.freeze({
    begin, end, receive, frame, quietly,
    noteTrap, noteTrapShut, noteTrapGone, noteWall, noteWallHit, noteWallLit, noteWallGone, noteFire, noteDoused,
    noteFlask, noteBurst, noteShatter, noteBlast, noteLook, noteTrail, noteStamp, noteSound, noteVoice,
    noteMagic, noteGrab, noteHeld, noteLetGo, noteTalons, noteTalonsOpen, noteSlipped,
    // Another window runs this player or creature, and burns and splashes it.
    runsElsewhere: actor => !!link && !!actor?.coopOwner,
    debug: () => ({ ...stats }),
  });
})();
