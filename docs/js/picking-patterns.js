// Authored picking patterns on a sixteenth-note grid. Rows are chord tones by octave (plus the melody), never fixed pitches.
// Shared by the Kurraya engine (playback) and the Music Lab's Picking Pattern Workshop (piano-roll editor).
(() => {
  'use strict';
  if (window.PickingPatterns) return;
  const OCTAVES = Object.freeze([2,1,0,-1,-2]); // Relative to the tonic's register, highest first as drawn.
  const TONES = Object.freeze([['f','5th'],['t','3rd'],['r','Root']]);
  const VOICES = Object.freeze([ // [id, label, octave offset]
    ['mel+1','Melody +8va',1],['mel','Melody',0],['mel-1','Melody −8va',-1],
    ...OCTAVES.flatMap(octave => TONES.map(([tone,label]) => [`${tone}${octave}`,label,octave]))
  ]);
  const ACCENTS = Object.freeze(['auto','strong','soft']);
  const DIVISION = 4; // Steps per quarter note.
  const MAX_STEPS = 48; // Four 3/4 bars, or two 12/8 bars.

  // Rebuilds a safe definition from saved or imported JSON; returns null when nothing usable is there.
  function normalize(source) {
    if (!source || typeof source.id !== 'string' || !/^custom:[a-z0-9-]{1,64}$/i.test(source.id) || !Array.isArray(source.steps) || !source.steps.length) return null;
    return {
      id:source.id,name:String(source.name || 'Untitled').slice(0,48),division:DIVISION,
      cycle:source.cycle === 'pattern' ? 'pattern' : 'bar',
      steps:source.steps.slice(0,MAX_STEPS).map(cell => ({
        voices:VOICES.map(voice => voice[0]).filter(id => cell?.voices?.includes(id)),
        accent:ACCENTS.includes(cell?.accent) ? cell.accent : 'auto'
      }))
    };
  }

  // Same bar-shaped accents the lab figures use: downbeat, beat groups, quarters, then offbeats.
  function meterVelocity(slot,meter) {
    const position = slot % Math.max(1,Math.round(meter.measureQuarterBeats * DIVISION));
    if (position === 0) return 1;
    if (meter.groupStarts.some(beat => Math.round(beat * meter.quarterUnitsPerBeat * DIVISION) === position)) return .98;
    return position % DIVISION === 0 ? .82 : .7;
  }

  // Turns a definition into engine steps. A one-bar pattern repeats or truncates to the sounding meter.
  function compile(pattern,table,meter) {
    const length = pattern.cycle === 'pattern' ? pattern.steps.length : Math.max(1,Math.round(meter.measureQuarterBeats * DIVISION));
    return Array.from({length},(_,slot) => {
      const cell = pattern.steps[slot % pattern.steps.length];
      const midis = cell.voices.map(id => table[id]).filter(Number.isFinite);
      if (!midis.length) return {type:'rest'};
      return {type:'chord',midis,velocity:cell.accent === 'strong' ? 1 : cell.accent === 'soft' ? .5 : meterVelocity(slot,meter)};
    });
  }

  // Draws an existing figure on the grid. `steps` are lists of pitches, `division` their notes per quarter.
  // With barSlots, a loop that does not fit the bar is unrolled so its drift against the beat is visible.
  function describe(steps,division,table,barSlots = 0) {
    const period = Math.max(1,Math.round(steps.length * DIVISION / division));
    let length = period;
    while (barSlots && length % barSlots && length + period <= MAX_STEPS) length += period;
    const cells = Array.from({length:Math.min(length,MAX_STEPS)},() => ({voices:[],accent:'auto'}));
    let missed = 0;
    const order = ['mel',...VOICES.map(voice => voice[0]).filter(id => !id.startsWith('mel')),'mel+1','mel-1'];
    for (let start = 0; start < cells.length; start += period) steps.forEach((midis,index) => {
      const cell = cells[start + Math.round(index * DIVISION / division)];
      if (!cell) return;
      for (const midi of midis) {
        const id = order.find(voice => table[voice] === midi);
        if (!id) missed++;
        else if (!cell.voices.includes(id)) cell.voices.push(id);
      }
    });
    return {steps:cells,missed};
  }

  window.PickingPatterns = Object.freeze({VOICES,ACCENTS,DIVISION,MAX_STEPS,normalize,compile,describe,meterVelocity});
})();
