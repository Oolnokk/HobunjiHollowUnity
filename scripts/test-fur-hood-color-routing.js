'use strict';
// Run with: node scripts/test-fur-hood-color-routing.js
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.resolve(__dirname,'..'); // All tests exercise the current repository sources, not copied helper logic.
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
const registry=JSON.parse(read('docs/config/patterns/fur-hoods.json')); // Actual species routing and optional motif defaults.
const window={CreatureGenetics:{PATTERN_DEFS:{grehlr:['mitts','spectacles','coloredstripe'],'gar-wolf':['colorpoint','foxtail','mitts']}}}; // Test gene order mirrors the shipped genetics registry.
vm.runInNewContext(read('docs/js/color-fill.js'),{window});
function canvas() {
  const result={width:0,height:0,data:null}; // Simple one-row image-buffer harness for the production color-fill math.
  result.getContext=()=>({
    drawImage(image){result.data=new Uint8ClampedArray(image.data);},
    getImageData(){return{data:new Uint8ClampedArray(result.data)};},
    putImageData(frame){result.data=new Uint8ClampedArray(frame.data);},
  });
  return result;
}
const document={currentScript:{src:'https://example.test/docs/js/fur-hood-leatherworking.js'},createElement(name){assert.equal(name,'canvas');return canvas();}};
vm.runInNewContext(read('docs/js/fur-hood-leatherworking.js'),{
  window,document,URL,fetch:async()=>({ok:true,json:async()=>registry}),
});
const api=window.FurHoodLeatherworking; // Same runtime API used by the loom, portrait and inventory paths.
const sample={
  kind:'grehlr',baseColor:'#4488bb',
  genotype:{base:{color:'#4488bb',copies:2},mitts:{enabled:true,copies:1,color:'#aa4422'},coloredstripe:{enabled:false,copies:0,color:'#bb33cc'}},
}; // One pattern is expressed, but the special white stripe is not.
const active=JSON.parse(JSON.stringify(sample));
active.genotype.coloredstripe={enabled:true,copies:1,color:'#bb33cc'};
const none=JSON.parse(JSON.stringify(sample));none.genotype.mitts={enabled:false,copies:0,color:'#aa4422'};
const sourcePixels=[
  255,255,255,255,  // Exact white stripe; must remain white without coloredstripe.
  190,190,190,255,  // Grehlr back's actual predominant gray source shade (#BEBEBE).
  249,255,249,255,  // Near-white tinted-neutral highlight also belongs to the white/gray stripe.
  155,192,154,255,  // Grehlr back's actual mint highlight key (#9BC09A).
  111,137,110,255,  // Grehlr back's actual mint shadow key (#6F896E).
  9,9,9,255,        // Near-black ink outline should not be recolored.
  200,200,200,0,    // Transparent pixels retain their alpha.
  148,133,142,255, // Exact excluded source color #94858E.
  86,115,114,255,  // Exact excluded source color #567372.
];
const image={width:9,height:1,data:new Uint8ClampedArray(sourcePixels)};
const pixel=(cv,index)=>Array.from(cv.data.slice(index*4,index*4+4));
async function main(){
  await api.ensureManifest();
  // Actual author-exported per-species exclusions are manifest data, not fixed runtime code.
  assert.deepEqual(Array.from(registry.excludedColors),['#94858e','#567372'],'global source swatches are unchanged');
  for(const [kind,count] of [['gar-wolf',36],['nelk',23],['puktuk',112]]){
    const perRole=registry.species[kind].excludedColorsByRole;
    assert.equal(perRole.animalFront.length,count,kind+' front exclusion HEX count matches the artist export');
    assert.deepEqual(Array.from(perRole.animalBack),[],kind+' has no new back exclusions');
    assert.deepEqual(Array.from(perRole.base),[],kind+' base layer is unchanged');
    assert.deepEqual(Array.from(perRole.trim),[],kind+' trim layer is unchanged');
    const head={kind,baseColor:'#aabbcc',genotype:{base:{color:'#aabbcc'}}};
    assert.equal(api.protectedColorsFor(head,'animalFront').length,2+count-(perRole.animalFront.includes('#94858e')?1:0)-(perRole.animalFront.includes('#567372')?1:0),kind+' live effective exclusions combine with global values');
    assert.equal(api.protectedColorsFor(head,'animalBack').length,2,kind+' back keeps only global exclusions');
  }

  assert.equal(api.colorForRole(sample,'base'),'#4488bb');
  assert.equal(api.colorForRole(sample,'trim'),'#aa4422','first expressed pattern colors trim without a drawn motif');
  assert.equal(api.colorForRole(none,'trim'),'#4488bb','plain hides retain base-colored trim');
  const plainShared = {...none, genotype: {...none.genotype, secondary: {color:'#eecc00', copies:2}}};
  assert.equal(api.colorForRole(plainShared,'trim'),'#4488bb','unexpressed B is not a pattern on plain hides');
  assert(!api.expressedGenes(plainShared).some(g=>g.geneId==='secondary'));
  const shared = {...sample, genotype: {...sample.genotype, secondary:{color:'#eecc00', copies:2}}};
  assert.equal(api.colorForRole(shared,'trim'),'#eecc00','expressed markings read B rather than obsolete layer color');
  assert.equal(api.colorForRole(active,'trim'),'#bb33cc','Grehlr prefers coloredstripe for trim when present');
  assert.equal(api.markingsFor(active,'base').length,0,'automatic trim/part tint does not require a painted motif');
  assert.equal(api.markingsFor(active,'trim').length,0,'natural trim tint does not generate a geometric motif');
  const plain=api.recolorAnimalPart(image,sample,'animalBack'),striped=api.recolorAnimalPart(image,active,'animalBack');
  assert.deepEqual(pixel(plain,0),[255,255,255,255],'white stays white without coloredstripe');
  assert.deepEqual(pixel(plain,1),[190,190,190,255],'actual Grehlr gray shade stays unchanged without coloredstripe');
  assert.deepEqual(pixel(plain,2),[249,255,249,255],'near-white highlight also stays original without coloredstripe');
  assert.notDeepEqual(pixel(striped,0).slice(0,3),[255,255,255],'coloredstripe repaints white');
  assert.notDeepEqual(pixel(striped,1).slice(0,3),[190,190,190],'coloredstripe recolors the actual Grehlr gray shade');
  assert.notDeepEqual(pixel(striped,2).slice(0,3),[249,255,249],'coloredstripe recolors the near-white authored highlight');
  assert(pixel(striped,0)[0]>pixel(striped,1)[0],'white and gray keep distinct HSV source values');
  assert.deepEqual(pixel(striped,3),pixel(plain,3),'mint base region is independent of stripe genotype');
  assert.notDeepEqual(pixel(plain,3).slice(0,3),[155,192,154],'actual mint highlight inherits base hue');
  assert.notDeepEqual(pixel(plain,4).slice(0,3),[111,137,110],'actual mint shadow inherits base hue');
  assert(pixel(plain,3)[2]>pixel(plain,4)[2],'mint retains original highlight/shadow brightness');
  assert.deepEqual(pixel(striped,5),[9,9,9,255],'near-black outlines stay unchanged');
  assert.deepEqual(pixel(striped,6),[200,200,200,0],'transparent pixels are preserved');
  assert.deepEqual(pixel(striped,7),[148,133,142,255],'protected #94858E stays original in Grehlr selective fill');
  assert.deepEqual(pixel(striped,8),[86,115,114,255],'protected #567372 stays original in Grehlr selective fill');
  const tinted=new Uint8ClampedArray(sourcePixels.length).fill(77); // Simulate a whole-fur recolor that would otherwise overwrite every pixel.
  assert.equal(api.restoreProtectedPixels(tinted,new Uint8ClampedArray(sourcePixels)),2,'only two exact RGB swatches are exempt');
  assert.deepEqual(Array.from(tinted.slice(28,32)),[148,133,142,255],'first protected source pixel restores RGB and alpha');
  assert.deepEqual(Array.from(tinted.slice(32,36)),[86,115,114,255],'second protected source pixel restores RGB and alpha');
  assert.deepEqual(Array.from(tinted.slice(4,8)),[77,77,77,77],'neighboring gray detail remains eligible for tint');
  assert.equal(api.isProtectedSourcePixel(new Uint8ClampedArray([148,133,141,255]),0),false,'exclusion does not overreach neighboring RGB values');
  const wholeTint={width:9,height:1,data:new Uint8ClampedArray(sourcePixels.length).fill(31)};
  const protectedComposite=api.preserveProtectedColors(image,wholeTint);
  assert.deepEqual(pixel(protectedComposite,7),[148,133,142,255],'final garment compositor restores first protected swatch');
  assert.deepEqual(pixel(protectedComposite,8),[86,115,114,255],'final garment compositor restores second protected swatch');
  assert.deepEqual(pixel(protectedComposite,3),[31,31,31,31],'final garment compositor leaves other recolored fur alone');
  assert.strictEqual(api.preserveProtectedColors(image,wholeTint),protectedComposite,'protected final compositing reuses cached canvas');
  assert.deepEqual(Array.from(api.protectedColorsFor(active,'animalBack')),['#94858e','#567372'],'manifest initializes both previously excluded pixels');
  registry.species.grehlr.excludedColorsByRole={animalBack:['#bebebe']}; // An eyedropper-saved species/role exclusion should not change unrelated sprite roles.
  assert(api.protectedColorsFor(active,'animalBack').includes('#bebebe'),'per-back-sprite exclusion extends global palette');
  assert(!api.protectedColorsFor(active,'animalFront').includes('#bebebe'),'other Grehlr sprite role does not inherit per-back exclusion');
  const roleProtected=api.recolorAnimalPart(image,active,'animalBack');
  assert.deepEqual(pixel(roleProtected,1),[190,190,190,255],'newly excluded real gray is untouched in Grehlr back');
  assert.notStrictEqual(roleProtected,striped,'changing exclusion list invalidates cached Grehlr recoloring');
  delete registry.species.grehlr.excludedColorsByRole;
  registry.excludedColors.push('#9bc09a'); // A sampled global mint color protects every fur part, not just one species.
  const globallyProtected=api.recolorAnimalPart(image,active,'animalBack');
  assert.deepEqual(pixel(globallyProtected,3),[155,192,154,255],'sampled global mint highlight stays original');
  const noExclusions={...active,authoringPalette:{exclusionOverrides:{global:[],byRole:{animalBack:[]}}}}; // Editor-only live preview can compare both sides without mutating real game data.
  assert.equal(api.protectedColorsFor(noExclusions,'animalBack').length,0,'comparison without exclusions ignores manifest defaults');
  assert.equal(api.isProtectedSourcePixel(new Uint8ClampedArray([148,133,142,255]),0,noExclusions,'animalBack'),false,'authoring overrides work in exact-pixel predicate');
  registry.excludedColors.pop();
  assert.deepEqual(Array.from(image.data),sourcePixels,'source sprite never mutates');
  assert.strictEqual(api.recolorAnimalPart(image,active,'animalBack'),striped,'per-sprite genotype tint cache is reused');
  const front=api.recolorAnimalPart(image,active,'animalFront');
  assert.deepEqual(pixel(front,3),[155,192,154,255],'Grehlr front does not color an unrelated mint region as back base');
  const wolf={kind:'gar-wolf',baseColor:'#886644',genotype:{base:{color:'#886644'},foxtail:{enabled:true,copies:1,color:'#ddbb33'}}};
  assert.equal(api.colorForRole(wolf,'animalFront'),'#886644','unconfigured animal parts preserve base by default');
  wolf.authoringPalette={partColors:{front:'pattern',back:'base'}};
  assert.equal(api.colorForRole(wolf,'animalFront'),'#ddbb33','dev-configured front can select pattern pigment');
  assert.equal(api.colorForRole(wolf,'animalBack'),'#886644','independent back can select base');
  wolf.genotype.foxtail.enabled=false;
  assert.equal(api.colorForRole(wolf,'animalFront'),'#886644','missing pattern falls back to base');
  wolf.genotype.foxtail.enabled=true;
  const drenkirra={kind:'drenkirra',baseColor:'#996644',genotype:{base:{color:'#996644',copies:2},bodystripes:{enabled:true,copies:2,color:'#44ccee'}}};
  assert.equal(registry.species.drenkirra.trimColor,'base','Drenkirra manifest keeps trim on base coat');
  assert.equal(registry.species.drenkirra.partColors.front,'pattern','Drenkirra manifest assigns animal front to pattern coat');
  assert.equal(api.colorForRole(drenkirra,'base'),'#996644','Drenkirra hood base uses base coat');
  assert.equal(api.colorForRole(drenkirra,'trim'),'#996644','Drenkirra trim uses base coat even when patterned');
  assert.equal(api.colorForRole(drenkirra,'animalFront'),'#44ccee','Drenkirra front takes inherited pattern hue');
  assert.equal(api.colorForRole(drenkirra,'animalBack'),'#996644','Drenkirra back defaults to base');
  const drenkirraParts=api.specialPartsFor(drenkirra,'tletingan','male');
  assert.equal(drenkirraParts.find(part=>part.role==='animalFront')?.furColorMode,'pattern','Drenkirra front route follows authored manifest');
  drenkirra.genotype.bodystripes.enabled=false;
  assert.equal(api.colorForRole(drenkirra,'animalFront'),'#996644','Drenkirra unpatterned front falls back to base');
  assert.equal(api.colorForRole(drenkirra,'trim'),'#996644','Drenkirra unpatterned trim remains base');
  wolf.authoringPalette.trimColor='base';
  assert.equal(api.colorForRole(wolf,'trim'),'#886644','editor trim-base preview overrides manifest until saved');
  wolf.authoringPalette.trimColor='pattern';
  assert.equal(api.colorForRole(wolf,'trim'),'#ddbb33','editor trim-pattern preview retains default inheritance');
  registry.species['gar-wolf'].partColors={front:'pattern',back:'base'}; // A shipped authoring selection also controls conventional portrait palette slot fallback.
  const wolfParts=api.specialPartsFor(wolf,'tletingan','male');
  assert.equal(wolfParts.find(part=>part.role==='animalFront')?.paletteColorKey,'B','pattern-colored front uses inherited trim B in plain portrait fallback');
  assert.equal(wolfParts.find(part=>part.role==='animalBack')?.paletteColorKey,'A','base-colored back keeps A in plain portrait fallback');
  const loom=read('docs/js/clothing-weaving-system.js');
  assert.match(loom,/colorForRole\?\.\(furHood, role\)/,'loom/icon uses canonical natural color resolver');
  assert.match(loom,/recolorAnimalPart\?\.\(img, furHood, role\)/,'loom/icon handles Grehlr keyed regions');
  assert.match(loom,/recolorAnimalPart\?\.\(img, descriptor\?\.furHood, descriptor\?\.role\)/,'equipped portrait uses same selective source');
  assert.match(loom,/preserveProtectedColors\?\.\(shadingSource,img,furHood,role\)/,'loom/icon source exclusions are role aware');
  assert.match(loom,/preserveProtectedColors\?\.\(img,art,descriptor\.furHood,descriptor\.role\)[\s\S]*?decorated = finishFur\(decorated\)/,'worn-portrait motif exclusions are role aware');
  assert.match(loom,/isProtectedSourcePixel\?\.\(pixels\.data,i,excludedSet\)/,'direct-paint masks use exact role exclusion set');
  assert.match(loom,/if \(!descriptor\.furHood && !\(descriptor\.furTrimColorName && role === 'trim'\) && !weavingPatternsForRole/,'motif-free fur layers still enter portrait tint resolver');
  assert.match(loom,/if \(furHood\) await window\.FurHoodLeatherworking\?\.ensureManifest/,'fur-hood icon rendering waits for species routing before caching');
  const portrait=read('docs/js/portrait-utils.js');
  assert.match(portrait,/tintForAnimalPart=part=>/,'portrait fallback independently resolves natural animal colors');
  assert.match(portrait,/shadeFillTintForBodyColor\(\{hex:naturalHex\}/,'Drenkirra front obtains genotype pattern pigment without sharing trim slot');
  const editor=read('docs/tools/pattern-editor/index.html');
  assert(editor.includes('id="furFrontColorMode"') && editor.includes('id="furBackColorMode"'),'per-species natural front/back routing is authorable');
  assert(editor.includes('id="furTrimGene"'),'trim gene preference is authorable');
  assert(editor.includes('id="furTrimColorMode"'),'base-versus-pattern trim route is authorable');
  assert(editor.includes("trimColor:trimColor.value"),'unsaved trim routing previews through the same game renderer');
  console.log('OK: motif-free fur trim, configurable parts, Grehlr dual source palette, caching and portrait/loom integration');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
