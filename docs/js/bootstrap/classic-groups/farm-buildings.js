(() => {
  'use strict';

  // Farm construction, troughs and the house bootstrap retain their parser order.
  const scriptUrls = [
    "js/farm-buildings.js?v=20261224h084ae07",
    "js/farm-troughs.js?v=20261231h9f115a6",
    "js/house-pieces.js?v=20261231h90bdd13&surfaceUv=uv-22aa9f255685858e"
  ]; // Farm building scripts and their independent cache versions.
  if (document.readyState !== 'loading') throw new Error('Classic script group must run during parsing');
  document.write(scriptUrls.map(src => '<script src="' + src.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"><\/script>').join('\n'));
})();
