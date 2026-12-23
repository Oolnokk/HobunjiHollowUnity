// Picking Pattern Workshop: audition, classify and author figures. All sound comes from the hosted engine.
(() => {
  'use strict';
  const STORAGE_KEY = 'hobunji.pickingWorkshop.v1';
  const model = window.PickingPatterns;
  const root = document.getElementById('pickingWorkshop');
  const engine = document.getElementById('engine');
  if (!root || !model || !engine) return;
  const el = id => document.getElementById(id);
  const MARKS = [['','Undecided'],['keep','Keep'],['reject','Reject']];
  let bridge = null;
  let store = {patterns:[],marks:{}};
  let draft = blank();
  let playingKey = '';

  function newId() { return 'custom:' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36); }
  function blankCells(count) { return Array.from({length:count},() => ({voices:[],strum:'',accent:'auto'})); }
  function blank() { return {id:newId(),name:'New pattern',division:2,cycle:'bar',steps:blankCells(6)}; }

  function clean(data) {
    return {
      patterns:(Array.isArray(data?.patterns) ? data.patterns : []).map(model.normalize).filter(Boolean),
      marks:Object.fromEntries(Object.entries(data?.marks || {}).filter(([,mark]) => mark === 'keep' || mark === 'reject'))
    };
  }
  function status(message,tone = '') { const node = el('workshopStatus'); node.textContent = message; node.className = `status ${tone}`.trim(); }
  function save() {
    bridge?.setCustomFigures([...model.PRESETS,...store.patterns]);
    try { localStorage.setItem(STORAGE_KEY,JSON.stringify(store)); }
    catch (error) { status(`Could not save in this browser: ${error.message}. Export JSON to keep your work.`,'warn'); }
  }

  function entries() {
    return [
      ...bridge.autoPickAuditionState().patterns.map(entry => ({id:entry.id,variant:'lab',label:entry.label,group:'Music Lab (meter-adaptive)'})),
      ...bridge.classicFigureList().filter(entry => entry.id !== 'direct').map(entry => ({id:entry.id,variant:'classic',label:entry.label,group:'Classic (old gameplay version)'})),
      ...model.PRESETS.map(pattern => ({id:pattern.id,variant:'custom',preset:true,label:pattern.name,group:'Trial fixes'})),
      ...store.patterns.map(pattern => ({id:pattern.id,variant:'custom',label:pattern.name,group:'Your patterns'}))
    ];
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
      copy.textContent = entry.variant === 'custom' && !entry.preset ? 'Edit' : 'Copy';
      copy.onclick = () => edit(entry);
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
    if (entry.variant === 'custom' && !entry.preset) draft = described;
    else draft = model.normalize({...described,id:newId(),name:`${entry.label} copy`});
    renderComposer();
    status(entry.variant === 'custom' && !entry.preset ? `Editing ${entry.label}.` : `Copied ${entry.label} into the composer at the selected time signature.`,'good');
  }

  function renderComposer() {
    el('workshopName').value = draft.name;
    el('workshopCycle').value = draft.cycle;
    el('workshopDivision').value = String(draft.division);
    [...el('workshopDivision').options].forEach(option => { option.disabled = draft.cycle !== 'pattern' && Number(option.value) % 2 === 1; });
    el('workshopLength').value = String(draft.steps.length);
    const table = el('workshopGrid');
    table.replaceChildren();
    const header = table.insertRow();
    header.insertCell().textContent = 'Step';
    draft.steps.forEach((_,slot) => { const cell = header.insertCell(); cell.textContent = String(slot + 1); if (slot % draft.division === 0) cell.className = 'beat'; });
    const addRow = (label,render) => {
      const row = table.insertRow();
      row.insertCell().textContent = label;
      draft.steps.forEach((step,slot) => {
        const cell = row.insertCell();
        if (slot % draft.division === 0) cell.className = 'beat';
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('aria-label',`${label}, step ${slot + 1}`);
        render(button,step);
        cell.appendChild(button);
      });
    };
    for (const [voice,label] of model.VOICES) addRow(label,(button,step) => {
      const on = () => step.voices.includes(voice);
      const paint = () => { button.className = on() ? 'on' : ''; button.textContent = on() ? '●' : ''; button.setAttribute('aria-pressed',String(on())); };
      button.onclick = () => { step.voices = on() ? step.voices.filter(id => id !== voice) : [...step.voices,voice]; paint(); };
      paint();
    });
    const cycler = (field,values,symbols) => (button,step) => {
      const paint = () => { button.textContent = symbols[step[field]]; button.className = step[field] === values[0] ? '' : 'on'; };
      button.onclick = () => { step[field] = values[(values.indexOf(step[field]) + 1) % values.length]; paint(); };
      paint();
    };
    addRow('Strum (↓ ↑ boom)',cycler('strum',model.STRUMS,{'':'',down:'↓',up:'↑',boom:'B'}));
    addRow('Accent',cycler('accent',model.ACCENTS,{auto:'',strong:'>',soft:'·'}));
  }

  function resize(length) {
    const count = Math.max(1,Math.min(model.MAX_STEPS,Math.round(Number(length) || draft.steps.length)));
    draft.steps = [...draft.steps,...blankCells(Math.max(0,count - draft.steps.length))].slice(0,count);
    renderComposer();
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
    try { store = clean(JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}')); }
    catch (error) { status(`Saved workshop data was unreadable: ${error.message}`,'warn'); }
    bridge.setCustomFigures([...model.PRESETS,...store.patterns]);
    el('workshopFilter').onchange = renderLibrary;
    el('workshopName').oninput = () => { draft.name = el('workshopName').value; };
    el('workshopDivision').onchange = () => { draft.division = Number(el('workshopDivision').value); renderComposer(); };
    el('workshopCycle').onchange = () => {
      draft.cycle = el('workshopCycle').value;
      if (draft.cycle !== 'pattern' && draft.division % 2) draft.division = 2;
      renderComposer();
    };
    el('workshopLength').onchange = () => resize(el('workshopLength').value);
    el('workshopNew').onclick = () => { draft = blank(); renderComposer(); status('New empty pattern.'); };
    el('workshopSave').onclick = saveDraft;
    el('workshopHear').onclick = () => { const pattern = saveDraft(); void audition('custom',pattern.id,pattern.name); };
    el('workshopDelete').onclick = () => {
      if (!store.patterns.some(entry => entry.id === draft.id)) return status('This pattern has not been saved.','warn');
      if (!confirm(`Delete ${draft.name}?`)) return;
      if (playingKey === `custom|${draft.id}`) { el('stopBtn').click(); bridge.auditionFigure('direct','lab'); playingKey = ''; }
      store.patterns = store.patterns.filter(entry => entry.id !== draft.id);
      delete store.marks[`custom|${draft.id}`];
      draft = blank();
      save(); renderLibrary(); renderComposer(); status('Deleted.');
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
  start();
})();
