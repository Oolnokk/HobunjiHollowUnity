(() => {
  'use strict';

  // Farm construction, troughs and the house bootstrap retain their parser order.
  const scriptUrls = [
    "js/farm-buildings.js?v=20261224h084ae07",
    "js/farm-troughs.js?v=20261228hdfcbedf",
    "js/house-pieces.js?v=20261230stage14merged&surfaceUv=uv-22aa9f255685858e"
  ]; // Farm building scripts and their independent cache versions.
  if (document.readyState !== 'loading') throw new Error('Classic script group must run during parsing');
  document.write(scriptUrls.map(src => '<script src="' + src.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"><\/script>').join('\n'));
})();
