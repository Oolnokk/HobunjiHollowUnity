(() => {
  'use strict';

  // Farm construction, troughs and the house bootstrap retain their parser order.
  const scriptUrls = [
    "js/farm-buildings.js?v=20261207barnrot2",
    "js/farm-troughs.js?v=20261210rigidTraderSack1",
    "js/house-pieces.js?v=house-41135419d25c14b0&surfaceUv=uv-d2cc1c0b34eb0aba"
  ]; // Farm building scripts and their independent cache versions.
  if (document.readyState !== 'loading') throw new Error('Classic script group must run during parsing');
  document.write(scriptUrls.map(src => '<script src="' + src.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"><\/script>').join('\n'));
})();
