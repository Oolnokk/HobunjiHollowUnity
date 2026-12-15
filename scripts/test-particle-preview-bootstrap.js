'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('docs/js/held-action-animations.js','utf8');
function bootstrap(pathname){
  const window={},writes=[],location={pathname,href:'https://game.test'+pathname};
  const document={currentScript:{src:'https://game.test/docs/js/held-action-animations.js'},readyState:'loading',write:html=>writes.push(html)};
  vm.runInNewContext(source,{window,document,location,URL,console,Promise});
  return {window,writes};
}
for(const pathname of ['/docs/tools/particle-compositor/index.html','/docs/tools/particle-compositor/']){
  const {window,writes}=bootstrap(pathname),loaded=writes.join('\n');
  assert.ok(window.HobunjiHandRuntimeReady);
  assert.match(loaded,/procedural-hand-frame-driver\.js/);
  assert.doesNotMatch(loaded,/weapon-idle-body-yaw-runtime\.js|weapon-stance-drop-runtime\.js|procedural-hand-grip-runtime\.js|crossbow-strike-audio-trim\.js|hand-pixel-probe-diagnostics\.js/);
}
const game=bootstrap('/docs/index.html').writes.join('\n');
assert.match(game,/weapon-idle-body-yaw-runtime\.js/);assert.match(game,/weapon-stance-drop-runtime\.js/);
console.log('Particle NPC preview bootstrap: shared hand rig present, gameplay-only scheduler modules excluded, gameplay unchanged');
