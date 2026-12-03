'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..'); // Resolves the shipped docs tree.
const GROUP_TAG = /^<script src="js\/bootstrap\/classic-script-group-loader\.js\?v=[A-Za-z0-9_-]+" data-classic-group="([a-z0-9-]+)"><\/script>$/; // The standard group registration in index.html.
const SCRIPT_OR_COMMENT = /<!--[\s\S]*?-->|<script\b([^>]*)>[\s\S]*?<\/script\s*>/gi; // Consume inline bodies and comments without interpreting their content as tags.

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

function scriptUrls(markup) {
  return [...markup.matchAll(SCRIPT_OR_COMMENT)].flatMap(([, attributes]) => {
    const source = attributes?.match(/\ssrc\s*=\s*(["'])(.*?)\1/i); // The actual external URL, if this tag has one.
    return source ? [source[2].replace(/&amp;/g, '&').replace(/&quot;/g, '"')] : [];
  });
}

module.exports = { classicScriptGroupPath, renderClassicScriptGroup, expandClassicScriptGroups, scriptUrls };
