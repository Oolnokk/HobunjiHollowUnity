// Wagon combat rules: boarding eligibility/spots, lunge containment and its two exits, knockback
// boards as collision, prone launch over the side, and seated melee refusal (stand to fight back).
const assert = require('node:assert/strict');
const path = require('node:path');

globalThis.window = globalThis;
require(path.join(__dirname, '../docs/js/vehicles/wagon-deck.js'));
require(path.join(__dirname, '../docs/js/vehicles/wagon-combat.js'));
require(path.join(__dirname, '../docs/js/wall-tumble.js'));
require(path.join(__dirname, '../docs/js/combat/knockback-collision-impact.js'));
const C = window.WagonCombat, BED = window.WagonDeck.BED;

// ── Who may board ──────────────────────────────────────────────────
const bandit = { health: 10, isBandit: true, def: { chaseSpeed: 220 } };
const hound = { health: 10, def: { hostile: true, attackRangePx: 50, attacks: ['pounce'], modelWidth: 0.9 } };
assert.equal(C.eligible(bandit), true, 'bandits jump in and melee');
assert.equal(C.eligible(hound), true, 'pouncing wildlife boards');
assert.equal(C.eligible({ ...bandit, rampartPost: true }), false, 'rampart sentries hold their post');
assert.equal(C.eligible({ ...hound, def: { ...hound.def, isFlyingSpecies: true } }), false, 'flyers engage from the air');
assert.equal(C.eligible({ ...hound, def: { ...hound.def, canSwim: true } }), false, 'swimmers stay out');
assert.equal(C.eligible({ ...hound, def: { ...hound.def, modelWidth: 3.1 } }), false, 'too wide for the bed');
assert.equal(C.eligible({ ...hound, prone: true }), false, 'prone enemies do not board');
assert.equal(C.eligible({ ...bandit, tzatzulCapturedBy: 'bird' }), false, 'captured enemies do not board');
assert.equal(C.eligible({ ...hound, isCompanion: true }), false, 'companions never board as enemies');
assert.equal(C.eligible({ health: 10, def: { hostile: false, attackRangePx: 50 } }), false, 'passive wildlife stays out');

// ── Landing spots: cargo, seats and bodies block; a full bed refuses ──
const open = C.freeSpot(BED, [], 1);
assert.ok(open && Math.abs(open.w) <= BED.halfW, 'open bed has a spot');
const cargo = [-0.66, -0.22].flatMap(u => [-0.33, 0.33].map(w => ({ u, w, r: 0.2, cargo: true })));
const withCargo = C.freeSpot(BED, cargo, 1);
assert.ok(withCargo, 'cargo leaves a gap');
for (const load of cargo) assert.ok(Math.hypot(withCargo.u - load.u, withCargo.w - load.w) >= 0.44, 'spot clears cargo');
const packed = [];
for (let u = BED.minU; u <= BED.maxU; u += 0.2) for (const w of [-0.36, 0, 0.36]) packed.push({ u, w, r: 0.3 });
assert.equal(C.freeSpot(BED, packed, 0), null, 'a packed bed refuses boarders');

// ── Attempt gate: cap, range, catchable wagon ──────────────────────
assert.equal(C.canAttempt({ boarders: 0, spot: open, dist: 1.5, wagonSpeed: 0, chaseTiles: 4 }), true);
assert.equal(C.canAttempt({ boarders: C.MAX_BOARDERS, spot: open, dist: 1.5, wagonSpeed: 0, chaseTiles: 4 }), false, 'boarder cap');
assert.equal(C.canAttempt({ boarders: 0, spot: open, dist: 3, wagonSpeed: 0, chaseTiles: 4 }), false, 'too far to jump');
assert.equal(C.canAttempt({ boarders: 0, spot: open, dist: 1.5, wagonSpeed: 6, chaseTiles: 4 }), false, 'a faster cart cannot be boarded');
assert.equal(C.canAttempt({ boarders: 0, spot: open, dist: 1.5, wagonSpeed: 3.4, chaseTiles: 4 }), true, 'a rolling cart can be caught');
assert.equal(C.canAttempt({ boarders: 0, spot: null, dist: 1, wagonSpeed: 0, chaseTiles: 4 }), false, 'no spot, no jump');

// Boarding arc clears the boards and lands on the spot.
const arc = C.arcPoint({ x: 0, y: 0, z: 2 }, { x: 0, y: 0.62, z: 0 }, 0.5, 1.1, {});
assert.ok(arc.y >= 1.1 && arc.z === 1, 'arc peaks above the board top');
assert.deepEqual(C.arcPoint({ x: 0, y: 0, z: 2 }, { x: 0, y: 0.62, z: 0 }, 1, 1.1, {}), { x: 0, y: 0.62, z: 0 });

