// Scale Workshop: build a note set from the twelve semitones, hear it, and find out what real scale it is.
// All sound comes from the hosted engine; saved scales join the lab's scale list.
(() => {
  'use strict';
  if (window.ScaleWorkshop) return;
  const STORAGE_KEY = 'hobunji.kurrayaScales.v1';
  const DRAFT = '✎ Workshop scale'; // Engine name for the unsaved note set being tried.
  const DEGREES = ['1','♭2','2','♭3','3','4','♭5','5','♭6','6','♭7','7'];
  const NOTES = ['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'];
  // [family, name (other names), semitones above the root]
  const CATALOGUE = [
    ['Church modes','Major (Ionian)','0 2 4 5 7 9 11'],
    ['Church modes','Dorian','0 2 3 5 7 9 10'],
    ['Church modes','Phrygian','0 1 3 5 7 8 10'],
    ['Church modes','Lydian','0 2 4 6 7 9 11'],
    ['Church modes','Mixolydian','0 2 4 5 7 9 10'],
    ['Church modes','Natural Minor (Aeolian)','0 2 3 5 7 8 10'],
    ['Church modes','Locrian','0 1 3 5 6 8 10'],
    ['Minor & major variants','Harmonic Minor','0 2 3 5 7 8 11'],
    ['Minor & major variants','Melodic Minor (Jazz Minor)','0 2 3 5 7 9 11'],
    ['Minor & major variants','Harmonic Major','0 2 4 5 7 8 11'],
    ['Minor & major variants','Neapolitan Minor','0 1 3 5 7 8 11'],
    ['Minor & major variants','Neapolitan Major','0 1 3 5 7 9 11'],
    ['Melodic minor modes','Dorian ♭2 (Phrygian ♮6)','0 1 3 5 7 9 10'],
    ['Melodic minor modes','Lydian Augmented','0 2 4 6 8 9 11'],
    ['Melodic minor modes','Lydian Dominant (Acoustic)','0 2 4 6 7 9 10'],
    ['Melodic minor modes','Mixolydian ♭6 (Hindu)','0 2 4 5 7 8 10'],
    ['Melodic minor modes','Half-Diminished (Locrian ♮2)','0 2 3 5 6 8 10'],
    ['Melodic minor modes','Altered (Super Locrian)','0 1 3 4 6 8 10'],
    ['Harmonic minor modes','Locrian ♮6','0 1 3 5 6 9 10'],
    ['Harmonic minor modes','Augmented Major (Ionian ♯5)','0 2 4 5 8 9 11'],
    ['Harmonic minor modes','Ukrainian Dorian (Romanian Minor)','0 2 3 6 7 9 10'],
    ['Harmonic minor modes','Phrygian Dominant (Freygish, Hijaz)','0 1 4 5 7 8 10'],
    ['Harmonic minor modes','Lydian ♯2','0 3 4 6 7 9 11'],
    ['Harmonic minor modes','Ultralocrian','0 1 3 4 6 8 9'],
    ['Around the world','Double Harmonic (Byzantine, Hijaz Kar)','0 1 4 5 7 8 11'],
    ['Around the world','Hungarian Minor','0 2 3 6 7 8 11'],
    ['Around the world','Hungarian Major','0 3 4 6 7 9 10'],
    ['Around the world','Persian','0 1 4 5 6 8 11'],
    ['Around the world','Todi (Hindustani)','0 1 3 6 7 8 11'],
    ['Around the world','Purvi (Hindustani)','0 1 4 6 7 8 11'],
    ['Around the world','Marwa (Hindustani)','0 1 4 6 7 9 11'],
    ['Around the world','Enigmatic','0 1 4 6 8 10 11'],
    ['Five notes','Major Pentatonic','0 2 4 7 9'],
    ['Five notes','Minor Pentatonic','0 3 5 7 10'],
    ['Five notes','Egyptian (Suspended Pentatonic)','0 2 5 7 10'],
    ['Five notes','Yo (Ritsu)','0 2 5 7 9'],
    ['Five notes','Man Gong (Blues Minor Pentatonic)','0 3 5 8 10'],
    ['Five notes','Hirajoshi','0 2 3 7 8'],
    ['Five notes','Hirajoshi, Sachs form','0 1 5 6 10'],
    ['Five notes','In (Sakura, Miyako-bushi)','0 1 5 7 8'],
    ['Five notes','Insen','0 1 5 7 10'],
    ['Five notes','Kumoi','0 2 3 7 9'],
    ['Five notes','Ryukyu (Okinawan)','0 4 5 7 11'],
    ['Five notes','Pelog, rough 12-tone version','0 1 3 7 8'],
    ['Five notes','Chinese','0 4 6 7 11'],
    ['Six notes','Blues','0 3 5 6 7 10'],
    ['Six notes','Major Blues','0 2 3 4 7 9'],
    ['Six notes','Whole Tone','0 2 4 6 8 10'],
    ['Six notes','Augmented','0 3 4 7 8 11'],
    ['Six notes','Prometheus','0 2 4 6 9 10'],
    ['Six notes','Tritone','0 1 4 6 7 10'],
    ['Eight notes and more','Diminished (whole–half)','0 2 3 5 6 8 9 11'],
    ['Eight notes and more','Dominant Diminished (half–whole)','0 1 3 4 6 7 9 10'],
    ['Eight notes and more','Bebop Dominant','0 2 4 5 7 9 10 11'],
    ['Eight notes and more','Bebop Major','0 2 4 5 7 8 9 11'],
    ['Eight notes and more','Chromatic','0 1 2 3 4 5 6 7 8 9 10 11']
  ].map(([family,name,steps]) => Object.freeze({family,name,steps:Object.freeze(steps.split(' ').map(Number))}));

  // A note set always holds the root, in ascending order, without repeats.
  function normalizeSteps(steps) {
    return [...new Set([0,...(Array.isArray(steps) ? steps : [])].filter(step => Number.isInteger(step) && step >= 0 && step < 12))].sort((a,b) => a - b);
  }
  const keyOf = steps => normalizeSteps(steps).join(' ');
  const byKey = new Map(CATALOGUE.map(entry => [entry.steps.join(' '),entry]));

  function identify(steps) {
    const set = normalizeSteps(steps);
    const exact = byKey.get(set.join(' ')) || null;
    // The same pitches counted from another of their notes.
    const rotations = set.slice(1).flatMap(start => {
      const match = byKey.get(keyOf(set.map(step => (step - start + 12) % 12)));
      return match ? [{start,entry:match}] : [];
    });
    // Named scales one note away: moved, added or removed.
    const near = CATALOGUE.flatMap(entry => {
      const added = entry.steps.filter(step => !set.includes(step));
      const removed = set.filter(step => !entry.steps.includes(step));
      return added.length <= 1 && removed.length <= 1 && added.length + removed.length ? [{entry,added,removed}] : [];
    });
    const gaps = set.map((step,index) => (index + 1 < set.length ? set[index + 1] : 12) - step);
    return {steps:set,exact,rotations,near,gaps};
  }

  function normalizeSaved(list) {
    const seen = new Set();
    return (Array.isArray(list) ? list : []).flatMap(item => {
      const name = String(item?.name || '').trim().slice(0,48);
      const steps = normalizeSteps(item?.steps);
      if (!name || name === DRAFT || steps.length < 3 || seen.has(name)) return [];
      seen.add(name);
      return [{name,steps}];
    });
  }

  window.ScaleWorkshop = Object.freeze({CATALOGUE:Object.freeze(CATALOGUE),STORAGE_KEY,identify,normalizeSteps,normalizeSaved});

  const root = globalThis.document?.getElementById('scaleWorkshop');
  const engine = globalThis.document?.getElementById('engine');
  if (!root || !engine) return;
  const el = id => document.getElementById(id);
  let bridge = null;
  let saved = [];
  let steps = [0,2,4,5,7,9,11];

  function status(message,tone = '') { const node = el('scaleStatus'); node.textContent = message; node.className = `status ${tone}`.trim(); }
  const tonic = () => Number(el('tonicSelect').value) || 48;
  const noteAt = step => NOTES[(tonic() + step) % 12];
  const builtinNames = () => bridge.scaleAuditionState().scales.filter(name => name !== DRAFT && !saved.some(item => item.name === name));

  function persist() {
    try { localStorage.setItem(STORAGE_KEY,JSON.stringify(saved)); }
    catch (error) { status(`Could not save in this browser: ${error.message}. Export JSON to keep your scales.`,'warn'); }
  }
  function announce() { window.dispatchEvent(new Event('kurraya-scales-changed')); }
  function useInLab(name) {
    const select = el('scaleSelect');
    select.value = name;
    select.dispatchEvent(new Event('change'));
  }

  function load(next,label) {
    steps = normalizeSteps(next);
    render();
    if (label) status(`Loaded ${label}.`,'good');
  }

  function toggle(step) {
    steps = steps.includes(step) ? steps.filter(value => value !== step) : normalizeSteps([...steps,step]);
    render();
    if (steps.includes(step)) void bridge.previewScaleNotes([step]);
  }

  function chip(text,onClick) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.onclick = onClick;
    return button;
  }

  function render() {
    const keys = el('scaleKeys');
    keys.replaceChildren(...DEGREES.map((degree,step) => {
      const button = chip('',() => toggle(step));
      button.className = steps.includes(step) ? 'on' : '';
      button.disabled = step === 0;
      button.setAttribute('aria-pressed',String(steps.includes(step)));
      button.innerHTML = `<strong>${noteAt(step)}</strong><small>${degree}</small>`;
      return button;
    }));
    const found = identify(steps);
    el('scaleName').textContent = found.exact ? `${noteAt(0)} ${found.exact.name}` : 'No common name for this set';
    el('scaleFacts').textContent = `${steps.length} notes: ${steps.map(noteAt).join(' ')} · steps in semitones: ${found.gaps.join('-')}`;
    el('scaleRotations').textContent = found.rotations.length
      ? `Same notes as ${found.rotations.map(item => `${noteAt(item.start)} ${item.entry.name}`).join(', ')}.` : '';
    el('scaleNear').replaceChildren(...found.near.slice(0,10).map(({entry,added,removed}) => {
      const change = added.length && removed.length ? `${DEGREES[removed[0]]}→${DEGREES[added[0]]}` : added.length ? `add ${DEGREES[added[0]]}` : `drop ${DEGREES[removed[0]]}`;
      return chip(`${entry.name} (${change})`,() => load(entry.steps,entry.name));
    }));
    el('scaleHear').disabled = el('scaleSong').disabled = steps.length < 3;
    el('scaleSave').disabled = steps.length < 3;
  }

  function renderSaved() {
    el('scaleSaved').replaceChildren(...saved.map(item => {
      const row = document.createElement('div');
      row.className = 'workshop-row';
      const known = identify(item.steps).exact;
      const open = chip(known ? `${item.name} · ${known.name}` : item.name,() => { el('scaleSaveName').value = item.name; load(item.steps,item.name); });
      open.className = 'workshop-play';
      const remove = chip('Delete',() => {
        if (!confirm(`Delete ${item.name}?`)) return;
        saved = saved.filter(entry => entry !== item);
        bridge.removeScale(item.name);
        persist(); announce(); renderSaved(); status('Deleted.');
      });
      row.append(open,document.createElement('span'),remove);
      return row;
    }));
  }

  function saveScale() {
    const found = identify(steps);
    const name = el('scaleSaveName').value.trim().slice(0,48) || found.exact?.name || '';
    if (!name) return status('Type a name for this scale first.','warn');
    if (name === DRAFT || builtinNames().includes(name)) return status(`“${name}” is a built-in scale. Pick another name.`,'warn');
    saved = [...saved.filter(item => item.name !== name),{name,steps:steps.slice()}];
    bridge.registerScale(name,steps);
    persist(); announce(); renderSaved(); useInLab(name);
    status(`Saved ${name}. It is now in the scale list above.`,'good');
  }

  function importText(text) {
    try {
      const incoming = normalizeSaved(JSON.parse(text)?.scales).filter(item => !builtinNames().includes(item.name));
      if (!incoming.length) throw new Error('no scales found');
      const byName = new Map([...saved,...incoming].map(item => [item.name,item]));
      saved = [...byName.values()];
      saved.forEach(item => bridge.registerScale(item.name,item.steps));
      persist(); announce(); renderSaved(); status(`Imported ${incoming.length} scale(s).`,'good');
    } catch (error) { status(`Import failed: ${error.message}`,'warn'); }
  }

  function start() {
    bridge = engine.contentWindow?.HobunjiMusicControlBridge;
    if (!bridge?.registerScale || el('playBtn').disabled) { setTimeout(start,250); return; }
    try { saved = normalizeSaved(JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')); }
    catch (error) { status(`Saved scales were unreadable: ${error.message}`,'warn'); }
    saved.forEach(item => bridge.registerScale(item.name,item.steps));
    if (saved.length) announce();
    const catalogue = el('scaleCatalogue');
    for (const family of [...new Set(CATALOGUE.map(entry => entry.family))]) {
      const group = document.createElement('optgroup');
      group.label = family;
      CATALOGUE.forEach((entry,index) => { if (entry.family === family) group.appendChild(new Option(entry.name,String(index))); });
      catalogue.appendChild(group);
    }
    catalogue.onchange = () => {
      const entry = CATALOGUE[Number(catalogue.value)];
      if (catalogue.value !== '' && entry) { load(entry.steps,entry.name); void bridge.previewScaleRun(entry.steps); }
    };
    el('scaleRandom').onclick = () => {
      const entry = CATALOGUE[Math.floor(Math.random() * (CATALOGUE.length - 1))]; // Chromatic is last and tells nothing.
      catalogue.value = String(CATALOGUE.indexOf(entry));
      load(entry.steps,entry.name);
      void bridge.previewScaleRun(entry.steps);
    };
    el('scaleHear').onclick = () => void bridge.previewScaleRun(steps);
    el('scaleSong').onclick = () => {
      bridge.registerScale(DRAFT,steps);
      announce(); useInLab(DRAFT);
      // Selecting a scale stops the song first; start it again once that has happened.
      setTimeout(() => el('playBtn').click(),150);
    };
    el('scaleSave').onclick = saveScale;
    el('scaleExport').onclick = () => {
      el('scaleJson').value = JSON.stringify({version:1,scales:saved},null,2);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([el('scaleJson').value],{type:'application/json'}));
      link.download = 'hobunji-scales.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href),1000);
    };
    el('scaleImport').onclick = () => importText(el('scaleJson').value);
    el('tonicSelect').addEventListener('change',() => setTimeout(render));
    render(); renderSaved();
    status('Ready. Tap notes on or off, or load a known scale and change it.');
  }
  start();
})();
