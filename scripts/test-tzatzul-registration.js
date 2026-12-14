'use strict';
// Isolated Tzatzul schema + unique-color + peck-hook smoke tests.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('docs/js/tzatzul-registration.js', 'utf8');
const rigSource = fs.readFileSync('docs/js/flying-animal-rig.js', 'utf8');
const html = fs.readFileSync('docs/index.html', 'utf8');
const preset = JSON.parse(fs.readFileSync('docs/config/creatures/tzatzul-flying-rig.json', 'utf8'));
const calls = {};
const w = { Combat: { animalAttacks: { register(id, attack) { calls[id] = attack; } } }, THREE: {}, __farmLog() {} };
const ctx = { window: w, console, Math, String, Number, Array, Object, Promise, Date };
vm.runInNewContext(rigSource, ctx);
vm.runInNewContext(source, ctx);
const api = w.TzatzulRegistration;
assert.equal(preset.version, 1);
assert.equal(preset.talonCarry.birdScale, 2);
assert.equal(preset.perchSpline.beforePoints.length, 7);
assert.equal(preset.perchSpline.afterPoints.length, 7);
assert.deepEqual(Object.keys(preset.talonCarry.poses).sort(), ['animal','burden','humanoid']);
const palette = Array.from({length: 24}, (_, i) => api.identityFor('map_northern_cliffs', i));
assert.equal(new Set(palette.map(c => c.tintHex)).size, 24, 'all 24 sample map birds have distinguishable unique colors');
assert.equal(api.identityFor('map_northern_cliffs', 2).tintHex, palette[2].tintHex, 'reloaded birds retain identifying color');
assert.equal(api.identityFor('map_northern_cliffs', 2, palette[0]).tintHex, palette[0].tintHex, 'hatchlings match their mother');
const db = { grehlr: { attackDamage: 5, maxHealth: 100 } };
assert(api.register({ CREATURE_DB: db, TILE: 55 }));
assert.equal(db.tzatzul.isFlyingSpecies, true);
assert.equal(db['tzatzul-hatchling'].attacks[0], 'tzatzulPeck');
assert.equal(db['tzatzul-hatchling'].modelWidth, db.tzatzul.modelWidth * 3 / 8);
assert(Math.abs(db['tzatzul-hatchling'].modelWidth * db['tzatzul-hatchling'].spriteAspect / (db.tzatzul.modelWidth * (db.tzatzul.spriteAspect || 600 / 1375)) - 5 / 8) < 1e-10, 'native hatchling height is five eighths of adult height');
assert.equal(typeof calls.tzatzulPeck.update, 'function');
assert.match(html, /tzatzul-registration\.js\?v=/);
assert.match(fs.readFileSync('docs/js/wildlife-spawn.js','utf8'), /TzatzulRegistration\?\.register/);
assert.match(source, /SPRITES\.eyes, SPRITES\.blink\]\.map\(image\)/, 'the custom rig loads existing full-canvas eye and blink sprites');
assert.match(rigSource, /flyingAnimalEyeOverlay/, 'eye overlays are independent of the maternal body tint');
assert.match(rigSource, /eyePerched = .*perched\.geometry/, 'perched eyes inherit the authored shoulder spline');
assert.match(rigSource, /blinkShut \? eyeShutTexture : eyeOpenTexture/, 'blink swaps the overlay without replacing the bird body');
console.log('Tzatzul author export, registry, unique identities, inherited hatchling color and peck registration PASS.');