// ── Lunge: grounded containment and the two exits ──────────────────
const mid = { u: 0, w: 0 };
const base = { bed: BED, pos: mid, dirU: 0, dirW: 1, distance: 1.2, boardRise: 0.35 };
assert.equal(C.lungeExit(base).exit, false, 'grounded lunge does not eject');
assert.equal(C.lungeExit({ ...base, pos: { u: 0, w: 0.4 }, share: 1 }).reason, 'peek', 'max-height peek lunges off');
assert.equal(C.lungeExit({ ...base, pos: { u: 0, w: 0.4 }, share: 0.6 }).exit, false, 'partial peek stays contained');
assert.equal(C.lungeExit({ ...base, pos: { u: 0, w: -0.4 }, share: 1 }).exit, false, 'peeking the far side does not exit this side');
assert.equal(C.lungeExit({ ...base, pitch: 0.9, verticalTravel: 0.9, hop: 0.2 }).reason, 'clears-board', 'steep vertical lunge clears the board');
assert.equal(C.lungeExit({ ...base, pitch: 0.3, verticalTravel: 0.2, hop: 0.05 }).exit, false, 'shallow lunge hits the board');
assert.equal(C.lungeExit({ ...base, dirU: 1, dirW: 0, pitch: 0.9, verticalTravel: 0.9 }).exit, false, 'lunging along the bed never exits a side');
assert.equal(C.lungeExit({ ...base, distance: 0.2, pitch: 0.9, verticalTravel: 0.9 }).exit, false, 'short lunge never reaches the board');

// ── Knockback: boards are collision, direction matters ─────────────
const intoSide = C.slide(BED, mid, 0, 1);
assert.equal(intoSide.hit, 'side');
assert.equal(intoSide.w, BED.halfW, 'body stops at the side board');
assert.ok(Math.abs(intoSide.deficit - (1 - BED.halfW)) < 1e-9, 'deficit is the lost travel');
const along = C.slide(BED, mid, 0.3, 0.1);
assert.equal(along.hit, null, 'a push that reaches no board is just a slide');
assert.equal(along.deficit, 0);
const intoEnd = C.slide(BED, mid, -2, 0);
assert.equal(intoEnd.hit, 'end', 'the tailgate stops a backward shove');
assert.equal(intoEnd.u, BED.minU);
const diagonal = C.slide(BED, { u: 0.4, w: 0.3 }, 0.5, 0.5);
assert.ok(diagonal.hit && diagonal.u <= BED.maxU && diagonal.w <= BED.halfW, 'diagonal shove stays in the bed');

// The wood collision profile prices a wagon-side impact (existing system, real module).
const victim = { x: 0, y: 0, health: 100, footing: 100, maxFooting: 100 };
let footingSpent = 0;
window.ResourceSystem = { spendFooting: (e, amount) => (footingSpent += amount, amount), addAffliction: () => 0, enforceCaps: () => {} };
const impact = window.KnockbackCollisionImpact.resolveStrength(
  victim, { kind: 'wood', label: 'Wagon side' }, intoSide.deficit, 55,
  { dealHealthDamage: () => null, afterFootingDamage: () => {} }, { mode: 'wagon-side' });
assert.ok(impact && footingSpent > 0, 'side impact spends Footing through the wood profile');

// ── Prone: always over a side, push direction first ────────────────
assert.equal(C.proneSide(BED, mid, 1), 1);
assert.equal(C.proneSide(BED, mid, -1), -1);
assert.equal(C.proneSide(BED, { u: 0, w: -0.3 }, 0), -1, 'no push: nearest board');
assert.equal(C.proneSide(BED, { u: 0, w: 0.3 }, 0.1), 1, 'weak push: nearest board');

// Prone launch flight carries added vertical movement and the prone-fall mark (real WallTumble).
const TILE = 55, flights = [];
const player = { x: 5 * TILE, y: 5 * TILE, health: 10, physicalFeetY: 0.62, prone: true };
window.PlayerJump = { config: { gravity: 11.8 }, beginFlight: flight => (flights.push(flight), flight) };
window.WallTumble.init({ player, TILE, getCurrentArea: () => 'farm' });
const wall = { dirX: 0, dirZ: 1, topY: 0.97, landY: 0, across: 1.1, clear: 1.1 };
assert.equal(window.WallTumble.launch(wall, 'prone', 2, 0, { hop: 4.4, prone: true }), true);
assert.ok(flights[0].vy > 2.6, 'prone launch adds vertical movement over the ordinary tumble hop');
assert.equal(flights[0].proneFall, true, 'flight is marked a prone fall');
assert.equal(flights[0].noGrab, true);
assert.ok(flights[0].vx >= 2, 'wagon carry momentum is kept');
assert.ok(flights[0].y > wall.topY, 'starts above the board top so it clears');

// ── Seated melee is refused; standing melee works (real combat-input) ──
let swings = 0, seatedPrompts = 0;
window.document = { readyState: 'complete', addEventListener: () => {}, getElementById: () => null, querySelector: () => null };
window.addEventListener = () => {};
window.dispatchEvent = () => true;
window.Combat = {
  loadout: { getSlot: () => 'swing', isMounted: () => false },
  abilities: new Map([['swing', { onTap: () => { swings++; } }]]),
  deps: { player: { prone: false } },
  isStaggered: () => false,
  update: () => {},
};
window.WagonPrototype = { seated: true, noteSeatedMelee: () => { seatedPrompts++; } };
delete require.cache[path.join(__dirname, '../docs/js/combat/combat-input.js')];
require(path.join(__dirname, '../docs/js/combat/combat-input.js'));
window.Combat.input.pressStart(1);
window.Combat.input.pressEnd(1);
assert.equal(swings, 0, 'seated on the wagon, melee does not fire');
assert.ok(seatedPrompts > 0, 'seated melee prompts to stand instead of auto-standing');
window.WagonPrototype.seated = false; // Stood up in the bed.
window.Combat.input.pressStart(1);
window.Combat.input.pressEnd(1);
assert.equal(swings, 1, 'standing in the bed, melee fires');

console.log('wagon combat: ok');
