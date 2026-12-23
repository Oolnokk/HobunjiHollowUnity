// Picking Pattern Workshop: audition, classify and author figures on a piano roll. All sound comes from the hosted engine.
(() => {
  'use strict';
  const model = window.PickingPatterns;
  const STORAGE_KEY = model?.STORAGE_KEY;
  const playerMode = new URLSearchParams(location.search).has('player'); // Opened from the game's Loadout → Instrument.
  // In player mode only the figures the game offers are shown beside the player's own.
  const PLAYER_LAB = ['arp-forward-8','arp-forward-reverse-16','arp-alternating-8','tremolo-8'];
  const PLAYER_CLASSIC = ['arp-forward-8','arp-reverse-8','arp-alternating-8','tremolo-8','tremolo-16','tremolo-triplet','tremolo-burst-16','strum-1','strum-rasgueado-16','strum-waltz'];
  const root = document.getElementById('pickingWorkshop');
  const engine = document.getElementById('engine');
  if (!root || !model || !engine) return;
  const el = id => document.getElementById(id);
  const MARKS = [['','Undecided'],['keep','Keep'],['reject','Reject']];
  let bridge = null;
  let store = {patterns:[],marks:{}};
  let draft = null;
  let playingKey = '';

  function newId() { return 'custom:' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36); }
  function blankCells(count) { return Array.from({length:count},() => ({voices:[],accent:'auto'})); }
  const divisionOf = pattern => pattern?.division || model.DIVISION;
  function barSlots(division = divisionOf(draft)) { return bridge?.workshopBarSlots(division) || 3 * division; }
  function blank() { return {id:newId(),name:'New pattern',division:model.DIVISION,cycle:'bar',steps:blankCells(barSlots(model.DIVISION))}; }
  // The engine hears every saved pattern, with the one on screen (saved or not) replacing its saved copy.
  function register() { bridge.setCustomFigures([...store.patterns.filter(entry => entry.id !== draft.id),draft]); }

  function clean(data) {
    return {
      patterns:(Array.isArray(data?.patterns) ? data.patterns : []).map(model.normalize).filter(Boolean),
      marks:Object.fromEntries(Object.entries(data?.marks || {}).filter(([,mark]) => mark === 'keep' || mark === 'reject'))
    };
  }
  function status(message,tone = '') { const node = el('workshopStatus'); node.textContent = message; node.className = `status ${tone}`.trim(); }
  // The pattern on screen is kept too, so closing the page before pressing Save loses nothing.
  function keepDraft() {
    try { localStorage.setItem(STORAGE_KEY,JSON.stringify({...store,draft})); }
    catch (error) { status(`Could not save in this browser: ${error.message}. Export JSON to keep your work.`,'warn'); }
  }
  function save() {
    if (bridge) register();
    keepDraft();
  }

  function entries() {
    const all = [
      ...bridge.autoPickAuditionState().patterns.map(entry => ({id:entry.id,variant:'lab',label:entry.label,group:'Music Lab (meter-adaptive)'})),
      ...bridge.classicFigureList().filter(entry => entry.id !== 'direct').map(entry => ({id:entry.id,variant:'classic',label:entry.label,group:'Classic (old gameplay version)'})),
      ...store.patterns.map(pattern => ({id:pattern.id,variant:'custom',label:pattern.name,group:'Your patterns'}))
    ];
    if (!playerMode) return all;
    return all.filter(entry => entry.variant === 'custom' || (entry.variant === 'lab' ? PLAYER_LAB : PLAYER_CLASSIC).includes(entry.id))
      .map(entry => ({...entry,group:entry.variant === 'custom' ? entry.group : 'Built-in (Copy to start from one)'}));
  }

  function renderLibrary() {
    const filter = el('workshopFilter').value;
    const list = el('workshopLibrary');
    list.replaceChildren();
    let group = '';
    for (const entry of entries()) {
      const key = `${entry.variant}|${entry.id}`;
      const mark = store.marks[key] || '';
      if (filter !== 'all' && (filter === 'undecided' ? mark : mark !== filter)) continue;
      if (entry.group !== group) {
        group = entry.group;
        const heading = document.createElement('h4');
        heading.textContent = group;
        list.appendChild(heading);
      }
      const row = document.createElement('div');
      row.className = 'workshop-row';
      row.dataset.key = key;
      const play = document.createElement('button');
      play.type = 'button';
      play.className = 'workshop-play' + (key === playingKey ? ' active' : '');
      play.textContent = entry.label;
      play.onclick = () => void audition(entry.variant,entry.id,entry.label);
      const select = document.createElement('select');
      select.setAttribute('aria-label',`Classification for ${entry.label}`);
      for (const [value,label] of MARKS) select.add(new Option(label,value));
      select.value = mark;
      select.onchange = () => {
        if (select.value) store.marks[key] = select.value; else delete store.marks[key];
        save(); renderLibrary();
      };
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.textContent = entry.variant === 'custom' ? 'Edit' : 'Copy';
      copy.onclick = () => edit(entry);
      select.hidden = playerMode;
      row.append(play,select,copy);
      list.appendChild(row);
    }
  }

  async function audition(variant,id,label) {
    try {
      bridge.auditionFigure(id,variant);
      playingKey = `${variant}|${id}`;
      const live = bridge.getState().gameDemoActive;
      if (!live) el('playBtn').click(); // The lab's own Play path loads footsteps and draws the song.
      status(live ? `Switched to ${label} without restarting the song.` : `Playing ${label}.`,'good');
      renderLibrary();
    } catch (error) { status(`Could not audition: ${error.message}`,'warn'); }
  }

  function edit(entry) {
    const described = bridge.describeFigure(entry.id,entry.variant);
    if (!described) return;
    draft = entry.variant === 'custom' ? described : model.normalize({...described,id:newId(),name:`${entry.label} copy`});
    register(); keepDraft(); renderComposer();
    const missed = described.missed ? ` ${described.missed} note(s) fell outside the grid and were left out.` : '';
    status(entry.variant === 'custom' ? `Editing ${entry.label}.` : `${entry.label} is on the grid, shown on the current chord.${missed}`,'good');
    el('workshopGrid').scrollIntoView({block:'nearest'});
  }

  // Edits are heard straight away when this pattern is the one playing.
  function changed() {
    register(); keepDraft();
    if (playingKey === `custom|${draft.id}`) bridge.auditionFigure(draft.id,'custom');
  }

  function renderComposer() {
    el('workshopName').value = draft.name;
    const division = divisionOf(draft);
    el('workshopStep').value = String(division);
    const perMark = division / 4; // Grid steps per sixteenth.
    const bars = Math.round(draft.steps.length / barSlots());
    el('workshopBars').value = [1,2,4].includes(bars) && bars * barSlots() === draft.steps.length ? String(bars) : '';
    const table = el('workshopGrid');
    table.replaceChildren();
    const beatClass = slot => slot % barSlots() === 0 ? 'bar' : slot % division === 0 ? 'beat' : '';
    const header = table.insertRow();
    header.insertCell().textContent = 'Beat';
    draft.steps.forEach((_,slot) => {
      const cell = header.insertCell();
      cell.className = beatClass(slot);
      cell.dataset.slot = slot;
      cell.textContent = slot % division === 0 ? String((slot % barSlots()) / division + 1) : slot % perMark ? '·' : ['','e','&','a'][(slot % division) / perMark];
    });
    const addRow = (label,rowClass,render) => {
      const row = table.insertRow();
      row.className = rowClass;
      row.insertCell().textContent = label;
      draft.steps.forEach((step,slot) => {
        const cell = row.insertCell();
        cell.className = beatClass(slot);
        cell.dataset.slot = slot;
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('aria-label',`${label}, step ${slot + 1}`);
        render(button,step);
        cell.appendChild(button);
      });
    };
    const tonicOctave = Math.floor(Number(el('tonicSelect').value) / 12) - 1;
    for (const [voice,label,octave] of model.VOICES) {
      const name = voice.startsWith('mel') ? label : `${label} · ${tonicOctave + octave}`;
      addRow(name,voice.startsWith('r') || voice === 'mel-1' ? 'octave-end' : '',(button,step) => {
        const on = () => step.voices.includes(voice);
        const paint = () => { button.className = on() ? 'on' : ''; button.setAttribute('aria-pressed',String(on())); };
        button.onclick = () => {
          step.voices = on() ? step.voices.filter(id => id !== voice) : [...step.voices,voice];
          paint(); changed();
          if (on() && !bridge.getState().gameDemoActive) void bridge.previewRole(voice);
        };
        paint();
      });
    }
    addRow('Accent','',(button,step) => {
      const paint = () => { button.textContent = {auto:'',strong:'>',soft:'·'}[step.accent]; button.className = step.accent === 'auto' ? '' : 'on'; };
      button.onclick = () => { step.accent = model.ACCENTS[(model.ACCENTS.indexOf(step.accent) + 1) % model.ACCENTS.length]; paint(); changed(); };
      paint();
    });
    lastColumn = -1;
  }

  function setBars(bars) {
    if (!bars) return;
    const count = Math.min(model.maxSteps(divisionOf(draft)),bars * barSlots());
    draft.steps = [...draft.steps,...blankCells(Math.max(0,count - draft.steps.length))].slice(0,count);
    draft.cycle = count === barSlots() ? 'bar' : 'pattern';
    changed(); renderComposer();
  }

  function setStep(division) {
    const merged = division < divisionOf(draft) && draft.steps.some((cell,slot) => slot % 2 && cell.voices.length);
    draft = model.regrid(draft,division);
    changed(); renderComposer();
    if (merged) status('In-between notes moved onto the sixteenth before them.','warn');
  }

  let lastColumn = -1;
  // Lights the column now sounding whenever the pattern on screen is the one playing.
  function followPlayhead() {
    requestAnimationFrame(followPlayhead);
    const position = playingKey === `custom|${draft.id}` ? bridge.workshopPlayhead(divisionOf(draft)) : null;
    const column = position === null ? -1 : Math.floor(position) % draft.steps.length;
    if (column === lastColumn) return;
    lastColumn = column;
    for (const cell of el('workshopGrid').querySelectorAll('[data-slot]')) cell.classList.toggle('now',Number(cell.dataset.slot) === column);
  }

  function saveDraft() {
    const pattern = model.normalize({...draft,name:el('workshopName').value.trim() || 'Untitled'});
    const index = store.patterns.findIndex(entry => entry.id === pattern.id);
    const saved = structuredClone(pattern);
    if (index < 0) store.patterns.push(saved); else store.patterns[index] = saved;
    draft = pattern;
    status(`Saved ${pattern.name}.`,'good');
    save(); renderLibrary();
    return pattern;
  }

  function exportData() {
    const approved = Object.keys(store.marks).filter(key => store.marks[key] === 'keep');
    return JSON.stringify({version:1,patterns:store.patterns,marks:store.marks,approved},null,2);
  }

  function importData(text) {
    try {
      const incoming = clean(JSON.parse(text));
      if (!incoming.patterns.length && !Object.keys(incoming.marks).length) throw new Error('no patterns or classifications found');
      const byId = new Map(store.patterns.map(pattern => [pattern.id,pattern]));
      incoming.patterns.forEach(pattern => byId.set(pattern.id,pattern));
      store = {patterns:[...byId.values()],marks:{...store.marks,...incoming.marks}};
      status(`Imported ${incoming.patterns.length} pattern(s).`,'good');
      save(); renderLibrary();
    } catch (error) { status(`Import failed: ${error.message}`,'warn'); }
  }

  function start() {
    bridge = engine.contentWindow?.HobunjiMusicControlBridge;
    if (!bridge?.auditionFigure || el('playBtn').disabled) { setTimeout(start,250); return; }
    let savedDraft = null;
    try { const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); savedDraft = saved.draft; store = clean(saved); }
    catch (error) { status(`Saved workshop data was unreadable: ${error.message}`,'warn'); }
    draft = model.normalize(savedDraft) || blank(); register();
    el('workshopFilter').onchange = renderLibrary;
    el('workshopStep').onchange = () => setStep(Number(el('workshopStep').value));
    // `?hidden=<song id>` adds a button for an unlisted song; nothing shows without it.
    const hiddenId = new URLSearchParams(location.search).get('hidden');
    const hiddenSong = engine.contentWindow.HobunjiHiddenSongs?.[hiddenId];
    if (hiddenSong) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'primary';
      button.id = 'workshopHiddenSong';
      button.textContent = `▶ ${hiddenSong.title}`;
      button.onclick = () => { playingKey = ''; void bridge.playHiddenSong(hiddenId).then(() => status(`Playing ${hiddenSong.title} with ${hiddenSong.pattern.name}.`,'good')); };
      el('workshopStatus').after(button);
    }
    el('workshopName').oninput = () => { draft.name = el('workshopName').value; keepDraft(); };
    el('workshopStop').onclick = () => el('stopBtn').click();
    el('workshopImportFile').onclick = () => el('workshopFile').click();
    el('workshopFile').onchange = async () => {
      const file = el('workshopFile').files?.[0];
      if (file) importData(await file.text());
      el('workshopFile').value = '';
    };
    // Play with the real pluck the game uses (not the engine's synthetic stand-in) unless a custom sound was imported.
    addEventListener('pointerdown',() => {
      if (!localStorage.getItem('hobunji.kurrayaCustomSample.v1') && !bridge.mixState().kurrayaSampleImported) el('bundledKurrayaBtn').click();
    },{capture:true,once:true});
    el('workshopBars').onchange = () => setBars(Number(el('workshopBars').value));
    el('auditionMeterSelect').addEventListener('change',() => setTimeout(renderComposer));
    el('tonicSelect').addEventListener('change',() => setTimeout(renderComposer));
    followPlayhead();
    el('workshopNew').onclick = () => { draft = blank(); register(); renderComposer(); status('New empty pattern.'); };
    el('workshopSave').onclick = saveDraft;
    el('workshopHear').onclick = () => { register(); void audition('custom',draft.id,el('workshopName').value || 'your pattern'); };
    el('workshopDelete').onclick = () => {
      if (!store.patterns.some(entry => entry.id === draft.id)) return status('This pattern has not been saved.','warn');
      if (!confirm(`Delete ${draft.name}?`)) return;
      if (playingKey === `custom|${draft.id}`) { el('stopBtn').click(); bridge.auditionFigure('direct','lab'); playingKey = ''; }
      store.patterns = store.patterns.filter(entry => entry.id !== draft.id);
      delete store.marks[`custom|${draft.id}`];
      draft = blank();
      register(); save(); renderLibrary(); renderComposer(); status('Deleted.');
    };
    el('workshopExport').onclick = () => {
      el('workshopJson').value = exportData();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([el('workshopJson').value],{type:'application/json'}));
      link.download = 'hobunji-picking-patterns.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href),1000);
    };
    el('workshopImport').onclick = () => importData(el('workshopJson').value);
    el('auditionPatternSelect').addEventListener('change',() => { playingKey = `lab|${el('auditionPatternSelect').value}`; renderLibrary(); });
    renderLibrary(); renderComposer();
    status('Ready. Tap a figure to hear it; tap another to compare while the song keeps going.');
  }
  if (playerMode) document.body.classList.add('player-mode');
  start();
})();
