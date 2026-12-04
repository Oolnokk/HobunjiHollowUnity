'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..'); // Resolves the shipped docs tree.
const GROUP_TAG = /^<script src="js\/bootstrap\/classic-script-group-loader\.js\?v=[A-Za-z0-9_-]+" data-classic-group="([a-z0-9-]+)"><\/script>$/; // The standard group registration in index.html.
const SCRIPT_OR_COMMENT = /<!--[\s\S]*?-->|<script(?=[\s/>])((?:[^"'<>]|"[^"]*"|'[^']*')*)>[\s\S]*?<\/script\s*>/gi; // Skip comments and inline bodies, and retain quoted attribute values.

function classicScriptGroupPath(group) {
  if (!/^[a-z][a-z0-9-]*$/.test(group)) throw new Error('Invalid classic script group: ' + group);
  return path.join(ROOT, 'docs/js/bootstrap/classic-groups', group + '.js');
}

function renderClassicScriptGroup(group, source) {
  const filename = classicScriptGroupPath(group); // Report the real owner if a manifest fails to execute.
  const writes = []; // Captures the same markup the HTML parser receives.
  vm.runInNewContext(source ?? fs.readFileSync(filename, 'utf8'), {
    document: { readyState: 'loading', write: html => writes.push(html) },
  }, { filename });
  return writes.join('');
}

function expandClassicScriptGroups(page = fs.readFileSync(path.join(ROOT, 'docs/index.html'), 'utf8'), render = renderClassicScriptGroup) {
  return page.replace(SCRIPT_OR_COMMENT, tag => {
    const registration = tag.match(GROUP_TAG); // Only actual group loader tags can expand a manifest.
    return registration ? render(registration[1]) : tag;
  });
}

function externalScripts(markup) {
  return [...markup.matchAll(SCRIPT_OR_COMMENT)].flatMap(([, attributes]) => {
    if (attributes === undefined) return [];
    const attrs = new Map(); // Keep each attribute's first value, as the HTML parser does.
    for (const [, rawName, double, single, bare] of attributes.matchAll(/([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g)) {
      const name = rawName.toLowerCase(); // HTML attribute names are case-insensitive.
      if (!attrs.has(name)) attrs.set(name, double ?? single ?? bare ?? '');
    }
    const src = attrs.get('src'); // An inline script has no external dependency URL.
    if (!src) return [];
    const type = attrs.get('type')?.trim().toLowerCase(); // Module and data scripts cannot anchor synchronous classic execution.
    return [{
      url: src.replace(/&amp;/g, '&').replace(/&quot;/g, '"'),
      parserBlocking: (!type || /^(?:text|application)\/(?:java|ecma)script$/.test(type))
        && !['async', 'defer', 'nomodule'].some(name => attrs.has(name)),
    }];
  });
}

function scriptUrls(markup) {
  return externalScripts(markup).map(({ url }) => url);
}

module.exports = { classicScriptGroupPath, renderClassicScriptGroup, expandClassicScriptGroups, externalScripts, scriptUrls };
