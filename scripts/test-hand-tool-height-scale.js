#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('docs/js/hand-tool-grips.js', 'utf8');
const windowObject = {
  location: { pathname: '/game/' },
  requestAnimationFrame() { return 1; },
  HobunjiCharacterDimensions: {
    dimensionsFor(speciesId, gender) {
      if (speciesId === 'mao-ao' && gender === 'male') return { height: 1 };
      if (speciesId === 'engh-sho' && gender === 'male') return { height: 2 };
      if (speciesId === 'nuhongan' && gender === 'male') return { height: .48 };
      return null;
    },
  },
};
windowObject.window = windowObject;

const context = vm.createContext({
  window: windowObject,
  console,
  Math,
  Number,
  String,
  Object,
  Set,
  WeakMap,
  JSON,
});
vm.runInContext(source, context, { filename: 'hand-tool-grips.js' });

const grips = windowObject.HobunjiHandToolGrips;
assert.ok(grips, 'hand-tool grip API should load');
const near=(a,b,m)=>assert.ok(Math.abs(a-b)<1e-10,m||a+' != '+b);
const tall={speciesId:'engh-sho',gender:'male'};
const mao={speciesId:'mao-ao',gender:'male'};
for(const key of ['hatchet','grappleflail','workhammer']){
  const p=grips.lengthProfileForTool(key);
  assert.ok(p?.segments.length&&p.contactOutline.length>0,'approved geometry: '+key);
  near(grips.maoaoBaseScaleForTool(key),grips.toolScaleForTool(key));
  near(grips.effectiveToolScaleForTool(key,mao.speciesId,mao.gender),grips.maoaoBaseScaleForTool(key));
  near(grips.effectiveToolScaleForTool(key,tall.speciesId,tall.gender),grips.maoaoBaseScaleForTool(key));
  assert.equal(grips.heightMultiplierForTool(key),0);
  const small=grips.heldItemPlacementForTool(key,'melee',mao),big=grips.heldItemPlacementForTool(key,'melee',tall);
  near(big.scale,small.scale,'same authored size before fitting');
  const grip=grips.authoredPrimaryGripForTool(key,'melee').position;
  near(big.offset.z+grip.z*big.scale,small.offset.z+grip.z*small.scale,'grip anchor stays fixed');
}
assert.equal(grips.characterHeightRatio('engh-sho','male'),2);
// Kylie alone gets the new small height influence, anchored around its authored grip.
near(grips.toolScaleForTool('kylie'),1);
near(grips.heightMultiplierForTool('kylie'),.2);
const nuhongan={speciesId:'nuhongan',gender:'male'};
near(grips.effectiveToolScaleForTool('kylie','nuhongan','male'),.896);
near(grips.effectiveToolScaleForTool('kylie','mao-ao','male'),1);
near(grips.effectiveToolScaleForTool('kylie','engh-sho','male'),1.2);
near(grips.effectiveToolScaleForTool('kylie_nativeCopper','nuhongan','male'),.896);
near(grips.effectiveToolScaleForTool('kylie','unknown','male'),1,'unmeasured height uses authored base');
const kylieGeometry=JSON.stringify(grips.lengthProfileForTool('kylie')); // Scaling must not edit authored shortening geometry.
const rigScale=windowObject.HobunjiCharacterRigScale;
windowObject.HobunjiCharacterRigScale={scaleFor:()=>({y:1})};
near(grips.effectiveToolScaleForTool('kylie','nuhongan','male',.5),.848);
windowObject.HobunjiCharacterRigScale=rigScale;
for(const context of ['melee','ranged']){
  const anchor=grips.authoredPrimaryGripForTool('kylie',context).position;
  const placed=grips.itemPointToHolder('kylie',anchor,context,nuhongan);
  for(const axis of ['x','y','z'])near(placed[axis],anchor[axis]);
}
const kylieGrip=grips.authoredPrimaryGripForTool('kylie','melee').position;
for(const axis of ['x','y','z'])near(grips.itemPointToHolder('kylie',kylieGrip,'melee',nuhongan)[axis],kylieGrip[axis]);
const legacyKylie=grips.clone();
delete legacyKylie.kylieScalePreset;
legacyKylie.tools.kylie.toolScale=1.05;
legacyKylie.tools.kylie.heightMultiplier=0;
legacyKylie.tools.hatchet.toolScale=1.3;
grips.replace(legacyKylie);
near(grips.toolScaleForTool('kylie'),1);
near(grips.heightMultiplierForTool('kylie'),.2);
near(grips.toolScaleForTool('hatchet'),1.3);
grips.mutate(d=>{d.tools.kylie.toolScale=.95;d.tools.kylie.heightMultiplier=.1;});
near(grips.toolScaleForTool('kylie'),.95);
near(grips.heightMultiplierForTool('kylie'),.1);
grips.mutate(d=>{d.tools.kylie.toolScale=1;d.tools.kylie.heightMultiplier=.2;});
assert.equal(JSON.stringify(grips.lengthProfileForTool('kylie')),kylieGeometry,'Kylie migration preserves shortening bands');
grips.mutate(data=>{delete data.tools.hatchet.lengthProfile;data.tools.hatchet.toolScale=1.2;data.tools.hatchet.heightMultiplier=0;});
assert.equal(grips.lengthProfileForTool('hatchet'),null,'removing geometry survives migration');
near(grips.effectiveToolScaleForTool('hatchet','engh-sho','male'),1.2);
near(grips.effectiveToolScaleForTool('hatchet','unknown','male'),1.2);
const placement=grips.heldItemPlacementForTool('hatchet','melee',tall);
near(placement.scale,1.2);
const grip=grips.authoredPrimaryGripForTool('hatchet','melee').position;
const tip=grips.itemPointToHolder('hatchet',{x:0,y:0,z:1},'melee',tall);
near(tip.z,1.2);
const back=grips.holderPointToItem('hatchet',tip,'melee',tall);
near(back.z,1);near(back.x,0);
near(grips.primaryGripForTool('hatchet','melee',tall).position.x,-.04*1.2);
near(grips.effectiveToolScaleForTool('flute','engh-sho','male'),.9,'nonweapon retains authored height influence');
const saved=grips.clone();delete saved.groundGeometryPreset;grips.replace(saved);
assert.ok(grips.lengthProfileForTool('hatchet'),'legacy draft gets approved geometry once');
console.log('hand tool calculated-height scaling: ok');

