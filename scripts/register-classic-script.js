#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const {
  contentToken, REGISTERED_SCRIPT_PREFIX, isNavigationFreshClassicManifest,
} = require('./cache-bust-ownership-policy.js');
const {
  classicScriptGroupPath, expandClassicScriptGroups, renderClassicScriptGroup, externalScripts, scriptUrls,
} = require('./classic-script-group-index.js');

const docs = path.resolve(__dirname, '../docs'); // All authored module URLs are relative to this directory.
const pageUrl = new URL('https://startup.invalid/docs/index.html'); // Resolve relative aliases within the shipped document directory.

function scriptPath(url) {
  if (!URL.canParse(url, pageUrl)) return null;
  const resolved = new URL(url, pageUrl); // Collapse relative path segments and discard cache parameters.
  return resolved.origin === pageUrl.origin && resolved.pathname.startsWith('/docs/')
    ? resolved.pathname.slice('/docs/'.length) : null;
}

function insertUrl(source, anchor, url, append) {
  const lines = source.split(/\r?\n/); // Keep the manifest's comments and all unrelated lines.
  const newline = source.includes('\r\n') ? '\r\n' : '\n'; // Preserve the author's line endings.
  const entries = lines.flatMap((line, index) => {
    const match = line.match(/^(\s*)(['"])([^'"]+)\2(,?)(\s*(?:\/\/.*)?)$/); // One authored literal entry on its own line.
    return match && match[3] === anchor ? [{ index, match }] : [];
  });
  assert.equal(entries.length, 1, 'Expected one authored URL line for ' + anchor);
  const { index, match: [, indent, quote, oldUrl, comma, suffix] } = entries[0]; // Preserve local quoting, indentation and comments.
  const newEntry = indent + quote + url + quote; // The previously unknown script gets a generated cache token.
  if (append) {
    if (!comma) lines[index] = indent + quote + oldUrl + quote + ',' + suffix;
    lines.splice(index + 1, 0, newEntry);
  } else {
    lines.splice(index, 0, newEntry + ',');
  }
  return lines.join(newline);
}

function register(group, child, { after, before }) {
  assert(after || before, 'Supply --after a prerequisite, --before a consumer, or both');
  assert(/^(?:js|config)\/[A-Za-z0-9_.\/-]+\.js$/.test(child) && path.posix.normalize(child) === child,
    'Use a docs-relative script path under js/ or config/');
  assert(child !== 'js/bootstrap/classic-script-group-loader.js' && !isNavigationFreshClassicManifest('docs/' + child),
    'A startup loader or manifest cannot be registered as a group member');
  const filename = path.join(docs, child); // The script must already exist before it can be registered.
  assert(fs.existsSync(filename) && fs.statSync(filename).isFile(), 'Missing script: ' + child);
  const manifest = classicScriptGroupPath(group); // The single file this command edits.
  const source = fs.readFileSync(manifest, 'utf8'); // Keep the real parser manifest as the source of order.
  const members = externalScripts(renderClassicScriptGroup(group, source)); // Emitted URLs and their startup execution semantics.
  assert(members.length, 'The target manifest must already emit at least one script');
  const page = fs.readFileSync(path.join(docs, 'index.html'), 'utf8'); // Record the target group's real position among other startup scripts.
  const marker = '__classic_script_group_registration__.js'; // Represents exactly one position while locating the group's boundaries.
  const index = externalScripts(expandClassicScriptGroups(page, name => name === group
    ? '<script src="' + marker + '"></script>'
    : renderClassicScriptGroup(name)));
  const start = index.findIndex(({ url }) => url === marker); // Insertion point of the existing registered group.
  assert(start >= 0 && start === index.findLastIndex(({ url }) => url === marker), group + ' must occur exactly once in index.html');
  index.splice(start, 1, ...members);
  const paths = index.map(({ url }) => scriptPath(url)); // Effective browser startup order for cross-group constraints.
  assert(!paths.includes(child), child + ' is already registered in game startup');

  const locate = (script, label) => {
    const position = paths.indexOf(script); // Anchors must identify exactly one existing script.
    assert(position >= 0 && position === paths.lastIndexOf(script), label + ' must identify one loaded script: ' + script);
    assert(index[position].parserBlocking, label + ' must identify a parser-blocking classic script: ' + script);
    return position;
  };
  const end = start + members.length; // Inclusive upper bound for adding the final entry.
  const earliest = after ? Math.max(start, locate(after, '--after') + 1) : start; // A prerequisite must run before the new module.
  const latest = before ? Math.min(end, locate(before, '--before')) : end; // A consumer must run after the new module.
  assert(earliest <= latest, 'The requested dependency order cannot be satisfied in ' + group);
  const position = after ? earliest : latest; // Stay next to the prerequisite when possible, otherwise next to the consumer.
  const append = position === end; // Appending requires a separator on the previous last entry.
  const anchor = members[append ? members.length - 1 : position - start].url; // Existing literal to edit around.
  const url = child + '?v=' + contentToken(REGISTERED_SCRIPT_PREFIX, fs.readFileSync(filename)); // The cache checker validates this version against current bytes.
  const next = insertUrl(source, anchor, url, append); // Validate candidate output before touching the file.
  const expected = index.map(entry => entry.url); // Preserve all original URLs in their existing order.
  expected.splice(position, 0, url);
  assert.deepEqual(scriptUrls(expandClassicScriptGroups(page, name =>
    renderClassicScriptGroup(name, name === group ? next : undefined))), expected, 'Registration changed the effective script order unexpectedly');
  fs.writeFileSync(manifest, next);
  return url;
}

try {
  const { positionals, values } = parseArgs({
    options: { after: { type: 'string' }, before: { type: 'string' } },
    allowPositionals: true,
  }); // CLI arguments identify the feature owner, new script, and order constraints.
  assert.equal(positionals.length, 2, 'Usage: node scripts/register-classic-script.js <group> <script.js> [--after <script.js>] [--before <script.js>]');
  console.log('Registered ' + register(...positionals, values) + ' in ' + positionals[0]);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
