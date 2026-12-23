// Authored picking patterns: notes are stored as roles against the current melody and chord, never as pitches.
// Shared by the Kurraya engine (playback) and the Music Lab's Picking Pattern Workshop (authoring).
(() => {
  'use strict';
  if (window.PickingPatterns) return;
  const VOICES = Object.freeze([ // [id, label], highest musical role first as drawn in the composer grid.
    ['melody8','Melody +8va'],['melody','Melody'],
    ['up3','Rise 3'],['up2','Rise 2'],['up1','Rise 1'],
    ['alt3','Alternating 3'],['alt2','Alternating 2'],['alt1','Alternating 1'],
    ['high','Chord high'],['inner','Chord inner'],['low','Chord low'],['lowDeep','Chord low −8va'],
    ['down1','Fall 1'],['down2','Fall 2'],['down3','Fall 3']
  ]);
  const STRUMS = Object.freeze(['','down','up','boom']);
  const ACCENTS = Object.freeze(['auto','strong','soft']);
  const MAX_STEPS = 48; // Longest lab bar (12/8 at sixteenths is 24); leaves room for two-bar gameplay-style cycles.

  // Rebuilds a safe definition from saved or imported JSON; returns null when nothing usable is there.
  function normalize(source) {
    if (!source || typeof source.id !== 'string' || !/^custom:[a-z0-9-]{1,64}$/i.test(source.id) || !Array.isArray(source.steps) || !source.steps.length) return null;
    const cycle = ['pattern','beat'].includes(source.cycle) ? source.cycle : 'bar';
    let division = [1,2,3,4].includes(source.division) ? source.division : 2;
    if (cycle !== 'pattern' && division % 2) division = 2; // Odd subdivisions do not divide 7/8 or 9/8 bars, so a meter-following figure would drift.
    return {
      id:source.id,name:String(source.name || 'Untitled').slice(0,48),division,cycle,
      steps:source.steps.slice(0,MAX_STEPS).map(cell => ({
        voices:VOICES.map(voice => voice[0]).filter(id => cell?.voices?.includes(id)),
        strum:STRUMS.includes(cell?.strum) ? cell.strum : '',
        accent:ACCENTS.includes(cell?.accent) ? cell.accent : 'auto'
      }))
    };
  }

  // Same bar-shaped accents the lab figures use: downbeat, beat groups, quarters, then offbeats.
  function meterVelocity(slot,meter,division) {
    const barSlots = Math.max(1,Math.round(meter.measureQuarterBeats * division));
    const position = slot % barSlots;
    if (position === 0) return 1;
    if (meter.groupStarts.some(beat => Math.round(beat * meter.quarterUnitsPerBeat * division) === position)) return .98;
    return position % division === 0 ? .82 : .7;
  }

  // Turns a definition into engine steps. Bar cycles repeat or truncate to the sounding meter, like the lab's figures.
  function compile(pattern,table,meter) {
    const length = pattern.cycle === 'pattern' ? pattern.steps.length : Math.max(1,Math.round(meter.measureQuarterBeats * pattern.division));
    // Beats a "beat" cycle restarts on: the meter's 3s and 2s in eighth-note meters, otherwise each quarter.
    const beatStarts = meter.denominator === 8 ? meter.groupStarts.map(beat => Math.round(beat * meter.quarterUnitsPerBeat * pattern.division)) : null;
    return Array.from({length},(_,slot) => {
      const position = pattern.cycle !== 'beat' ? slot : beatStarts ? slot - Math.max(...beatStarts.filter(start => start <= slot)) : slot % pattern.division;
      const cell = pattern.steps[position % pattern.steps.length];
      const velocity = cell.accent === 'strong' ? 1 : cell.accent === 'soft' ? .5 : meterVelocity(slot,meter,pattern.division);
      const midis = cell.voices.map(id => table[id]).filter(Number.isFinite);
      if (!midis.length && !cell.strum) return {type:'rest'};
      return {type:'chord',midis,strum:cell.strum,velocity};
    });
  }

  // Reverse of compile, used to copy any existing figure into the composer.
  function describe(steps,table,preferred = []) {
    const order = [...new Set([...preferred,'melody','up1','up2','up3','down1','down2','down3','low','inner','high','melody8','lowDeep'])];
    return steps.map(step => {
      const cell = {voices:[],strum:'',accent:'auto'};
      if (step.type === 'note') {
        const id = order.find(voice => table[voice] === step.midi);
        if (id) cell.voices.push(id);
      } else if (step.type === 'strum' || step.type === 'boom') cell.strum = step.type === 'boom' ? 'boom' : step.direction === 'up' ? 'up' : 'down';
      else if (step.type === 'chord') return {voices:VOICES.map(voice => voice[0]).filter(id => step.midis.includes(table[id])),strum:step.strum,accent:'auto'};
      return cell;
    });
  }

  // Shipped trial figures, listed in the workshop for comparison with the originals.
  const PRESETS = Object.freeze([
    normalize({id:'custom:weave-bass-on-one',name:'Weave · bass on 1',division:2,cycle:'bar', // Low note only on the downbeat, in every meter.
      steps:Array.from({length:MAX_STEPS / 2},(_,slot) => ({voices:[slot === 0 ? 'low' : slot % 2 ? 'high' : 'inner']}))}),
    normalize({id:'custom:strokes-melody-first',name:'Chord Strokes · melody first',division:2,cycle:'beat', // An up-stroke sounds the melody string first.
      steps:[{strum:'up'},{},{}]})
  ]);

  window.PickingPatterns = Object.freeze({PRESETS,VOICES,STRUMS,ACCENTS,MAX_STEPS,normalize,compile,describe,meterVelocity});
})();
