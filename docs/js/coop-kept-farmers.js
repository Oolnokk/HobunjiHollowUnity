// Farmers played in a friend's world, kept until this player's own saves have them for good.
//
// The join page writes the farmer into this browser's saves. A Primary Save Folder replaces those at the next start, so the
// farmer would go back to how the folder knows them, and one made while visiting would be gone, with the playerId that lets
// them return. js/folder-save-primary.js calls restore() after every folder load, before anything reads the farmers.
//   keep(character, before)   join page: the farmer now, and as this browser had them when the page opened (or nothing)
//   restore()                 puts them back where the folder still has the earlier farmer. true: the saves changed
//   forget(id)                the player deleted this farmer
// A farmer who changed in the folder meanwhile (played on another computer) is left alone.
(() => {
  'use strict';
  const KEY = 'hobunjiOnlineFarmers.v1', META_KEY = 'hobunjiSaveMeta';
  const isMap = value => !!value && typeof value === 'object' && !Array.isArray(value);
  const read = key => { try { const value = JSON.parse(localStorage.getItem(key)); return isMap(value) ? value : null; } catch (_) { return null; } };
  const sorted = value => Array.isArray(value) ? value.map(sorted) : isMap(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;
  function mark(character) { // Short, and the same whatever order the fields are in.
    if (!character) return '';
    const text = JSON.stringify(sorted(character));
    let a = 2166136261, b = 5381;
    for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 16777619); b = Math.imul(b, 33) + c | 0; }
    return text.length + '.' + (a >>> 0).toString(36) + '.' + (b >>> 0).toString(36);
  }
  function write(all) { if (Object.keys(all).length) localStorage.setItem(KEY, JSON.stringify(all)); else localStorage.removeItem(KEY); }

  function keep(character, before = null) {
    const all = read(KEY) || {}, old = all[character.id];
    // Joined again before any folder load: the folder still has the farmer from before the first visit.
    const from = old && mark(old.character) === mark(before) ? old.from : mark(before);
    all[character.id] = { from, character };
    write(all);
  }

  function restore() {
    const all = read(KEY), meta = all && read(META_KEY);
    if (!meta) return false;
    const characters = meta.characters ||= [];
    let changed = false;
    for (const [id, { from, character } = {}] of Object.entries(all)) {
      const index = characters.findIndex(entry => entry?.id === id), now = mark(characters[index]);
      if (!isMap(character) || character.id !== id || (index >= 0 && now !== from)) { delete all[id]; continue; } // Arrived, or moved on.
      if (index < 0) characters.push(character); else characters[index] = character;
      changed = true; // Stays on the list: only the next folder load shows whether the folder got it.
    }
    if (changed) localStorage.setItem(META_KEY, JSON.stringify(meta));
    write(all);
    return changed;
  }

  function forget(id) { const all = read(KEY); if (all && Object.hasOwn(all, id)) { delete all[id]; write(all); } }

  window.CoopKeptFarmers = Object.freeze({ keep, restore, forget });
})();
