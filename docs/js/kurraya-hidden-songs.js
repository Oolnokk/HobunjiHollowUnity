// Songs that ship with the Kurraya engine but appear in no song list. Play one with
// HobunjiMusicControlBridge.playHiddenSong(id). Each uses the authored 4-bar 6/8 intro + 16-bar 3/4 layout.
(() => {
  'use strict';
  if (window.HobunjiHiddenSongs) return;
  // Sixteenth-note grid, one string of pattern-editor voice ids per step (see js/picking-patterns.js).
  const grid = cells => cells.map(cell => ({voices:cell ? cell.split(' ') : [],accent:'auto'}));
  window.HobunjiHiddenSongs = Object.freeze({
    'injirris-remorse':Object.freeze({
      title:"Injirri's Remorse",defaultBpm:100,scaleName:'Pentatonic Minor',
      arrangement:Object.freeze({introSteps:Object.freeze([0,1,2,3]),bodySteps:Object.freeze([0,1,2,3,0,1,2,3,0,1,2,3,0,1,4,4])}),
      notes:Object.freeze([[7,0.5],[8,0.5],[6,0.5],[5,0.5],[4,1],[3,0.5],[9,1],[8,0.5],[8,1],[8,0.5],[8,0.5],[9,0.5],[9,0.5],[8,1],[5,1],[7,0.5],[9,1.5],[5,0.5],[7,0.5],[5,0.5],[7,0.5],[6,1],[8,0.5],[8,1],[7,0.5],[3,1],[4,0.5],[5,0.5],[8,0.5],[7,0.5],[7,1],[5,1],[4,2],[5,0.5],[6,0.5],[7,0.5],[8,0.5],[7,1],[6,0.5],[8,1],[7,0.5],[6,1],[8,0.5],[9,0.5],[5,0.5],[6,0.5],[5,1],[5,1],[7,0.5],[8,1.5],[7,0.5],[8,0.5],[7,0.5],[6,0.5],[5,1],[3,0.5],[4,1],[5,0.5],[8,1],[8,0.5],[7,0.5],[8,0.5],[9,0.5],[8,1],[5,0.5],[4,0.5],[5,2]]), // [scale degree, quarter beats]
      // The two-bar figure written to play under this song.
      pattern:Object.freeze({id:'custom:injirris-remorse-b',name:"Injirri's Remorse Pattern B",division:4,cycle:'pattern',steps:grid([
      'mel-1 r-2',
      't-2',
      'mel-1 f-1 r-2',
      'mel f0 t0 t-2',
      'mel-1 f-1 t-2',
      'f0 t0 f-2',
      'mel-1 f0 f-1 t-2',
      'mel f1 t1 f0 f-2',
      'mel-1 t1 f0 r-1',
      't0 t-1',
      'mel-1 t0 r0 r-1',
      'mel r0 t-1',
      'mel-1 t-1',
      'r-1',
      'mel-1 f-1 t-1',
      'mel f0 t0 r-1',
      'mel-1 f-1 f-2',
      'f0 t0 t-2',
      'mel-1 f0 f-1 f-2',
      'mel f1 t1 f0 t-2',
      'mel-1 t1 f0 t-2',
      't0 r-2',
      'mel-1 t0 r0 t-2',
      'mel r0 r-2',
      ])})
    })
  });
})();
