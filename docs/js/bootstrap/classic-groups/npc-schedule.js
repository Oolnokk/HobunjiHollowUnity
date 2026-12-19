(() => {
  'use strict';
  // npc-schedule: preserved parser-time script order. Maintain member versions here, not in index.html.
  const scriptUrls = [
    "js/npc-agenda.js?v=20261018a",
    "js/npc-activities.js?v=20261219h7a735b4",
    "js/npc-social-stimuli.js?v=20261219hab24891",
    "js/npc-activity-planner.js?v=20261219h8bfc151",
    "js/npc-scheduling.js?v=20261219h028b216",
    "js/weekend-npc-cliques.js?v=20261130weekend3",
    "js/npc-farm-plots.js?v=20261218hca3ed78",
    "config/npcs/social-relations.js?v=20261210ananPew4",
    "js/npc-social-seating-bridge.js?v=20261219h3edde65",
    "js/npc-pathfinding.js?v=20261208rosterNotify1",
    "js/nohuknuk-wilderness.js?v=20261210sw05a1",
    "js/npc-route-graph.js?v=20261009h41465f3"
]; // Independently versioned modules loaded before game.js.
  if (document.readyState !== 'loading') throw new Error('Classic script group must run during parsing');
  // document.write keeps classic scripts ordered and blocking; async injection would change startup semantics.
  document.write(scriptUrls.map(src => '<script src="' + src.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"><\/script>').join('\n'));
})();
