#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict'); // Used for the Sleep/Wait input-routing regression contracts below.
const fs = require('node:fs'); // Used to inspect the browser-only calendar module without constructing the full game DOM.

const calendar = fs.readFileSync('docs/js/calendar-system.js', 'utf8'); // Source under test; time passage is installed inside the browser game closure.
const index = fs.readFileSync('docs/index.html', 'utf8'); // Bootstrap under test; mobile browsers must receive the corrected input module immediately.

const sleepBridge = fs.readFileSync('docs/js/sleep-passage-action-bridge.js', 'utf8'); // Sleep owns pointer release; CalendarSystem intercepts only seated Wait.
assert.match(calendar, /routePhysical\('action2','press'[\s\S]*?phase==='release'&&isSeatedReady\(\)[\s\S]*?openTimePassage\('wait'\)/, 'Wait action-arch taps commit only on the matching router release');
assert.match(sleepBridge, /routePhysical\('action'\+slot,'press'[\s\S]*?phase !== 'release'[\s\S]*?openSharedSleepPassage\(\{bed\}\)/, 'Sleep commits only on its original routed pointer release');
assert.match(calendar, /calendar-wait-mouse:[\s\S]*?routePhysical\(null,'release'/, 'seated mouse press and release are paired by the router');
assert.match(calendar, /window\.addEventListener\('contextmenu',[\s\S]*?event\.preventDefault\(\);[\s\S]*?event\.stopImmediatePropagation\(\);/, 'the seated right-click suppresses the browser context menu');
assert.match(calendar, /routePhysical\(null,'cancel',\{source:'calendar-wait-mouse:/, 'a canceled mouse input cannot open Wait');
assert.match(calendar, /function cancelInterceptedDesktopHolds\(\)[\s\S]*?_seatedWaitPointerId = null;/, 'losing focus disarms seated Wait');
// calendar-system.js is re-bumped by later work (#717 onward); any key at or after the release-input fix still ships it.
const calendarKey = index.match(/calendar-system\.js\?v=(\d{8}[a-z0-9-]*)/i)?.[1] || '';
assert(calendarKey >= '20260830release1', `the corrected calendar input module must be cache-invalidated (found ${calendarKey || 'none'})`);

console.log('time-passage release-input contracts: 7 checks passed');
