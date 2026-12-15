'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');

// Classic group manifests are loaded by the parser with ?load=Date.now() on
// every navigation. Their own ?v= tokens are intentionally absent; the child
// modules listed inside each manifest still require independent version bumps.
function isNavigationFreshClassicManifest(file) {
  return /^docs\/js\/bootstrap\/classic-groups\/[a-z0-9-]+\.js$/.test(String(file || '').replace(/\\/g, '/'));
}

function freshToken(file) {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, ''); // Retains the date prefix used in existing generated URLs.
  const hash = crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex').slice(0, 7); // Versions the actual script bytes.
  return date + 'h' + hash;
}

const REGISTERED_SCRIPT_PREFIX = 'script-'; // Identifies content versions issued by the classic script registrar.

function contentToken(prefix, content) {
  return prefix + crypto.createHash('sha256').update(content).digest('hex').slice(0, 16);
}

module.exports = { freshToken, contentToken, REGISTERED_SCRIPT_PREFIX, isNavigationFreshClassicManifest };
