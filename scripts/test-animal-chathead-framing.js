const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const runtimeSource = fs.readFileSync('docs/js/animal-chathead-frame.js', 'utf8'); // Guards the shared chathead crop/runtime bridge used by ambient and full dialogue.
const authorSource = fs.readFileSync('docs/tools/animation-author/index.html', 'utf8'); // Guards Rig Coordinates authoring and attachment-profile serialization.
const indexSource = fs.readFileSync('docs/index.html', 'utf8'); // Guards runtime load order after creature compositing is available.

const actionLocksSource = fs.readFileSync('docs/js/character-action-locks.js', 'utf8'); // Guards the dynamic loader that now injects animal-chathead-frame.js.
assert.match(indexSource, /js\/character-action-locks\.js\?v=[^"']+/,
  'game must statically load the interaction-lock primitive that bootstraps animal chathead framing');
assert.match(actionLocksSource, /animal-chathead-frame\.js\?v=[A-Za-z0-9_-]+/,
  'the interaction-lock bootstrap must dynamically load animal chathead framing early, before FarmAnimals/DialogueContent/game.js');
assert.match(authorSource, /<script src="\.\.\/\.\.\/js\/animal-chathead-frame\.js\?v=[A-Za-z0-9_-]+"><\/script>/,
  'Animation Author must load the shared animal chathead framing helper');
assert.match(authorSource, /chatheadFrame: normalizedAnimalChatheadFrameV1543\(profile\.chatheadFrame\)/,
  'attachment-rig normalization must preserve creature chathead frames across import/export');
assert.match(authorSource, /id="maaAnimalChatheadFrameSection"/,
  'Rig Coordinates inspector must expose an animal chathead framing section');
assert.match(authorSource, /id="maaAnimalChatheadFrameCanvas"/,
  'animal framing must provide a direct touch\/pointer framing canvas');
assert.match(authorSource, /id="maaAnimalChatheadPreviewCanvas"/,
  'animal framing must show the resulting square dialogue chathead');
assert.match(authorSource, /window\.__maaAnimalChatheadFrameDebug/,
  'mobile authoring diagnostics must expose the active creature frame without DevTools');
assert.match(authorSource, /document\.title = 'Hobunji Animation Author V15\.45'/,
  'published author title must identify the animal-chathead framing build after V15.44');
assert.match(authorSource, /MultiAvatarAnimationAuthor\.version = '15\.45'/,
  'public Animation Author API version must match the V15.45 chathead build');

assert.match(runtimeSource, /banubu: 'grehlr'/, 'Banubu must reuse Grehlr chathead framing');
assert.match(runtimeSource, /hiki_hiki: 'drenkirra'/, 'Hiki-hiki must reuse Drenkirra chathead framing');
assert.match(runtimeSource, /canvas\?\.id === 'npcPortraitCanvas'/,
  'full dialogue interception must be limited to the actual portrait canvas');
assert.match(runtimeSource, /String\(options\.seatId \|\| ''\)\.startsWith\('ambient:'\)/,
  'ambient chatheads must resolve animal framing from their speaker seat');
assert.match(runtimeSource, /return original\.call\(preview, targetCanvas, profile, options\)/,
  'ordinary humanoid and in-world avatar renders must continue through the original portrait renderer');
assert.match(runtimeSource, /const DIALOGUE_FACE_EXTRA_DEG = 8/,
  'full livestock dialogue must add a small readability margin on top of the ordinary creature deadzone');
const livestockDialogueSource = fs.readFileSync('docs/js/livestock-dialogue.js', 'utf8'); // Composes the exported DIALOGUE_FACE_EXTRA_DEG onto the existing creature deadzone.
assert.match(livestockDialogueSource, /window\.AnimalChatheadFrame\?\.DIALOGUE_FACE_EXTRA_DEG/,
  'dialogue facing must read its readability margin from the shared chathead framing constant');
assert.match(livestockDialogueSource, /baseDeadRad \+ extraRad/,
  'dialogue facing must derive its readable angle from the existing creature deadzone rather than replacing it with unrelated rotation math');

const sandbox = {
  console,
  Uint16Array,
  Image: undefined,
  setInterval: () => 0,
  clearInterval: () => {},
  window: {
    addEventListener: () => {},
    HOBUNJI_ATTACHMENT_RIG_PROFILES: {
      creatures: {
        grehlr: { chatheadFrame: { x: 0.2, y: 0.1, width: 0.4, height: 0.5 } },
      },
    },
  },
}; // Executes the public frame helpers without DOM/WebGL so malformed normalization cannot hide behind static source checks.
vm.runInNewContext(runtimeSource, sandbox, { filename: 'animal-chathead-frame.js' });
const api = sandbox.window.AnimalChatheadFrame;
assert(api, 'runtime must expose window.AnimalChatheadFrame');

// The real dialogue-facing deadzone composition lives in livestock-dialogue.js's
// updateAnimalFacing (not in animal-chathead-frame.js, which owns only the
// chathead crop/center helpers exercised below via the real `api`). Verify
// the exact runtime formula numerically by extracting and evaluating it
// in isolation, rather than simulating a FarmAnimals bridge this module
// never actually owns.
const facingFormulaMatch = livestockDialogueSource.match(
  /const extraRad = finite\(window\.AnimalChatheadFrame\?\.DIALOGUE_FACE_EXTRA_DEG, 8\) \* Math\.PI \/ 180;\s*\n\s*const dialogueDeadRad = Math\.min\(Math\.PI \/ 2 - 0\.01, baseDeadRad \+ extraRad\);/
);
assert(facingFormulaMatch, 'livestock-dialogue.js must compose the dialogue deadzone from the shared readability margin');
const computeDialogueDeadRad = new Function('finite', 'window', 'baseDeadRad', `
  ${facingFormulaMatch[0]}
  return dialogueDeadRad;
`);
const baseCreatureDeadRad = 27.5 * Math.PI / 180;
const observedDialogueDeadRad = computeDialogueDeadRad(
  (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback),
  sandbox.window,
  baseCreatureDeadRad,
);
const expectedDialogueDeadRad = (27.5 + api.DIALOGUE_FACE_EXTRA_DEG) * Math.PI / 180;
assert(Math.abs(observedDialogueDeadRad - expectedDialogueDeadRad) < 1e-12,
  'dialogue livestock must reuse the ordinary creature deadzone plus the authored readability margin');

const resolvedGrehlr = api.frameForKind('grehlr'); // Used below to verify crop callers and 3D-dialogue callers see the exact same rectangle.
assert.deepStrictEqual(
  JSON.parse(JSON.stringify(resolvedGrehlr.frame)),
  { x: 0.2, y: 0.1, width: 0.4, height: 0.5, coordinateSpace: 'sprite-normalized-top-left', version: 1 },
  'authored normalized frame must win over automatic head-rig fallback'
);
assert.deepStrictEqual(
  JSON.parse(JSON.stringify({
    x: resolvedGrehlr.x,
    y: resolvedGrehlr.y,
    width: resolvedGrehlr.width,
    height: resolvedGrehlr.height,
    coordinateSpace: resolvedGrehlr.coordinateSpace,
    version: resolvedGrehlr.version,
  })),
  JSON.parse(JSON.stringify(resolvedGrehlr.frame)),
  'resolved frame must expose the same normalized rectangle at top level for full-dialogue world-space consumers'
);
const livestockCenterX = resolvedGrehlr.x + resolvedGrehlr.width * 0.5; // Mirrors the live livestock dialogue camera/head-target calculation in game.js.
const livestockCenterY = resolvedGrehlr.y + resolvedGrehlr.height * 0.5; // Mirrors the live livestock dialogue camera/head-target calculation in game.js.
assert(Number.isFinite(livestockCenterX) && Number.isFinite(livestockCenterY),
  'livestock dialogue must never receive NaN from the resolved frame contract');
assert.strictEqual(livestockCenterX, 0.4);
assert.strictEqual(livestockCenterY, 0.35);
assert.deepStrictEqual(
  JSON.parse(JSON.stringify(api.frameCenterForKind('grehlr'))),
  { x: 0.4, y: 0.35, source: 'attachment-rig-profile' },
  'shared head-center helper must agree with the live full-dialogue center math'
);
assert.strictEqual(api.creatureKindFor(null, { speakerId: 'banubu' }), 'grehlr');
assert.strictEqual(api.creatureKindFor(null, { seatId: 'ambient:hiki_hiki:123' }), 'drenkirra');
const clamped = api.normalizeFrame({ x: 0.98, y: -1, width: 0.9, height: 5 });
assert(clamped.x >= 0 && clamped.y >= 0 && clamped.x + clamped.width <= 1.000001 && clamped.y + clamped.height <= 1.000001,
  'malformed authoring data must clamp inside source sprite bounds');


const editorPreviewFunction = authorSource.match(/function effectiveAnimalChatheadFrameV1543\(actor\) \{[\s\S]*?\n\}/); // Extracts the real shipped Rig Coordinates preview resolver to exercise it without a browser.
assert(editorPreviewFunction, 'Rig Coordinates must retain the animal-frame preview resolver');
const mediumFrame = { x: 0, y: 0.13237000154200135, width: 0.3375181046139375, height: 0.5090111136492306 }; // Authored Medium Skeeri frame expected for both variants.
const editorRigProfiles = { creatures: { 'skeeri-medium': { chatheadFrame: mediumFrame } } }; // Simulates the live editor library, not only the static game master.
const editorPreview = vm.runInNewContext('(' + editorPreviewFunction[0] + ')', {
  window: sandbox.window,
  animationAuthor: { attachmentRigProfiles: editorRigProfiles },
  attachmentRigProfileForActor: actor => actor.profile || { chatheadFrame: null },
  normalizedAnimalChatheadFrameV1543: api.normalizeFrame,
}); // Calls the actual editor implementation while preserving its crop-source precedence.
for (const kind of ['skeeri', 'skeeri-small', 'skeeri-large']) {
  const preview = editorPreview({ source: { kind } });
  assert.strictEqual(preview.authored, true, kind + ' editor preview must identify the inherited Medium crop as authored');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(preview.frame)), JSON.parse(JSON.stringify(api.normalizeFrame(mediumFrame))), kind + ' editor preview must use Medium Skeeri crop');
}
const overrideFrame = { x: .2, y: .25, width: .25, height: .22 }; // A stale variant rectangle cannot override the shared Medium crop.
const variantPreview = editorPreview({ source: { kind: 'skeeri-small' }, profile: { chatheadFrame: overrideFrame } });
assert.deepStrictEqual(JSON.parse(JSON.stringify(variantPreview.frame)), JSON.parse(JSON.stringify(api.normalizeFrame(mediumFrame))), 'all Skeeri use the shared Medium crop even if a legacy variant override exists');
const revisedMediumFrame = { x: .4, y: .2, width: .17, height: .21 }; // Live Medium edits must immediately propagate to both previews.
editorRigProfiles.creatures['skeeri-medium'].chatheadFrame = revisedMediumFrame;
assert.deepStrictEqual(JSON.parse(JSON.stringify(editorPreview({ source: { kind: 'skeeri-large' } }).frame)), JSON.parse(JSON.stringify(api.normalizeFrame(revisedMediumFrame))), 'Large Skeeri preview inherits the current editor Medium frame rather than a cached old crop');

console.log('animal chathead framing tests passed');
