(() => {
  'use strict';

  // Farm construction, troughs and the house bootstrap retain their parser order.
  const scriptUrls = [
    "js/farm-buildings.js?v=20261207barnrot2",
    "js/farm-troughs.js?v=20261209nestEvent1",
    "js/house-pieces.js?v=house-db5f3b542ee4a385&surfaceUv=uv-142e09ead3b33284"
  ]; // Farm building scripts and their independent cache versions.
  if (document.readyState !== 'loading') throw new Error('Classic script group must run during parsing');
  document.write(scriptUrls.map(src => '<script src="' + src.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"><\/script>').join('\n'));
})();
