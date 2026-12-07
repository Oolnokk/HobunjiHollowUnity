---
name: headless-game-test
description: How to launch and drive HobunjiHollowUnity (docs/index.html, a Three.js browser game) headlessly in a Claude Code sandbox for real visual/behavioral testing — not just code review. Use this whenever asked to run, test, screenshot, or verify a change to the game actually works, or when a change touches rendering, animation, combat AI, or anything else that's hard to verify by reading the diff alone. It documents the launch steps, the selectors, and the scene-graph inspection technique needed to actually drive the game and verify results (plus the CDN workaround the r128 tool pages still need).
---

# Headless-testing HobunjiHollowUnity

This game (`docs/index.html` + `docs/game.js`, a single ~30k-line IIFE, plus
helper modules in `docs/js/*.js` loaded before it) can be run and driven in a
real headless browser in this sandbox. This was worked out through live
trial-and-error in earlier sessions; follow it directly instead of
rediscovering it.

## three.js is local now

`docs/index.html` loads three.js from the repo
(`docs/vendor/three/three.global.min.js`, a current three.js built by
`scripts/three-vendor`, with the r128 compatibility layer described in
`docs/architecture/webgpu-migration.md`), so the game page needs no CDN
workaround: serve a copy of `docs/` as-is.

**Never edit the real `docs/` in place for testing.** Copy it to your
scratchpad and patch only the copy.

```bash
SCRATCH=/tmp/your-scratch-dir   # use your actual scratchpad
rm -rf "$SCRATCH/docs_test" && cp -r /path/to/repo/docs "$SCRATCH/docs_test"
```

The standalone tool pages under `docs/tools/` still load three.js r128 from a
CDN that this sandbox's proxy commonly blocks (`THREE is not defined`). To
drive one, or to compare against the pre-upgrade r128 game, vendor r128 from
npm (`registry.npmjs.org` is allowlisted) into the copy:

```bash
mkdir -p "$SCRATCH/threevendor" && cd "$SCRATCH/threevendor"
npm init -y >/dev/null 2>&1 && npm install three@0.128.0   # 0.128.0 on npm == r128
cp node_modules/three/build/three.min.js "$SCRATCH/docs_test/three.local.js"
sed -i 's#https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js#/three.local.js#' \
  "$SCRATCH/docs_test/tools/<tool>/index.html"
```