assert.equal(grips.lengthProfileForTool('hatchet').minSegmentScale,.9,'hatchet defaults to 90% minimum band length');
assert.equal(grips.authoredPrimaryGripForTool('hatchet','melee').position.z,-.08,'hatchet primary grip matches approved export');
assert.equal(grips.authoredPrimaryGripForTool('hatchet','ranged').position.z,-.0106,'hatchet ranged grip remains independent');
assert.equal(grips.heightMultiplierForTool('hatchet'),0,'hatchet size stays independent of character height');
const obsoleteHatchet = grips.clone(); // Simulates a previously saved grip draft before the export revision.
delete obsoleteHatchet.hatchetExportPreset;
obsoleteHatchet.tools.hatchet.primaryGrip.position.z=-.0106;
obsoleteHatchet.tools.hatchet.toolScale=1.2;
obsoleteHatchet.tools.hatchet.heightMultiplier=.5;
obsoleteHatchet.tools.hatchet.lengthProfile.minSegmentScale=.85;
obsoleteHatchet.tools.hoe.primaryGrip.position.z=.1234;
grips.replace(obsoleteHatchet);
assert.equal(grips.authoredPrimaryGripForTool('hatchet','melee').position.z,-.08,'old local hatchet grip migrates');
assert.equal(grips.lengthProfileForTool('hatchet').minSegmentScale,.9,'old local hatchet band migrates');
assert.equal(grips.toolScaleForTool('hatchet'),1,'old hatchet base scale migrates');
assert.equal(grips.heightMultiplierForTool('hatchet'),0,'old hatchet height influence migrates');
grips.mutate(data=>{data.tools.hatchet.toolScale=1.2;}); // Preserve the non-default scale used by the remaining reference-only geometry checks.
assert.equal(grips.toolScaleForTool('hatchet'),1.2,'deliberate edits after the one-time migration survive');
assert.equal(grips.authoredPrimaryGripForTool('hoe','melee').position.z,.1234,'other tools are not replaced');
grips.mutate(data=>{data.tools.hoe.primaryGrip.position.z=0;});
const olderBandDraft=grips.clone();
delete olderBandDraft.hatchetBandPreset;
olderBandDraft.tools.hatchet.lengthProfile.minSegmentScale=.65;
olderBandDraft.tools.hatchet.lengthProfile.heightFraction=.987;
const previousHoe=grips.lengthProfileForTool('hoe').minSegmentScale;
grips.replace(olderBandDraft);
assert.equal(grips.lengthProfileForTool('hatchet').minSegmentScale,.9,'old saved hatchet band migrates');
assert.equal(grips.lengthProfileForTool('hatchet').heightFraction,.987,'other measured hatchet geometry preserved');
assert.equal(grips.lengthProfileForTool('hoe').minSegmentScale,previousHoe,'other weapon band unchanged');
grips.mutate(data=>{data.tools.hatchet.lengthProfile.minSegmentScale=.82;});
assert.equal(grips.lengthProfileForTool('hatchet').minSegmentScale,.82,'later explicit band edits remain authorable');
grips.mutate(data=>{data.tools.hatchet.lengthProfile={a:-.5,b:.5,heightFraction:.8,minSegmentScale:.6,segments:[{a:-.4,b:-.2}],contactOutline:[{x:-.1,z:-.5},{x:.2,z:.5},{x:-.1,z:.5}]};});
assert.equal(grips.effectiveToolScaleForTool('hatchet','engh-sho','male'),1.2,'measured ratio is reference only');
assert.equal(grips.lengthProfileForTool('hatchet').contactOutline.length,3);
assert.equal(grips.clone().tools.hatchet.lengthProfile.contactOutline.length,3,'profile survives export');

