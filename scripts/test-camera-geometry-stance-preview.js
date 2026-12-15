'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const ctx={window:{}};vm.runInNewContext(fs.readFileSync('docs/tools/camera-geometry-lab/stance-preview.js','utf8'),ctx);
const {STANCES,TOOLS}=ctx.window.HobunjiGeometryStancePreview;
const config=JSON.parse(fs.readFileSync('docs/config/combat/weapon-idle-stances.json','utf8')).stances;
for(const [key,stance] of Object.entries(STANCES)){
  if(key==='free'){assert.equal(stance.tool,null);continue;}
  assert(config[key],key+' reads authored stance');
  assert(TOOLS[stance.tool],key+' default tool');
}
for(const [label,sprite] of Object.values(TOOLS))assert(fs.existsSync('docs/assets/toolsprites/'+sprite),label+' sprite exists');
const app=fs.readFileSync('docs/tools/camera-geometry-lab/app.js','utf8');
assert.match(app,/stancePreview\.update\(\);scheduler\?\.checkpoint/);
assert.match(app,/stanceFrame\.add\(rig\);group\.add\(stanceFrame\)/);
assert.match(app,/stancePreview\.unbind\(\)/);
console.log('Geometry lab authored stance source, tool assets, unscaled holder and frame ordering PASS');
