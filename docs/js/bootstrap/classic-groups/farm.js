(() => {
  'use strict';
  // Farm scripts must execute in their original parser-blocking order before game.js.
  // FarmEditor registers first; the shared family plot loader and farmwork UI follow.
  const scriptUrls = [
    "js/farm-expansion.js?v=20261129farmExpansion",
    "js/farm-editor.js?v=20261209wallSnapshot1",
    "js/farm-plot-editor.js?v=20261130h7be6ec5",
    "js/farmwork-ui.js?v=20261205h178211d"
  ]; // Feature-owned script versions; bump these here instead of touching index.html.
  if (document.readyState !== 'loading') throw new Error('Classic script group must run during parsing');
  document.write(scriptUrls.map(src => '<script src="' + src.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"><\/script>').join('\n'));
})();