(async () => {
  // Exercise the real palette controller, including the asynchronous source cache and char ownership.
  class Color {
    constructor(value=0xffffff) {
      const hex=typeof value==='string'?parseInt(value.slice(1),16):value;
      this.r=(hex>>16&255)/255;this.g=(hex>>8&255)/255;this.b=(hex&255)/255;
    }
    clone(){return new Color().copy(this);}
    copy(c){this.r=c.r;this.g=c.g;this.b=c.b;return this;}
    multiply(c){this.r*=c.r;this.g*=c.g;this.b*=c.b;return this;}
    multiplyScalar(n){this.r*=n;this.g*=n;this.b*=n;return this;}
    equals(c){return this.r===c.r&&this.g===c.g&&this.b===c.b;}
  }
  class Image { set src(_url){this.onload();} }
  let allocations=0; // Each visual generation owns independent body, wing and eye materials.
  let decodes=0; // Warm remount may allocate a new rig but must not re-fetch the authored source.
  const paletteWindow={THREE:{Color},Combat:{animalAttacks:{register(){}}},FlyingAnimalRig:{
    normalize:settings=>settings,
    create(){
      allocations++;
      const body={color:new Color()},wing={color:new Color()},eye={color:new Color()};
      const nodes=[{isMesh:true,material:body},{isMesh:true,material:body},{isMesh:true,material:wing},
        {isMesh:true,material:eye,userData:{flyingAnimalEyeOverlay:true}}]; // Grip deliberately borrows the body material.
      return {root:{traverse:visit=>nodes.forEach(visit)},body,wing,eye,
        setPerchSpline(value){this.perchSpline=value;}};
    }
  }};
  const paletteContext={window:paletteWindow,Image,fetch:async()=>{decodes++;return {ok:true,json:async()=>({talonCarry:{}})};}};
  vm.runInNewContext(source,paletteContext);
  vm.runInNewContext(fs.readFileSync('docs/js/creature-death.js','utf8'),paletteContext);
  const registration=paletteWindow.TzatzulRegistration,death=paletteWindow.CreatureDeath;
  const identity={tintHex:'#97ac69'}; // Stable maternal coat for both visual generations.
  assert.equal(registration.createReadyRig(identity),null,'cold source is not synchronously available');
  const rig=await registration.createRig(identity);
  const coat=new Color(identity.tintHex),white=new Color(),hit=coat.clone().multiply(new Color(0xff5050));
  assert(rig.body.color.equals(coat)&&rig.wing.color.equals(coat)&&rig.eye.color.equals(white));
  for(const material of [rig.body,rig.wing,rig.eye])material.color.copy(new Color(0xff5050)); // Native late hit flash overwrites material values.
  assert.equal(rig.applyCombatTint(true,null),true);
  assert(rig.body.color.equals(hit)&&rig.wing.color.equals(hit)&&rig.eye.color.equals(white),'flash preserves individual coat and independent eye layer');
  assert.equal(rig.applyCombatTint(true,null),false,'unchanged palette does not rewrite GPU material state');
  rig.applyCombatTint(false,'windup');
  assert(rig.body.color.equals(coat.clone().multiply(new Color(0xffc23d))));
  rig.restoreTint();
  assert(rig.body.color.equals(coat)&&rig.wing.color.equals(coat)&&rig.eye.color.equals(white));
  const remount=registration.createReadyRig(identity,{undeformedPerch:true}); // A streamed-back corpse can mount before drawing.
  assert(remount&&remount!==rig&&remount.body!==rig.body);
  assert.equal(remount.perchSpline,null);
  assert.equal(decodes,1);
  assert.equal(allocations,2);
  const corpse={_deathScorch:[],deathT:.32}; // Existing fire death transaction, already settled.
  death.applyFlyingRigScorch(corpse,rig.root);
  assert.equal(corpse._deathScorch.length,3,'shared body/grip material scorches only once');
  assert(Math.abs(rig.body.color.r-coat.r*.06)<1e-12,'char uses original coat and existing death brightness');
  death.applyFlyingRigScorch(corpse,rig.root);
  assert.equal(corpse._deathScorch.length,3,'repeated mount notification is idempotent');
  death.releaseFlyingRigScorch(corpse,rig.root);
  assert.equal(corpse._deathScorch.length,0,'retired rig cannot retain GPU material references on a persistent corpse');
  death.applyFlyingRigScorch(corpse,remount.root);
  assert.equal(corpse._deathScorch.length,3);
  assert(Math.abs(remount.body.color.r-coat.r*.06)<1e-12,'streamed-in corpse has the same charred identity');
  console.log('Tzatzul real combat palette, cached remount and scorch ownership PASS.');
})().catch(error=>{console.error(error);process.exitCode=1;});
