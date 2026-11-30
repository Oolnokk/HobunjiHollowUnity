'use strict';
// Builds the passage completion record CalendarSystem emits as the `hobunji-time-passage` event detail (see "Passage
// completion" in docs/js/calendar-system.js) so tests of its consumers share one definition of its shape.
//
//   const { completion, participant, FARMHOUSE_BED } = require('./lib/passage-completion');
//   completion({ actualHours: 0, result: 'cancelled' })                    // a sleep cancelled before its first hour
//   completion({ participants: [participant({ kind: 'wait', bed: null, seat: SEAT })], kind: 'wait' })

let seq = 0;

const FARMHOUSE_BED = Object.freeze({ id: 'decor_bed1', key: 'basicBed', areaId: 'interior', col: 4, row: 3, ownerPieceId: 'room_1' });
const SEAT = Object.freeze({ furnitureKey: 'chair', furnitureId: 'decor_chair1', col: 2, row: 2, seatIndex: 0 });

function participant(overrides = {}) {
  return {
    playerId: 'player:1', characterId: 'char-1', local: true, kind: 'sleep',
    location: { areaId: 'interior', x: 100, y: 100 }, bed: FARMHOUSE_BED, seat: null,
    ...overrides,
  };
}

function completion(overrides = {}) {
  const { participants, ...rest } = overrides;
  return {
    version: 1, id: ++seq, kind: 'sleep', source: 'menu',
    requestedHours: 8, actualHours: 8, result: 'completed',
    from: { day: 1, time01: 0.5 }, to: { day: 2, time01: 0.1 },
    participants: participants ?? [participant()],
    ...rest,
  };
}

module.exports = { completion, participant, FARMHOUSE_BED, SEAT };
