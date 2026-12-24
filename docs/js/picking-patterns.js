// Authored picking patterns on a sixteenth-note (or, per pattern, thirty-second-note) grid. Rows are chord tones by octave (plus the melody), never fixed pitches.
// Shared by the Kurraya engine (playback) and the Music Lab's Picking Pattern Workshop (piano-roll editor).
(() => {
  'use strict';
  if (window.PickingPatterns) return;
  const OCTAVES = Object.freeze([2,1,0,-1,-2]); // Relative to the tonic's register, highest first as drawn.
  // Numbered by position, not by interval: chords are stacked from whatever scale is playing, so the upper notes are not
  // always a 3rd and a 5th. The ids keep their original letters so saved patterns still load.
  const TONES = Object.freeze([['f','Tone 3'],['t','Tone 2'],['r','Tone 1']]);
  const VOICES = Object.freeze([ // [id, label, octave offset]
    ['mel+1','Melody +8va',1],['mel','Melody',0],['mel-1','Melody −8va',-1],
    ...OCTAVES.flatMap(octave => TONES.map(([tone,label]) => [`${tone}${octave}`,label,octave]))
  ]);
  const ACCENTS = Object.freeze(['auto','strong','soft']);
  const DIVISION = 4; // Default steps per quarter note (sixteenths).
  const DIVISIONS = Object.freeze([4,8]); // Sixteenths or thirty-seconds.
  const MAX_STEPS = 48; // At sixteenths: four 3/4 bars, or two 12/8 bars.
  const divisionOf = source => DIVISIONS.includes(source?.division) ? source.division : DIVISION;
  const maxSteps = division => MAX_STEPS * division / DIVISION;

  // Rebuilds a safe definition from saved or imported JSON; returns null when nothing usable is there.
  function normalize(source) {
    if (!source || typeof source.id !== 'string' || !/^custom:[a-z0-9-]{1,64}$/i.test(source.id) || !Array.isArray(source.steps) || !source.steps.length) return null;
    return {
      id:source.id,name:String(source.name || 'Untitled').slice(0,48),division:divisionOf(source),
      cycle:source.cycle === 'pattern' ? 'pattern' : 'bar',
      steps:source.steps.slice(0,maxSteps(divisionOf(source))).map(cell => ({
        voices:VOICES.map(voice => voice[0]).filter(id => cell?.voices?.includes(id)),
        accent:ACCENTS.includes(cell?.accent) ? cell.accent : 'auto'
      }))
    };
  }

  // Same bar-shaped accents the lab figures use: downbeat, beat groups, quarters, then offbeats.
  function meterVelocity(slot,meter,division = DIVISION) {
    const position = slot % Math.max(1,Math.round(meter.measureQuarterBeats * division));
    if (position === 0) return 1;
    if (meter.groupStarts.some(beat => Math.round(beat * meter.quarterUnitsPerBeat * division) === position)) return .98;
    return position % division === 0 ? .82 : .7;
  }

  // Turns a definition into engine steps. A one-bar pattern repeats or truncates to the sounding meter.
  function compile(pattern,table,meter) {
    const length = pattern.cycle === 'pattern' ? pattern.steps.length : Math.max(1,Math.round(meter.measureQuarterBeats * divisionOf(pattern)));
    return Array.from({length},(_,slot) => {
      const cell = pattern.steps[slot % pattern.steps.length];
      const midis = cell.voices.map(id => table[id]).filter(Number.isFinite);
      if (!midis.length) return {type:'rest'};
      return {type:'chord',midis,velocity:cell.accent === 'strong' ? 1 : cell.accent === 'soft' ? .5 : meterVelocity(slot,meter,divisionOf(pattern))};
    });
  }

  // Re-grids a pattern keeping its rhythm. Going coarser moves an in-between note onto the step before it.
  function regrid(pattern,division) {
    const from = divisionOf(pattern), to = divisionOf({division});
    if (from === to) return {...pattern,division:to};
    const steps = to > from
      ? pattern.steps.flatMap(cell => [cell,{voices:[],accent:'auto'}])
      : Array.from({length:Math.ceil(pattern.steps.length / 2)},(_,slot) => {
        const pair = pattern.steps.slice(slot * 2,slot * 2 + 2);
        return {voices:[...new Set(pair.flatMap(cell => cell.voices))],accent:pair.find(cell => cell.accent !== 'auto')?.accent || 'auto'};
      });
    return {...pattern,division:to,steps};
  }

  // Draws an existing figure on the grid. `steps` are lists of pitches, `division` their notes per quarter.
  // With barSlots, a loop that does not fit the bar is unrolled so its drift against the beat is visible.
  function describe(steps,division,table,barSlots = 0,grid = DIVISION) {
    const period = Math.max(1,Math.round(steps.length * grid / division));
    let length = period;
    while (barSlots && length % barSlots && length + period <= maxSteps(grid)) length += period;
    const cells = Array.from({length:Math.min(length,maxSteps(grid))},() => ({voices:[],accent:'auto'}));
    let missed = 0;
    const order = ['mel',...VOICES.map(voice => voice[0]).filter(id => !id.startsWith('mel')),'mel+1','mel-1'];
    for (let start = 0; start < cells.length; start += period) steps.forEach((midis,index) => {
      const cell = cells[start + Math.round(index * grid / division)];
      if (!cell) return;
      for (const midi of midis) {
        const id = order.find(voice => table[voice] === midi);
        if (!id) missed++;
        else if (!cell.voices.includes(id)) cell.voices.push(id);
      }
    });
    return {steps:cells,missed};
  }

  // Figures shipped with the game that were written in the editor.
  const BEAT_GALLOP = [0,2,3]; // Sixteenths struck in every beat; the second one rests.
  const BUILTINS = Object.freeze([Object.freeze({id:'strum-1',name:'Gallop',division:DIVISION,cycle:'bar',
    steps:Array.from({length:12},(_,slot) => ({voices:BEAT_GALLOP.includes(slot % DIVISION) ? ['f0','f-1','r-1'] : [],accent:'auto'}))})]);

  // Authored figures that are not in anyone's library until learned in the world (js/howl-stone.js). The instrument can
  // always play them; MusicMinigame.patternOptions() lists one only for a character who has learned it.
  // Each entry below is one thirty-second-note step: its voices, space separated.
  const HOWL_STEPS = [
    'mel r-1','mel','mel','mel','mel r0','mel','mel t0','mel',
    'mel mel-1 f-2','mel mel-1','mel mel-1','mel mel-1','mel mel-1 r0','mel mel-1','mel mel-1 t0','mel mel-1',
    'mel r-1','mel','mel','mel','mel r0','mel','mel t0','mel',
    'r0','','t0','','f0','','r1','','f0','','t0','','r0','','f-1','',
    't1 r1','r1 f0','f0 t0','t0 r0','r0 f-1','f-1 t-1','r0 f-1','t0 r0'
  ];
  const LEARNABLE = Object.freeze([Object.freeze({id:'custom:howl',name:'Howl',division:8,cycle:'pattern',
    steps:HOWL_STEPS.map(step => ({voices:step ? step.split(' ') : [],accent:'auto'}))})]);

  // The player's library, shared by the editor, the game's loadout and the instrument (same browser and origin).
  const STORAGE_KEY = 'hobunji.pickingWorkshop.v1';
  function readStore() {
    try { return JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) || '{}') || {}; }
    catch (_) { return {}; }
  }
  function storedPatterns() {
    const list = readStore().patterns;
    return (Array.isArray(list) ? list : []).map(normalize).filter(Boolean);
  }
  // Merges an exported file into the library by pattern id; returns how many patterns it held.
  function importText(text) {
    const incoming = (JSON.parse(text)?.patterns || []).map(normalize).filter(Boolean);
    if (!incoming.length) throw new Error('no patterns found in that file');
    const store = readStore();
    const byId = new Map([...storedPatterns(),...incoming].map(pattern => [pattern.id,pattern]));
    globalThis.localStorage.setItem(STORAGE_KEY,JSON.stringify({...store,patterns:[...byId.values()]}));
    return incoming.length;
  }

  window.PickingPatterns = Object.freeze({BUILTINS,LEARNABLE,STORAGE_KEY,storedPatterns,importText,VOICES,ACCENTS,DIVISION,DIVISIONS,MAX_STEPS,maxSteps,regrid,normalize,compile,describe,meterVelocity});
})();
