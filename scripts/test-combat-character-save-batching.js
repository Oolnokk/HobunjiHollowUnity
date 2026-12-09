'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

let saved = JSON.stringify({ characters: [{ id: 'a' }, { id: 'b' }], worlds: [{ id: 'farm' }] }); // Shared metadata updated by the real writer.
let writes = 0; // Counts successful synchronous storage writes.
let attempts = 0; // Counts all writes, including storage failures.
let failWrite = false; // Simulates a transient localStorage failure before the next flush.
const __timers = new Map(); let __tid = 0; // Quiet-period timers (js/character-meta-save.js) advanced explicitly before the idle write.
const runTimers = () => { for (const [id, fn] of [...__timers]) { __timers.delete(id); fn(); } };
const idle = []; // Queued callbacks are advanced explicitly.
const listeners = new Map(); // Allows a pagehide flush without a real browser.
const document = { hidden: false, addEventListener: (name, fn) => listeners.set(name, fn) };
const window = {
  document, __hobunjiPlayerProfile: { characterId: 'a' },
  requestIdleCallback: fn => idle.push(fn),
  setTimeout: (fn, ms) => { __timers.set(++__tid, fn); window.lastQuietMs = ms; return __tid; },
  clearTimeout: id => __timers.delete(id),
  addEventListener: (name, fn) => listeners.set(name, fn),
};
const localStorage = {
  getItem() { return saved; },
  setItem(key, value) {
    assert.equal(key, 'hobunjiSaveMeta');
    attempts++;
    if (failWrite) throw new Error('temporarily unavailable');
    saved = value;
    writes++;
  },
};
vm.runInNewContext(fs.readFileSync('docs/js/character-meta-save.js', 'utf8'), { window, localStorage });
const saves = window.CharacterMetaSave;
const gear = { motesOfProwess: 1 }; // The same live gear object is used by Motes, mastery and armor.
saves.schedule({ gearInventory: gear });
gear.motesOfProwess++;
saves.schedule({ gearInventory: gear });
saves.schedule({ skillLevels: { combat: 2 }, skillExperience: { combat: 40 } });
assert.equal(writes, 0, 'combat rewards are live before storage work runs');
assert.equal(__timers.size, 1, 'gear and skill changes schedule one flush');
assert.equal(window.lastQuietMs, 8000, 'the write waits for a quiet spell after the last change');
runTimers();
assert.equal(idle.length, 1);
idle.shift()();
assert.equal(writes, 1, 'coalesced progression writes once');
assert.deepEqual(JSON.parse(saved).characters[0], {
  id: 'a', gearInventory: { motesOfProwess: 2 }, skillLevels: { combat: 2 }, skillExperience: { combat: 40 },
});

saves.schedule({ skillExperience: { combat: 50 } });
assert(saves.update(character => { character.skillExperience = { combat: 60 }; }));
runTimers(); idle.shift()();
assert.equal(writes, 2, 'an explicit save absorbs the pending write');
assert.equal(JSON.parse(saved).characters[0].skillExperience.combat, 60, 'the newer explicit update wins');

saves.schedule({ skillExperience: { combat: 70 } });
window.__hobunjiPlayerProfile = { characterId: 'b' };
saves.schedule({ skillExperience: { combat: 10 } });
failWrite = true;
const beforeFailure = attempts;
runTimers(); idle.shift()();
assert.equal(writes, 2);
assert.equal(attempts, beforeFailure + 1, 'storage failure must not multiply full writes by queued characters');
failWrite = false;
listeners.get('pagehide')();
assert.equal(writes, 3, 'pagehide retries both characters in one atomic write after failed idle flush');
const meta = JSON.parse(saved);
assert.equal(meta.characters[0].skillExperience.combat, 70);
assert.equal(meta.characters[1].skillExperience.combat, 10, 'deferred writes stay with the character who earned them');
assert.deepEqual(meta.worlds, [{ id: 'farm' }], 'character saves preserve world data');

saves.schedule({ skillExperience: { combat: 20 } });
saved = JSON.stringify({ characters: [{ id: 'b', skillExperience: { combat: 3 } }] }); // A recovery import replaced this tab's browser data.
window.HobunjiSessionPersistenceStartupGuard = { exitFlushSuppressed: () => 'recovery-restore' };
runTimers(); idle.shift()();
document.hidden = true;
listeners.get('visibilitychange')();
listeners.get('pagehide')();
assert.equal(writes, 3, 'the old tab cannot write queued rewards over the restored save');
assert.equal(JSON.parse(saved).characters[0].skillExperience.combat, 3);

// A broken character mutation must not starve another character's valid rewards.
delete window.HobunjiSessionPersistenceStartupGuard;
saved = JSON.stringify({characters:[{id:'a'},{id:'b'}],worlds:[{id:'farm'}]});
window.__hobunjiPlayerProfile={characterId:'a'};
saves.stageMutation('bad',()=>{throw Error('malformed mutation');});
window.__hobunjiPlayerProfile={characterId:'b'};
saves.schedule({skillExperience:{combat:99}});
const beforeExceptional=writes;
saves.flush();
assert.equal(writes,beforeExceptional+1,'exceptional fallback persists the healthy character');
assert.equal(JSON.parse(saved).characters[1].skillExperience.combat,99);
window.__hobunjiPlayerProfile={characterId:'a'};
saves.stageMutation('bad',c=>{c.repaired=true;});
saves.flush();
assert.equal(JSON.parse(saved).characters[0].repaired,true,'failed mutation was retained for retry');

// A broken mutation can partially edit both character and world before throwing.
window.__hobunjiPlayerProfile={characterId:'a'};
saves.stageMutation('bad',(c,m)=>{c.partial=true;m.worlds[0].partial=true;throw Error('broken');});
window.__hobunjiPlayerProfile={characterId:'b'};
saves.schedule({skillExperience:{combat:101}});
const raw = saved;
const beforeCanonical = writes;
let captures = 0;
saves.commitWithPending(JSON.parse(raw), value=>{captures++;value.worlds[0].inventory=['reward'];return value;}, {baselineRaw:raw});
assert.equal(captures,1,'canonical serializer runs only once');
assert.equal(writes,beforeCanonical+1,'canonical save writes once even with a malformed queued mutation');
assert.equal(JSON.parse(saved).characters[0].partial,undefined,'partial character mutation rolled back');
assert.equal(JSON.parse(saved).worlds[0].partial,undefined,'partial world mutation rolled back');
assert.equal(JSON.parse(saved).characters[1].skillExperience.combat,101);
assert.deepEqual(JSON.parse(saved).worlds[0].inventory,['reward']);
assert.equal(saves.hasPending(),true,'rejected mutation remains pending');
const onlyBroken=attempts;
saves.flush();
assert.equal(attempts,onlyBroken,'idle flush with only a broken mutation does not write unchanged data');
assert.equal(saves.diagnostics().failedFlushes,1);
window.__hobunjiPlayerProfile={characterId:'a'};
saves.stageMutation('bad',c=>{c.repairedAgain=true;});
saves.flush();
assert.equal(JSON.parse(saved).characters[0].repairedAgain,true);
assert.equal(saves.hasPending(),false);