grips.mutate(data=>{data.tools.hatchet.lengthProfile.segments=[{a:-.4,b:-.2,x0:-.05,x1:.04}];});
assert.equal(grips.lengthProfileForTool('hatchet').segments[0].x0,-.05);
assert.equal(grips.clone().tools.hatchet.lengthProfile.segments[0].x1,.04);
const shaft={shorteningBands:[{x0:180,x1:270,y0:400,y1:500}],minShorteningScale:.5};
windowObject.ModularWeapons={decode:k=>k.startsWith('modular:')?{shaft:'hatchet'}:null,sourceShape:k=>k.startsWith('modular:')?'hatchet':null,getConfig:()=>({shafts:{hatchet:shaft}}),shaftArtTransform:()=>({enabled:true,scaleX:2,scaleY:1,x:10,y:0})};
const gp=grips.groundProfileForTool('modular:hatchet:axe:iron');
assert.equal(gp,grips.groundProfileForTool('modular:hatchet:hammer:steel'));
assert.equal(gp.minSegmentScale,.5);
assert.ok(Math.abs(gp.segments[0].x0-(-80*.5/450))<1e-10);
assert.equal(gp.contactOutline.length,0,'never reuse donor contact for assembled head');

for(const key of ["hatchet","hoe","bshuakauitl","grappleflail","warhammer","pickshovel","daggersword","plainssword","dagger","kylie","warcleaver","fishingspear","fishingmace","harlyaolongsword","harlyaobroadsword"])assert.ok(grips.lengthProfileForTool(key),'latest export: '+key);
assert.equal(grips.lengthProfileForTool('grappleflail').ropeMinScale,.6);
assert.equal(grips.lengthProfileForTool('warhammer').minSegmentScale,.75);
assert.equal(grips.toolScaleForTool('hachututorchstaff'),1);

