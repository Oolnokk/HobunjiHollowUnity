(() => {
  'use strict';
  // npc-schedule: preserved parser-time script order. Maintain member versions here, not in index.html.
  const scriptUrls = [
    "js/npc-agenda.js?v=20261018a",
    "js/npc-activities.js?v=20261219hc5e507b",
    "js/npc-social-stimuli.js?v=20261219hab24891",
    "js/npc-activity-planner.js?v=20261220h445da19",
    "js/npc-scheduling.js?v=20261230h80eae4c",
    "js/social-groups.js?v=20261231h8f793be",
    "js/den-pack-groups.js?v=1",
    "js/weekend-npc-cliques.js?v=20261226h18abb55",
    "js/npc-farm-plots.js?v=20261231hd1d2f59",
    "config/npcs/social-relations.js?v=20261225h22dd422",
    "js/npc-social-seating-bridge.js?v=20261225h441106d",
    "js/npc-pathfinding.js?v=20261230stage14merged",
    "js/nohuknuk-wilderness.js?v=20261210sw05a1",
    "js/npc-route-graph.js?v=20261009h41465f3"
]; // Independently versioned modules loaded before game.js.
  if (document.readyState !== 'loading') throw new Error('Classic script group must run during parsing');
  // document.write keeps classic scripts ordered and blocking; async injection would change startup semantics.
  document.write(scriptUrls.map(src => '<script src="' + src.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"><\/script>').join('\n'));
})();