Serve the scratch copy and wait for it to actually be up (don't fixed-sleep):

```bash
cd "$SCRATCH/docs_test" && (python3 -m http.server 8792 >/tmp/http.log 2>&1 &)
timeout 10 bash -c 'until curl -sf http://localhost:8792/index.html >/dev/null; do sleep 0.5; done'
```

Stop it later with `lsof -ti:8792 -sTCP:LISTEN | xargs -r kill` — not a broad
`pkill` pattern.

## Skipping the opening sequence

A brand-new world plays a long black-screen introduction (several pages of text, each gated on Enter/Space) that hides the game
for minutes of headless time. For dev/test use only, skip it:

- Load the page with `?skipIntro=1` (e.g. `http://localhost:8792/index.html?skipIntro=1`), **or**
- call `window.LoadingScreenRuntime.skipIntroduction()` from the console / `page.evaluate` (it also fast-forwards an introduction that
  is already showing, and stays on for the rest of the page's life).

Every page's hold time and Continue prompt is bypassed; the loading work each stage waits on still finishes, so the world is built
exactly as after a normal read-through. (Implemented in `docs/js/loading-screen-runtime.js`.)

`skipIntro` does not skip the opening cutscenes that follow. Add `&skipRescue=1` to skip the Gar-wolf
rescue and `&skipMeeting=1` to skip the Hunundi meeting; with both
(`index.html?skipIntro=1&skipRescue=1&skipMeeting=1`) the opening is marked complete and the player is placed
outside the temple, ready to play. (Implemented in `docs/js/opening-story-cutscene.js`.)
Don't release the cutscene's `CharacterActionLocks` lock or teleport out mid-scene instead: that wedges the
authored cutscene and leaves its camera and dialogue box stuck.

## Driving it with Playwright

Chromium is pre-installed at `/opt/pw-browsers/chromium` (a symlink to the
real binary; `PLAYWRIGHT_BROWSERS_PATH` is already set). The `playwright` npm
package isn't a dependency of this repo, but it's installed globally — reach
it from a plain script like this:

```js
process.env.NODE_PATH = '/opt/node22/lib/node_modules';
require('module').Module._initPaths();
const { chromium } = require('playwright');

const browser = await chromium.launch({
  executablePath: '/opt/pw-browsers/chromium',
  args: ['--no-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto('http://localhost:8792/index.html', { waitUntil: 'domcontentloaded', timeout: 20000 });
```

Run scripts like this backgrounded (`nohup node script.js > out.log 2>&1 &`,
then poll for the process to exit) rather than foreground — spawning a bandit
gang and letting genotype/portrait art finish compositing can take longer
than a single tool call's timeout.

## Getting into the game

**First load** shows a title screen, then an empty-save gate, then character
creation. Two gotchas:

- `js/title-screen-runtime.js` installs window-level capture listeners that
  swallow **every** click/key/pointer event (and call
  `stopImmediatePropagation`, so even your own `page.evaluate` listeners and
  `element.click()` see nothing) until a *trusted* press dismisses it. Send a
  real key press first, after the ~450ms arming delay.
- With no saved farmers, `js/save-startup-gate.js` hides the creator behind a
  "Create New Farmer" card.

```js
await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(6000);
await page.keyboard.press('Enter');            // dismisses the title screen
await page.waitForTimeout(1500);               // title fade-out
await page.click('#hobunjiEmptySaveCreate');   // "＋ Create New Farmer"
await page.waitForTimeout(1500);
await page.fill('input[placeholder*="name" i]', 'HeadlessTester').catch(() => {});
await page.click('#ob-start-btn');             // "🌱 Start Farming"
```

**The creator is now a multi-step linear flow** (`js/onboarding-linear-flow.js`):
`#ob-start-btn` is clicked once per step (appearance → clothing → name →
create), then farm-name/setup steps use `#slPlay`, and the final Play does a
reload handoff. A single click no longer starts the game. What works
reliably is to keep making trusted `page.click()` calls on whichever forward
button is visible, until `window.__hobunjiGameStarted === true` (allow
several minutes):

```js
for (let i = 0; i < 60; i++) {
  if (await page.evaluate(() => window.__hobunjiGameStarted === true).catch(() => false)) break;
  const sel = await page.evaluate(() => {
    const vis = el => el && el.offsetParent !== null && !el.disabled;
    const farm = document.querySelector('#slNewWorldName');
    if (vis(farm) && !farm.value.trim()) { farm.value = 'Test Farm'; farm.dispatchEvent(new Event('input', { bubbles: true })); }
    return ['#hobunjiEmptySaveCreate', '#ob-start-btn', '#slPlay', '#slCharNext', '#slSourceContinue']
      .find(s => vis(document.querySelector(s))) || null;
  }).catch(() => null);
  if (sel) await page.click(sel, { timeout: 8000 }).catch(() => {});  // trusted click, not el.click()
  else await page.keyboard.press('Enter').catch(() => {});
  await page.waitForTimeout(4000);
}
```

Once in game, frames take ~1s each, so Playwright's actionability waits for
`#menuBtn` can time out. Calling `document.getElementById('menuBtn').click()`
inside `page.evaluate` works after the title screen is gone. Debug hooks:
`window.__climbDebug.inventory()` (the live bag), `__hobunjiFurnitureDebug.give(key, n)`,
and `window.__farmDebugTools.jumpTime(day, time01)`. A natural day rollover
stops at the midnight Day Review (`#dayReviewContinue`) until it's
clicked. `CalendarSystem.devAdvanceHours()`'s 1.8s rollover wait is too
short for headless frame times.

After Start Farming, a brand-new world runs the Tothal Shift (four wilderness
zones generated synchronously) and then spawns ~25 NPCs one at a time; in this
sandbox that takes ~2 minutes before the farm reaches a real steady state.
Wait that long before taking steady-state performance measurements.

**Flying around / dungeons:** in developer mode (`localStorage.hobunjiDevMode = '1'` before load),
`window.DevInspectTools` (js/dev-inspect-tools.js) gives a free fly camera (`lookFrom(x, y, z, lx, ly, lz, fov)`,
`setFlying(false)` to hand back), `setEnemiesFrozen(true)` to stop every enemy, and
`await randomDungeon({tier:'cave'|'hole'|'lich', theme:'tothal'|'hronal'|'kanthic', seed})` to enter a generated
ruin. Hole-hunting recipe (magenta background render): see "Inspecting a ruin" in
docs/architecture/ruin-tiers-and-jump-shaft.md.

To jump to another area: `await window.__hobunjiFurnitureDebug.enterZoneDebug('map_western_slope')`
(any id from `WildernessMapGenerator.zoneMapIds()`, or `'map_hobunji_town'`).
**Gotcha:** in a fresh world `enterZoneDebug` does nothing (no error; `currentArea()` stays `town` and no zone scene is built)
because `OpeningStoryCutscene.canEnterWilderness()` is false until the world owner's farm tour is recorded as complete. Mark it
the way the game does, before entering: `OpeningStoryCutscene.updateStory(window.__hobunjiPlayerProfile, { farmTourComplete: true })`.
Setting the legacy `localStorage` key `OpeningStoryCutscene.tourKey(profile)` is **not** enough: the portable story record wins
whenever it explicitly says "not complete". A first zone build then takes ~4-5 s in software GL. To keep several built zones for
cache tests set `SCRATCHBONES_CONFIG.game.zoneCache.maxInactiveZones` high while visiting (the default trims to 1), then check
`window.__zoneCacheDebug.built()` / `.order()` / `.trim()` / `.history()`.
The live renderer is `window.__hobunjiGameRenderer`.

**Profiling:** attach a CDP session (`context.newCDPSession(page)`,
`Profiler.enable` / `Profiler.start` / `Profiler.stop`) and aggregate the
`.cpuprofile` by function. Software WebGL makes each frame take ~1s here, and
that time shows up as native `(program)`; use a small viewport (e.g. 360x240)
and compare JS self/inclusive times rather than FPS. Work throttled by wall-clock
intervals (e.g. 250-750ms rescans) looks like it runs every frame at this
frame rate, so check for throttles before blaming it.

**Main menu**, once on the farm:

```js
await page.click('#menuBtn');                        // opens the menu
await page.click('[data-mpanel="settings"]');         // switches tabs; other
// tabs use the same data-mpanel attribute: inventory/calendar/map/farm/
// stable/progress/tasks/relationships/loadout/settings/debug/wildlife
```

**Dev Testing Arena** — an empty sandbox zone with a creature/bandit spawner,
built for exactly this kind of isolated testing:

```js
await page.click('#devTeleportArenaBtn');   // from Settings; click again to warp back out
await page.click('#devSpawnBtn');           // opens the spawner (replaces the farm-editor pencil while here)
await page.click('[data-species="bandit:grunt"]');   // or bandit:lieutenant / bandit:captain,
                                                       // or any CREATURE_DB key
await page.click('[data-tier="0"]');        // bandit difficulty 0-3, optional, bandits only
await page.click('#devSpawnBtnAction');     // spawns near the player
await page.click('#devKillAllBtn');         // clears everything this panel spawned
```

**Reading the bandit combat-log tool** — a structured text snapshot buffer
built for exactly this kind of headless review (see `docs/game.js`'s
`captureBanditCombatSnapshotText`/`COMBAT_LOG_GUIDE` if you need the field
reference). It copies to the clipboard, so grant clipboard permissions on the
context first:

```js
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await context.grantPermissions(['clipboard-read', 'clipboard-write']);
// ... after clicking #devCombatLogBtn:
const text = await page.evaluate(() => navigator.clipboard.readText());
```

## Testing the WebGPU renderer (`?renderer=webgpu`)

`index.html?renderer=webgpu` loads the WebGPU three.js bundle and
`js/renderer-backend.js` creates a `WebGPURenderer` (see
docs/architecture/webgpu-migration.md); `?renderer=webgpu-webgl` forces its
WebGL2 backend. Headless WebGPU needs a secure context, so serve over
`http://localhost` (not `about:blank` or `file://`), and these exact flags:

```js
chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: [
  '--no-sandbox', '--enable-unsafe-webgpu',
  '--use-angle=vulkan', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--disable-vulkan-surface',
] });
```

Do not use the WebGL flags (`--use-angle=swiftshader`) for WebGPU: there the
GPU device is lost ("Device was destroyed", then "Instance dropped in
popErrorScope" and `createBuffer ... too large` errors) about 150 ms after the
first frame, even for a one-cube page. That is the sandbox, not the game.

With `--disable-vulkan-surface` `page.screenshot()` shows the WebGPU canvas as
blank. Read the canvas itself right after a frame instead:

```js
const url = await page.evaluate(() => window.__hobunjiGameRenderer.domElement.toDataURL('image/png'));
fs.writeFileSync('frame.png', Buffer.from(url.split(',')[1], 'base64'));
```

`window.HobunjiRenderer.backendOf(window.__hobunjiGameRenderer)` reports
`webgpu` / `webgpu-webgl2` / `webgl`, and
`__hobunjiGameRenderer.hobunjiSkippedMaterials` lists GLSL materials that are
not drawn yet on WebGPU.

## Verifying beyond screenshots: inspecting the live scene graph

Screenshots of small sprites are hard to judge by eye — a rotation or
orientation bug can be genuinely ambiguous at thumbnail scale. When the thing
you're checking is numeric (a mesh's rotation, position, scale), read it
straight from the running THREE.js scene instead of guessing from pixels.

One wrinkle in three.js (r128 and the current vendored build alike):
`WebGLRenderer.prototype.render` is `undefined` — `render` is defined as an own instance property inside the
constructor closure, not on the shared prototype, so patching the prototype
does nothing. Wrap the constructor instead, via `page.addInitScript` (which
runs before the page's own scripts, so `window.THREE` doesn't exist yet —
poll for it):

```js
await page.addInitScript(() => {
  window.__scenes = new Set();
  let patched = false;
  const tryPatch = () => {
    if (patched || !window.THREE?.WebGLRenderer) return;
    patched = true;
    const OrigCtor = window.THREE.WebGLRenderer;
    window.THREE.WebGLRenderer = function (...args) {
      const inst = new OrigCtor(...args);
      const origRender = inst.render.bind(inst);
      inst.render = function (scene, camera) {
        window.__scenes.add(scene);
        return origRender(scene, camera);
      };
      return inst; // returning an object from a `new`-called function
                    // overrides the default `this` — no prototype juggling needed
    };
  };
  const iv = setInterval(() => { tryPatch(); if (patched) clearInterval(iv); }, 10);
});
```

Then, after some gameplay has happened, pull real mesh state out with
`page.evaluate`:

```js
const report = await page.evaluate(() => {
  const out = [];
  for (const scene of window.__scenes) {
    scene.traverse(obj => {
      if (obj.isMesh && obj.geometry?.type === 'PlaneGeometry' && obj.material?.map) {
        out.push({ name: obj.name, rotZ: obj.rotation.z, scaleX: obj.scale.x });
      }
    });
  }
  return out;
});
```

This is how a bandit weapon-orientation bug (a missing sprite-plane twist for
sweep-style weapons) was confirmed fixed: checking that sweep-weapon tool
planes actually reported `rotation.z === -Math.PI / 2` at runtime, rather
than trying to eyeball a few pixels of a tiny sprite in a screenshot.

## Noise to ignore

- A Google Fonts stylesheet fails to load (`ERR_CONNECTION_RESET`) — cosmetic
  font fallback only, not a real failure.
- Some CORS/404 console errors reference internal pseudo-URL cache keys the
  game's own texture-caching system uses (strings like `toolmetal:...`) —
  benign background-prefetch noise, not blockers.
- WebGL software-fallback warnings (`GL Driver Message`, "Automatic fallback
  to software WebGL...") are expected in a headless/no-GPU container.

## Cleanup

Everything above should live under your scratchpad, never inside the repo —
the vendored `three` package, the copied `docs_test/`, and any driver
scripts. Kill the http.server by port when done, and don't leave stray
Chromium/node processes running across turns.