// The reset migrates old weapon settings but not non-weapon props or later deliberate edits.
const oldDraft=grips.clone();delete oldDraft.weaponHeightPreset;oldDraft.tools.hatchet.heightMultiplier=1;oldDraft.tools.flute.heightMultiplier=.25;grips.replace(oldDraft);
assert.equal(grips.heightMultiplierForTool('hatchet'),0);assert.equal(grips.heightMultiplierForTool('flute'),.25);
assert.equal(grips.heightMultiplierForTool('bgungku'),0);assert.equal(grips.heightMultiplierForTool('modular:hatchet:axe:iron'),0);
grips.mutate(d=>{d.tools.hatchet.heightMultiplier=.5;});near(grips.effectiveToolScaleForTool('hatchet','engh-sho','male'),1.8);
grips.mutate(d=>{d.tools.hatchet.heightMultiplier=0;});
const dimensions=windowObject.HobunjiCharacterDimensions;windowObject.HobunjiCharacterDimensions={dimensionsFor(){throw Error('zero multiplier must skip dimension queries');}};
near(grips.effectiveToolScaleForTool('hatchet','engh-sho','male'),1.2);windowObject.HobunjiCharacterDimensions=dimensions;
// Real shipped donor bands are pre-seeded into the Foundry catalog, not contact outlines.
const foundryWindow={};foundryWindow.window=foundryWindow;
new Function('window',fs.readFileSync('docs/config/modular-weapons.js','utf8'))(foundryWindow);
new Function('window',fs.readFileSync('docs/js/modular-weapons.js','utf8'))(foundryWindow);
const foundry=foundryWindow.ModularWeapons;const initial=foundry.getConfig();
windowObject.ModularWeapons=foundry;
near(grips.effectiveToolScaleForTool('modular:kylie:warhammer:nativeCopper','nuhongan','male'),.896);
near(grips.heightMultiplierForTool('modular:hatchet:kylie:nativeCopper'),0);
near(grips.effectiveToolScaleForTool('banditModular:kylie:warhammer:nativeCopper:test','nuhongan','male'),.896);
for(const [shaftKey,donorKey] of Object.entries({"bshuakauitl":"bshuakauitl","dagger-sword":"daggersword","dagger":"dagger","fishing-mace":"fishingmace","fishing-spear":"fishingspear","harlyao-broadsword":"harlyaobroadsword","harlyao-longsword":"harlyaolongsword","war-cleaver":"warcleaver","warhammer":"warhammer","hatchet":"hatchet","hoe":"hoe","kylie":"kylie","pick-shovel":"pickshovel","plains-sword":"plainssword","grapple-flail":"grappleflail"})){
  const shaft=initial.shafts[shaftKey],donor=grips.defaultData.tools[donorKey].lengthProfile;
  assert.equal(shaft.shorteningBands.length,donor.segments.length,shaftKey);
  assert.equal(shaft.minShorteningScale,donor.minSegmentScale);
  for(let i=0;i<donor.segments.length;i++){const b=shaft.shorteningBands[i],p=donor.segments[i];near((b.x0-225)/900,p.x0);near((b.x1-225)/900,p.x1);near((b.y0-602)/900,p.a);near((b.y1-602)/900,p.b);}
}
assert.ok(!initial.shafts.bgungku.shorteningBands?.length,'no donor band to copy');
const legacy=JSON.parse(JSON.stringify(initial));delete legacy.donorBandPreset;legacy.shafts.hatchet.shorteningBands=[];foundry.replace(legacy);assert.equal(foundry.getConfig().shafts.hatchet.shorteningBands.length,1);
const previousFoundry=JSON.parse(JSON.stringify(foundry.getConfig())); // Simulate the released 85% shortening draft.
previousFoundry.hatchetBandPreset='hatchet-band-minimum-85-v1';
previousFoundry.shafts.hatchet.minShorteningScale=.85;
previousFoundry.shafts.hoe.minShorteningScale=.71;
foundry.replace(previousFoundry);
assert.equal(foundry.getConfig().shafts.hatchet.minShorteningScale,.9);
assert.equal(foundry.getConfig().shafts.hoe.minShorteningScale,.71);
const editedFoundry=JSON.parse(JSON.stringify(foundry.getConfig())); // Later explicit edits keep their own minimum.
editedFoundry.shafts.hatchet.minShorteningScale=.83;
foundry.replace(editedFoundry);
assert.equal(foundry.getConfig().shafts.hatchet.minShorteningScale,.83);
const cleared=JSON.parse(JSON.stringify(foundry.getConfig()));cleared.shafts.hatchet.shorteningBands=[];foundry.replace(cleared);assert.equal(foundry.getConfig().shafts.hatchet.shorteningBands.length,0);
console.log('fixed weapon sizing and matching donor shaft bands: ok');
// All public game/editor entry points must fetch the same updated shared hand bootstrap.
const gameVersion=/js\/held-action-animations\.js\?v=([A-Za-z0-9_-]+)/.exec(fs.readFileSync('docs/index.html','utf8'))?.[1];
assert.ok(gameVersion);
for(const entry of ['docs/tools/animation-author/index.html','docs/tools/attack-animation-editor/index.html','docs/tools/enemy-loadout-editor/preview.js','docs/tools/omgurku-calibration/index.html']){
  const text=fs.readFileSync(entry,'utf8');
  assert.ok(text.includes('held-action-animations.js?v='+gameVersion)||text.includes('held-action-animations.js'+('?v=' + 'live')),entry+' hand cache parity');
}
