#!/usr/bin/env node
'use strict';
// Real route graph -> authored exterior cave gate -> world transition -> timed
// instrument -> return to correct elevated balcony. No browser/WebGL required.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');

class SceneObject {
  constructor(){this.children=[];this.parent=null;this.userData={};this.visible=true;
    this.position={x:0,y:0,z:0,set(x,y,z){this.x=x;this.y=y;this.z=z;}};
    this.rotation={x:0,y:0,z:0};
    this.scale={x:1,y:1,z:1,set(x,y,z){this.x=x;this.y=y;this.z=z;},setScalar(n){this.set(n,n,n);}};}
  add(child){child.parent?.remove?.(child);this.children.push(child);child.parent=this;}
  remove(child){this.children=this.children.filter(p=>p!==child);if(child.parent===this)child.parent=null;}
  traverse(fn){fn(this);for(const child of this.children)child.traverse?.(fn);}
  getObjectByName(name){return this.children.find(child=>child.name===name)||null;}
  translateZ(n){this.position.z+=n;}
}
class Group extends SceneObject {}
class Mesh extends SceneObject {constructor(geometry,material){super();this.geometry=geometry;this.material=material;this.isMesh=true;}}
class Material {
  constructor(opts={}){this.color={hex:opts.color,setHex(v){this.hex=v;}};this.map=opts.map;this.opacity=opts.opacity??1;this.depthTest=opts.depthTest??true;this.depthWrite=opts.depthWrite??true;}
  dispose(){this.disposed=true;}
}
class Geometry {constructor(...dimensions){this.dimensions=dimensions;}dispose(){this.disposed=true;}}
const maskPaints=[]; // Records the real white-alpha tinting operations without relying on WebGL in the headless test.
class CanvasTexture {constructor(image){this.image=image;this.needsUpdate=false;this.isCanvasTexture=true;}} // The real three.js CanvasTexture tag selects the shared post-composite overlay.
class TextureLoader {
  load(name,onLoad){
    const source={name,image:{width:45,height:38},dispose(){this.disposed=true;}};
    onLoad?.(source);return source; // The production THREE loader invokes this after image bytes load.
  }
}
const THREE={Group,Mesh,MeshBasicMaterial:Material,CylinderGeometry:Geometry,PlaneGeometry:Geometry,BoxGeometry:Geometry,
  AdditiveBlending:2,CanvasTexture,TextureLoader,DoubleSide:2,SRGBColorSpace:'srgb'};
const makeCanvas=()=>{
  const paint={operations:[],globalCompositeOperation:'source-over',fillStyle:'',
    clearRect(){this.operations.push('clear');},
    drawImage(){this.operations.push('draw');},
    set filter(value){this.operations.push('filter:'+value);},
    get filter(){return 'none';},
    fillRect(){this.operations.push('fill:'+this.globalCompositeOperation+':'+this.fillStyle);}};
  maskPaints.push(paint);
  return {width:0,height:0,getContext:()=>paint};
};
const handlers=new Map(); // Browser-like instrument event delivery used by the actual exterior melody controller.
const context={console,THREE,Math,Promise,Number,Map,Set,Date,
  document:{createElement:kind=>kind==='canvas'?makeCanvas():null},
  addEventListener:(type,handler)=>{if(!handlers.has(type))handlers.set(type,new Set());handlers.get(type).add(handler);},
  removeEventListener:(type,handler)=>handlers.get(type)?.delete(handler),
  __farmLog:()=>{},
};
context.window=context;context.globalThis=context;
const sounds=[]; // Captures the shipped audio adapter's real semantic SFX calls in this no-speaker gameplay fixture.
context.AudioSystem={
  objectSfxConfig:()=>Object.fromEntries([1,2,3,4].map(beat=>['stoneBeat'+beat,
    {url:'assets/audio/sfx/sfx_stonebeat-'+beat+'.mp3',preload:true}])),
  objectSfxDebugSnapshot:()=>({last:{found:true,preloaded:true,readyState:4,oneVoice:true,maxDurationSec:3}}),
  playObjectSfxKeyMetronome:(volume,beatIndex,whenMs,pitchSemitones=0)=>{
    sounds.push({key:'stoneBeat'+(beatIndex+1),volume,pitch:Math.pow(2,pitchSemitones/12),pitchSemitones,whenMs,shortVoice:true});return true;
  },
  playObjectSfxKey:(key,volume,pitch)=>sounds.push({key,volume,pitch}),
};
function load(file) {
  const module={exports:{}};context.module=module;
  vm.runInNewContext(read(file),context,{filename:file});
  return module.exports;
}
context.CliffRouteNetwork=load('docs/js/cliff-route-network.js');
context.PuzzleCaveMelody=load('docs/js/puzzle-cave-melody.js');
context.LocaleCliffWallMounts=load('docs/js/locale-cliff-wall-mounts.js');
context.RuinInteractionAudio=load('docs/js/ruin-interaction-audio.js'); // Test the actual shared sound adapter alongside the exterior gate.
const Exterior=load('docs/js/puzzle-cave-entrances.js');
// Cave score placement no longer exports a natural wall classifier: inscriptions always use authored paired columns.
const grid=Array.from({length:28},()=>Array.from({length:14},(_,col)=>({
  type:col===6?'rock':'grass',incline:col===6,elevTier:col<6?0:1,
})));
const area='map_test_cliffs',mapId='map_i_den_map_test_cliffs_den1';
const network=context.CliffRouteNetwork.build(grid,{area,
  tileY:tile=>(tile.elevTier||0)*9,blocked:tile=>!tile||tile.incline||tile.type==='rock'});
if(!network.balconies.length) console.log('Mini plateau diagnostics', JSON.stringify({routes:network.routes.length, candidates:network.candidateCount, rejectedRoutes:network.rejectedRoutes, base:network.miniBaseStats}));
assert(network.balconies.length>0,'the real cliff route planner generates a valid mini-cliff');
const site=index=>({contents:'puzzle_cave',mapId,denId:'den1',signature:'cave-outdoor-'+index,
  mouthAnchor:{x:4,y:9}});
let profile=null,selected=null;
for(let i=0;i<30;i++){
  const trial=Exterior.plan(network,[site(i)]);
  if(trial[0]?.requiresSong){profile=site(i);selected=trial[0];break;}
}
assert(selected,'some cave entrances require an outdoor score');
assert(context.CliffRouteNetwork.shelfContains(selected.shelf,selected.plate.x,selected.plate.z,-.1),
  'the exterior pressure plate rests on the actual raised mini-cliff top');
assert(Math.hypot(selected.entry.c+.5-selected.plate.x,selected.entry.r+.5-selected.plate.z)>.55,
  'player can move from the plate onto the door tile after the last note');
assert.equal(Exterior.plan({...network,balconies:[]},[profile]).length,0,
  'no fictitious entrance is generated without a reachable mini-cliff');

let sampledPortals=0; // Multi-seed cliff outlines catch irregular mini-cliffs that would strand the exterior pressure plate.
for(let seed=0;seed<12;seed++){
  const edgeCol=5+(seed%5);
  const variedGrid=Array.from({length:48},()=>Array.from({length:36},(_,col)=>({
    type:col===edgeCol?'rock':'grass',incline:col===edgeCol,elevTier:col<edgeCol?0:1,
  })));
  const varied=context.CliffRouteNetwork.build(variedGrid,{
    area:'map_ledge_test_'+seed,tileY:tile=>(tile.elevTier||0)*(7+seed%6),
    blocked:tile=>!tile||tile.incline||tile.type==='rock',
  });
  const requests=Array.from({length:8},(_,index)=>({
    contents:'puzzle_cave',mapId:'map_ledge_cave_'+seed+'_'+index,denId:'den'+index,
    signature:'ledge-'+seed+'-'+index,mouthAnchor:{x:1+(index%3),y:2+5*index},
  }));
  for(const p of Exterior.plan(varied,requests)){
    sampledPortals++;
    assert(context.CliffRouteNetwork.shelfContains(p.shelf,p.plate.x,p.plate.z,-.13),
      'the music plate must stay inside the actual irregular balcony polygon');
    assert(p.plate.radius>0&&p.plate.radius<=.46,'plate radius stays within the authored one-tile maximum');
    assert(context.CliffRouteNetwork.shelfClearanceAt(p.shelf,p.plate.x,p.plate.z)>=p.plate.radius+.01999,
      'the complete slab, not just its center, sits on the structural cap');
    for(let i=0;i<72;i++){
      const angle=i*Math.PI/36; // Independent rim sampling, not just the new clearance helper.
      assert(context.CliffRouteNetwork.shelfContains(p.shelf,p.plate.x+p.plate.radius*Math.cos(angle),p.plate.z+p.plate.radius*Math.sin(angle)),
        'every sampled point around the plate is supported by the cap polygon');
    }
    assert(p.shelf.footprint.some(cell=>cell.c===Math.floor(p.plate.x)&&cell.r===Math.floor(p.plate.z)),
      'the music plate must stand above a real registered balcony tile');
    assert(Math.hypot(p.plate.x-p.entry.c-.5,p.plate.z-p.entry.r-.5)>.65,
      'the music plate cannot overlap the world transition activation tile');
  }
}
assert(sampledPortals>=12,'multiple generated balcony shapes and heights were exercised');

async function verifyExteriorScene(){
const scene=new Group();scene.name='zone-scene';
const denFacades=new Group();denFacades.name='animalDenEntrances'; // Scene's existing animal-den entrance meshes must reappear when the mini-cliff portal is retired.
const originalFacade=new Mesh(new Geometry(),new Material({color:0x888888}));
originalFacade.userData.denId='den1';denFacades.add(originalFacade);scene.add(denFacades);
const entranceRing=new Mesh(new Geometry(),new Material({color:0xeac86a})); // Cached scene's original ground-level entrance marker must be restored on cliff regeneration.
entranceRing.userData.mapEditorRef={kind:'spot',id:'den_den1_enter'};
entranceRing.position.set(4.5,.1,10.5);scene.add(entranceRing);
const den={id:'den1',x:3,y:8,w:3,h:3,mouthAnchor:{x:4,y:10}};
const layoutTransition={id:'den_den1_enter',col:4,row:10,target:'building',targetMapId:mapId};
const copiedTransition={...layoutTransition};
const zoneLayouts=new Map([[area,{dens:[den],transitions:[layoutTransition]}]]);
const zoneScenes=new Map([[area,{scene,transitions:[copiedTransition]}]]);
const player={x:0,y:0,onCliffBalcony:null,climbing:false};
let activeArea=area,opened=0,closed=0;
context.MusicMinigame={beginPlayerSession(){opened++;return true;},close(){closed++;}};
const saved=new Map(); // Persistent site state shared between scene lifetimes.
context.CaveSiteSystem={
  exteriorPuzzleState:id=>saved.get(id)||{solved:false,tier:1},
  markExteriorPuzzleSolved:(id,tier)=>{if(saved.get(id)?.solved)return false;saved.set(id,{solved:true,tier});return true;},
  sitesForZone:()=>[profile],
};
const blockers=new Map();
context.DynamicSurfaces={
  registerBlocker:o=>blockers.set(o.id,o),remove:id=>blockers.delete(id),
};
context.AuthoredFurniture={
  load:async key=>({key,puzzle:{motion:{parts:{cliff_door_slab:{
    off:{y:.54,sz:1.0805},on:{y:1.0851,sz:.001},
  }}}}}),
  buildGroup:()=>{
    const group=new Group(),slab=new Mesh(new Geometry(),new Material({color:0x777777}));
    group.userData.meshById=new Map([['cliff_door_slab',slab]]);
    group.add(slab);return group;
  },
};
Exterior.init({zoneLayouts,zoneScenes,player,TILE:64,getCurrentArea:()=>activeArea});
const [gate]=Exterior.mount(area,network,scene);
await Promise.resolve();
await Promise.resolve(); // AuthoredFurniture.load is asynchronous; verify after the visual, glyph board and model exist.
assert(gate&&gate.requiresSong,'a real supported ledge owns one outdoor music puzzle');
assert(gate.scoreBoard?.children?.length,'the exterior Scratchbone clue was built after the authored cliff door');
assert.equal(gate.scoreSurface.kind,'pillarPair','exterior notes must never use cave walls, floors or incidental terrain.');
const pillars=gate.scoreStone.children.filter(mesh=>/^puzzle-cave-score-pillar-\d+$/.test(mesh.name));
assert.equal(pillars.length,2,'the doorway has two equally sized permanent carved-smooth stone score pillars');
assert.equal(pillars[0].geometry.dimensions[1],pillars[1].geometry.dimensions[1]);
assert(Math.abs(pillars[0].position.x+pillars[1].position.x)<.0001,
  'the two pillar centres mirror around the authored doorway axis');
assert(Math.abs((pillars[0].position.z+.10)+(pillars[1].position.z+.10))<.0001,
  'both posts share the same ten-centimetre setback from their mirrored score anchors');
assert(gate.scoreStone.children.filter(mesh=>mesh.name.includes('-cap-')).length===2,
  'both pillars have identical stone capitals');
assert(gate.scoreStone.children.filter(mesh=>mesh.name.includes('-plinth-')).length===2,
  'both pillars have identical stone footings');
const pillarBottom=gate.scoreStone.position.y+pillars[0].position.y-pillars[0].geometry.dimensions[1]/2;
assert(Math.abs(pillarBottom-gate.shelf.y-.015)<.001,'the pillar bases sit at the real balcony elevation');
for(let index=0;index<gate.glyphs.length;index++){
  const glyph=gate.glyphs[index],post=pillars[index%2];
  assert(Math.abs(glyph.position.x-post.position.x)<.0001,
    'every Scratchbone note is on its authored column, in alternating left-right reading order');
}
assert(gate.scoreStone.visible,'the physical paired pillars remain visible even when their music glyphs are hidden');
assert.equal(gate.scoreBoard.userData.scoreOcclusion,'post-composite-notes', 'only the existing score group opts its glyphs into the post-shell overlay');
assert(pillars.every(p=>p.material.depthTest && p.material.depthWrite), 'physical stone pillars still obey terrain occlusion');
assert(gate.glyphs.every(g=>!g.material.depthTest && !g.material.depthWrite && !g.frustumCulled), 'score ink remains visible through nearby cliff rock while the plate is active');
assert(gate.glyphs.every(g=>g.renderOrder>=1200 && g.userData.noOutline), 'authored ink uses the existing final canvas overlay, not just an ordinary world draw order');
assert(gate.glyphGlows.every(g=>!g.material.depthTest && !g.material.depthWrite), 'inner note halos follow the same selective score visibility');
assert(gate.glyphOuterGlows.every(g=>!g.material.depthTest && !g.material.depthWrite), 'outer note halos cannot vanish behind the cliff');
for(const [kind,parts] of [['ink',gate.glyphs],['inner glow',gate.glyphGlows],['outer glow',gate.glyphOuterGlows]]){
  assert(parts.every(mesh=>mesh.userData.puzzleCaveScoreOverlay===true),
    `every ${kind} plane must opt into the character-depth mask, not draw over the player/NPC`);
}
const gameSource=read('docs/game.js'); // Verify the renderer receives the same live actor roots as gameplay, not a screenshot-only proxy.
assert(gameSource.includes('setScoreCharacterRootsProvider?.(scoreActorDepthRoots)'),
  'the gameplay bootstrap must register the lazy live-character silhouette provider');
assert(gameSource.includes('function* scoreActorDepthRoots()'), 'provider should yield roots without cloning collections');
assert(gameSource.includes('for (const walker of npcWalkers) yield walker.root'),'live NPC walkers are masked');
for(const group of ['hostileObjects','companionObjects','shoulderPetObjects','animalObjects','corpseObjects'])
  assert(gameSource.includes('for (const actor of '+group+') yield actor.avatarRef?.group'),
    `the silhouette provider must include the ${group} Set without copying it`);
assert.match(read('docs/js/outline-render-performance.js'), /renderer\.clearDepth\(\)/,
  'final note rendering must clear only depth before rebuilding near-character silhouettes');

const outlineSource=read('docs/js/outline-render-performance.js'); // Exercise the renderer's *actual* overlay selector rather than merely duplicating a matching number.
const predicateStart=outlineSource.indexOf('  function isWorldTextOverlayMaterial(');
const predicateEnd=outlineSource.indexOf('  // This used to traverse',predicateStart);
assert(predicateStart>=0&&predicateEnd>predicateStart,'the existing post-composite overlay selector remains discoverable');
const isPostCompositeOverlay=new Function('WORLD_TEXT_RENDER_ORDER_MIN',
  outlineSource.slice(predicateStart,predicateEnd)+'\nreturn isWorldTextOverlayMesh;')(1200);
for(const [kind,parts] of [['ink',gate.glyphs],['inner glow',gate.glyphGlows],['outer glow',gate.glyphOuterGlows]]){
  assert(parts.every(isPostCompositeOverlay),`every ${kind} plane is selected for the real renderer's final canvas pass`);
}
assert(pillars.every(p=>!isPostCompositeOverlay(p)), 'physical score pillars must remain in the ordinary depth-tested stone pass');
assert(!isPostCompositeOverlay({isMesh:true,renderOrder:1300,material:{map:{isCanvasTexture:false},depthTest:false,depthWrite:false}}),
  'the final overlay remains restricted to canvas-backed clue/text planes');
assert(!isPostCompositeOverlay({isMesh:true,renderOrder:1300,material:{map:{isCanvasTexture:true},depthTest:true,depthWrite:false}}),
  'a depth-tested world surface never enters the last-draw overlay');
assert.equal(gate.glyphGlows.length,gate.song.notes.length,'each outdoor note has a shared-visibility additive halo');
assert(gate.glyphs.every(glyph=>typeof glyph.material.onBeforeCompile==='function'),
  'the exterior glyphs must use the Witch-bomb alpha-only ink shader');
const alphaShader={fragmentShader:'#include <map_fragment>'};
gate.glyphOuterGlows[0].material.onBeforeCompile(alphaShader);
assert(alphaShader.fragmentShader.includes('diffuseColor.a *= texture2D(map, vUv).a'),
  'the additive exterior glow must sample glyph alpha instead of multiplying by the dark PNG RGB');
assert(gate.glyphGlows.every(glow=>glow.material.opacity===.11),
  'inactive carved notes retain a soft white inner glow');
assert.equal(gate.glyphOuterGlows.length,gate.song.notes.length,'every note has a broader additive halo');
assert(maskPaints.some(p=>p.operations.includes('fill:source-in:#ffffff')),
  'black Scratchbone PNG ink is replaced by a white alpha mask');
assert(maskPaints.some(p=>p.operations.includes('filter:blur(7px)')),
  'the outer light radius uses a blurred alpha canvas, not a giant crisp glyph copy');
assert(gate.glyphOuterGlows.every(glow=>glow.material.map?.needsUpdate),
  'every outdoor halo receives the completed white-alpha canvas texture');
assert(gate.glyphOuterGlows.every(glow=>glow.material.opacity===.045),
  'the broad halo remains dim and white until its timed note is active');
assert.equal(originalFacade.visible,false,'the original den facade is concealed by the cliff door');
const lateFacade=new Mesh(new Geometry(),new Material({color:0x888888}));
lateFacade.userData.denId='den1';denFacades.add(lateFacade);
Exterior.update(.8,area);
assert.equal(lateFacade.visible,false,'newly loaded den facade meshes are also concealed by the mounted cliff door');
assert.equal(den.mouthAnchor.x,gate.entry.c,'a cave exit returns to the generated cliff entrance');
assert.equal(layoutTransition.target,'puzzle_cave_locked','unsolved cave entrance is not an actionable world transition');
assert.equal(copiedTransition.target,'puzzle_cave_locked','cached scene cannot bypass a locked cave');
assert.equal(layoutTransition.col,gate.entry.c);
assert.equal(blockers.size,1,'a real physical slab blocker is registered');
assert.equal(entranceRing.visible,false,'a locked gate hides its relocated cached entrance marker');
const blocker=[...blockers.values()][0];
assert(blocker.enabled(),'unsolved cliff-door collision blocks movement');
activeArea=mapId;
assert(!blocker.enabled(),'a locked cliff gate cannot block movement in a different map');
activeArea=area;
assert(!blocker.blocksAt(0,0,1,null,0,{y:gate.door.y-4}),
  'lower ground under the raised balcony is never blocked by a gate above it');
player.onCliffBalcony=gate.shelf.id;
player.x=gate.plate.x*64;player.y=gate.plate.z*64;
assert.equal(Exterior.isPlayerSolvingMelody(),true,
  'attack readiness senses the live plate immediately, before the next puzzle update tick');
Exterior.update(.01,area);
assert.equal(opened,0,'stepping onto the plate must not auto-equip or open an instrument');
assert.equal(gate.lastDown,true,'standing on the real raised plate activates the melody clue');
assert.equal(Exterior.isPlayerSolvingMelody(),true,
  'the actual unsolved exterior melody plate registers player focus without requiring a hosted instrument');
assert(gate.scoreBoard.visible,'the exterior Scratchbone score lights up on the active raised plate');
assert.equal([...Exterior.activeScoreMeshes(area,scene)].length,gate.glyphs.length*3,
  'the direct world pass collects active note ink and both halos from its own scene');
assert.equal([...Exterior.activeScoreMeshes(area,new Group())].length,0,
  'a cached score cannot be picked up by another scene');
assert.equal(Exterior.debugSnapshot().areas[0].portals[0].scoreOverlayReady,true, 'puzzle debug snapshot confirms all clue ink is post-composite eligible');
assert.match(read('docs/js/pixel-probe.js'), /Puzzle Cave note overlay:[^\n]*finalPassReady=/,
  'the existing copyable mobile Pixel Probe reports active score overlay readiness');
assert(sounds.some(event=>event.key==='stoneBeat1'&&event.volume===.72&&event.pitch===1),
  'stepping onto the plate immediately plays the real first stonebeat at its authored pitch');
assert(sounds.some(event=>event.key==='stoneBeat2'&&event.pitchSemitones===9),
  'stepping onto a song plate plays the score rhythm using the second stonebeat shifted up nine semitones');
assert.equal(context.RuinInteractionAudio.debugSnapshot().percussionHits,1,
  'percussion is independently counted in mobile diagnostics');
assert(context.RuinInteractionAudio.debugSnapshot().metronomeSource==='assets/audio/sfx/sfx_stonebeat-1.mp3',
  'mobile audio diagnostics expose the correct numbered recording');
assert(context.RuinInteractionAudio.debugSnapshot().metronomeShortVoice===true&&
  context.RuinInteractionAudio.debugSnapshot().metronomeMaxDurationSec===3,
  'the stonebeat uses a single voice without prematurely truncating the recording');
assert.equal(sounds.filter(event=>event.key==='stoneActivator').length,1,
  'stepping onto the outdoor melody plate plays exactly one recorded activator cue');
assert(gate.glyphGlows.some(glow=>glow.material.opacity>.11&&glow.material.opacity<.80),
  'the current yellow beat starts a smooth brightness transition from white');
assert(gate.glyphOuterGlows.some(glow=>glow.material.opacity>.045&&glow.material.opacity<.56),
  'the visible glow radius smoothly expands via static blurred outer light, not scale');
const immutableInkGeometry=gate.glyphs.map(glyph=>glyph.geometry); // No beat may replace or scale a carved note mesh.
const immutableHaloGeometry=gate.glyphOuterGlows.map(glow=>glow.geometry); // Wide blurred light uses fixed-size geometry.
const wrong=(gate.song.notes[0].index+1)%8; // Deliberately incorrect sounded pitch: test input feedback without granting progress.
for(const handler of handlers.get('hobunji-kurraya-puzzle-note')||[])
  handler({detail:{area,noteIndex:wrong}});
assert(gate.flashRemaining>0&&gate.glyphs[0].material.color.hex===0xff6666,
  'wrong notes flash the current beat red rather than failing silently');
Exterior.update(.5,area);
assert.equal(gate.flashRemaining,0,'error feedback clears without requiring another note');
const initialBeatCount=sounds.filter(event=>/^stoneBeat[1-4]$/.test(event.key)&&event.pitchSemitones===0).length;
Exterior.update(gate.song.secondsPerTick*4.02,area);
assert.equal(sounds.filter(event=>/^stoneBeat[1-4]$/.test(event.key)&&event.pitchSemitones===0).length,initialBeatCount+1,
  'the next quarter-note boundary adds exactly one numbered stonebeat');
assert(sounds.some(event=>event.key==='stoneBeat2'&&event.volume===.54&&event.pitch===1),
  'the second beat uses the second original-pitch recording at the existing softer volume');

const scoreHeight=gate.scoreBoard.position.y; // The exterior score must remain pinned to its wall or pillar during door animation.
player.x=(gate.plate.x+1.2)*64;player.y=(gate.plate.z+1.2)*64;
assert.equal(Exterior.isPlayerSolvingMelody(),false,
  'the player stepping away releases protection immediately, even before the puzzle update');
Exterior.update(.01,area);
assert(!gate.scoreBoard.visible,'stepping off the pressure plate hides both glyphs and their glows');
assert.equal(Exterior.isPlayerSolvingMelody(),false,'stepping off releases the attack-readiness activity');
assert.equal([...Exterior.activeScoreMeshes(area,scene)].length,0,'an inactive plate adds no direct overlay work');
assert.equal(sounds.filter(event=>event.key==='stoneActivator').length,2,
  'releasing the exterior plate plays one more edge-triggered stone cue');
player.x=gate.plate.x*64;player.y=gate.plate.z*64;
Exterior.update(.01,area);
assert.equal(sounds.filter(event=>event.key==='stoneActivator').length,3,
  're-entering the exterior plate is a separate valid activation');
const song=gate.song;
// In the gap between repeats, sounding any note must visibly fail, not silently ignore the player.
Exterior.update(song.totalTicks*song.secondsPerTick+.10,area);
assert.equal(gate.session.snapshot().activeIndex,-1,'the repeated outdoor melody has a silent measure');
for(const handler of handlers.get('hobunji-kurraya-puzzle-note')||[])
  handler({detail:{area,noteIndex:wrong}});
assert(gate.flashRemaining>0&&gate.glyphs[0].material.color.hex===0xff6666,
  'a note sounded during the silent measure flashes the expected glyph red');
assert(gate.glyphGlows[0].material.opacity===.86,
  'red error feedback remains bright even during a rest while the white/yellow focus is eased');
player.x=(gate.plate.x+1.2)*64;player.y=(gate.plate.z+1.2)*64;
Exterior.update(.01,area);
player.x=gate.plate.x*64;player.y=gate.plate.z*64;
Exterior.update(.01,area); // Reset the clock for a fair complete performance.
let elapsed=0; // Musical clock advanced through the actual exterior controller's per-frame path.
for(const note of song.notes){
  const target=(note.startTick+.10)*song.secondsPerTick;
  while(elapsed<target-1e-8){
    const amount=Math.min(.04,target-elapsed);
    Exterior.update(amount,area);elapsed+=amount;
  }
  for(const handler of handlers.get('hobunji-kurraya-puzzle-note')||[])
    handler({detail:{area,noteIndex:note.index}});
}
assert(gate.solved,'the procedural one/two-measure outdoor score opens the gate');
assert.equal(Exterior.isPlayerSolvingMelody(),false,'solving the melody releases attack-readiness immediately');
assert(gate.glyphs.every((glyph,i)=>glyph.geometry===immutableInkGeometry[i]&&glyph.scale.x===1&&glyph.scale.y===1),
  'ink plane geometry and scale stay constant across every musical note, success and failure');
assert(gate.glyphOuterGlows.every((glow,i)=>glow.geometry===immutableHaloGeometry[i]&&glow.scale.x===1&&glow.scale.y===1),
  'outer halo geometry stays fixed while alpha changes the apparent glow radius');
assert.equal(opened,0,'the entire outdoor song must be played with an instrument the player opened themselves');
assert.equal(closed,0,'solving an outdoor melody must not dismiss a manually opened instrument');
assert(saved.get(mapId).tier>=1,'the outside difficulty tier persists with the cave signature');
player.x=(gate.entry.c+.5)*64;player.y=(gate.entry.r+.5)*64;
for(let i=0;i<30;i++)Exterior.update(.05,area);
assert(gate.rise>=.98,'the authored stone slab has completely risen');
assert.equal(sounds.filter(event=>event.key==='stoneMechanism').length,1,
  'the solved cave slab plays the large stone mechanism recording once, never every animation frame');
assert(!gate.scoreBoard?.visible,'the solved exterior score retires with the lifted slab');
assert.equal(gate.scoreBoard.position.y,scoreHeight,
  'the decal must not drift upward with the opening slab (the original floating-note regression)');
assert.equal(layoutTransition.target,'building','the normal world transition is enabled at the raised doorway');
assert.equal(copiedTransition.target,'building','cached scene transition follows the same gate state');
assert(!blocker.enabled(),'physical collision opens along with the recorded transition');
activeArea=mapId;Exterior.update(.01,mapId);
activeArea=area;player.onCliffBalcony=null;
Exterior.update(.01,area);
assert.equal(player.onCliffBalcony,gate.shelf.id,'returning from the cavern restores the correct balcony elevation');
assert.equal(player.climbSurfaceY,gate.shelf.y);
Exterior.clear(area);
assert.equal(gate.shelf.puzzleCavePortal,undefined,'a retired cave portal releases its mini-cliff reservation');
assert.equal(originalFacade.visible,true,'retiring a cliff door restores the original den facade visibility');
assert.equal(lateFacade.visible,true,'retiring a cliff door restores later loaded den facade meshes');
assert.equal(layoutTransition.target,'building','scene retirement restores original transition type');
assert.equal(layoutTransition.col,4,'scene retirement restores original cave entrance tile');
assert.equal(den.mouthAnchor.x,4,'scene retirement restores the original den mouth');
assert.equal(blockers.size,0,'scene retirement unregisters physical slab collision');
assert.equal(entranceRing.position.x,4.5,'scene retirement restores the cached entrance marker X');
assert.equal(entranceRing.position.y,.1,'scene retirement restores the cached entrance marker elevation');
assert.equal(entranceRing.position.z,10.5,'scene retirement restores the cached entrance marker Z');
assert.equal((handlers.get('hobunji-kurraya-puzzle-note')||new Set()).size,0,
  'scene retirement removes the actual live flute event listener');

// Generic Locale Editor wall binding uses the SAME generated cliff route nodes.
const route=network.routes.find(route=>route.nodes?.length);
const center=route.nodes[Math.floor(route.nodes.length/2)];
const marker={id:'surface1',kind:'surface_placeholder',key:'unknownCliffFace',
  x:center.x-1,z:center.z, y:center.z-.5,w:2,h:1,visual:{renderer:'unknown_wall_plane'}};
const furniture={id:'fixture1',key:'cliffDoor',kind:'furniture',wallMountId:'surface1',
  visual:{mountHeightFraction:.5,mountOffsetY:.15},rot:0};
const face=context.LocaleCliffWallMounts.resolveFace(network,marker,furniture);
assert(face&&Number.isFinite(face.y),'unknown wall placeholder resolves to a real cliff-face node');
assert(Number.isFinite(face.rotation),'wall furniture faces out along the resolved cliff normal');
const wallScene=new Group();
const result=context.LocaleCliffWallMounts.mount(area,network,wallScene,
  [{objects:[marker,furniture]}]);
assert.equal(result.failed,0);
assert.equal(result.count,1,'world locates the explicitly associated wall fixture');
context.LocaleCliffWallMounts.clear(area);

// An exposed vertical cliff is now a legal inscription surface. A snowy cap or
// irregular carved cavern mesh must never be accepted as its replacement.
class FaceVector {
  constructor(x=0,y=0,z=0){this.x=x;this.y=y;this.z=z;}
  clone(){return new FaceVector(this.x,this.y,this.z);}
  transformDirection(){return this;}
  sub(o){this.x-=o.x;this.y-=o.y;this.z-=o.z;return this;}
  add(o){this.x+=o.x;this.y+=o.y;this.z+=o.z;return this;}
  multiplyScalar(n){this.x*=n;this.y*=n;this.z*=n;return this;}
  length(){return Math.hypot(this.x,this.y,this.z);}
  normalize(){return this.multiplyScalar(1/(this.length()||1));}
  distanceTo(o){return Math.hypot(this.x-o.x,this.y-o.y,this.z-o.z);}
}
const cliffPoint=new FaceVector(selected.plate.x+selected.tangent.x*1.4,
  selected.shelf.y+1.4,selected.plate.z+selected.tangent.z*1.4);
const faceNormal=new FaceVector(selected.plate.x-cliffPoint.x,0,selected.plate.z-cliffPoint.z).normalize();
const caveRock=new Mesh(new Geometry(),new Material({color:0x666666}));
caveRock.name='irregular-carved-cave';caveRock.userData.melodyScoreSurface='caveWall';
const snowCap=new Mesh(new Geometry(),new Material({color:0xeeeeee}));
snowCap.name='cliff-cap-snow';snowCap.userData.cliffGenerated=true;
const cliffRock=new Mesh(new Geometry(),new Material({color:0x777777}));
cliffRock.name='exposed-vertical-cliff';cliffRock.userData.cliffGenerated=true;
THREE.Vector3=FaceVector;
THREE.Raycaster=class {
  constructor(){this.far=6;this.origin=null;this.direction=null;}
  set(origin,direction){this.origin=origin.clone();this.direction=direction.clone();}
  intersectObjects(meshes){
    return meshes.map(object=>({
      object,face:{normal:faceNormal.clone(),materialIndex:object===snowCap?0:1},
      point:this.far>=5.9?cliffPoint.clone()
        :this.origin.clone().add(this.direction.clone().multiplyScalar(this.far-.20)),
    })); // A coherent face at every score corner; cap material 0 must still be rejected.
  }
};
const cliffScene=new Group();
cliffScene.add(caveRock);cliffScene.add(snowCap);
// Revisit the already solved music cave first: persistence must open the door
// without creating a second music session or asking for its notes again.
const [restoredGate]=Exterior.mount(area,network,cliffScene,[profile]);
await Promise.resolve();await Promise.resolve();
assert(restoredGate.solved&&restoredGate.rise===1,
  're-entering a solved exterior song cave restores its fully raised stone slab');
assert.equal(restoredGate.session,undefined,
  'solved exterior cave entrances no longer build a redundant music session');
assert.equal(restoredGate.scoreSurface,null,
  'solved cave entrances do not require the player to reconstruct music score pillars');
player.onCliffBalcony=restoredGate.shelf.id;
player.x=(restoredGate.entry.c+.5)*64;
player.y=(restoredGate.entry.r+.5)*64;
Exterior.update(.01,area);
assert.equal(layoutTransition.target,'building',
  'the restored open cave door becomes usable without replaying the exterior music puzzle');
Exterior.clear(area);

// The cliff inscription tests intentionally require an *unsolved* music cave.
// A solved gate correctly omits music/glyph construction, so give this visual
// geometry fixture its own fresh save state instead of reusing the solved one.
saved.delete(mapId);
let [withoutCliff]=Exterior.mount(area,network,cliffScene,[profile]);
await Promise.resolve();await Promise.resolve();
assert(withoutCliff.requiresSong&&!withoutCliff.solved,
  'the note-placement fixture must actually mount an unsolved music challenge');
assert.equal(withoutCliff.scoreSurface?.kind,'pillarPair',
  'snow caps and carved cave walls may not displace deliberately built notation pillars');
Exterior.clear(area);
cliffScene.add(cliffRock);
let [withCliff]=Exterior.mount(area,network,cliffScene,[profile]);
await Promise.resolve();await Promise.resolve();
assert.equal(withCliff.scoreSurface?.kind,'cliffWall',
  'a genuine exposed vertical cliff face should now host exterior melody notation');
assert.equal(withCliff.scoreSurface?.surface,'exposed-vertical-cliff',
  'the selected surface is the validated rock face, never the snow cap or carved cavern');
assert.equal(withCliff.scoreStone,undefined,
  'a validated exterior cliff should not add redundant freestanding notation pillars');
assert.equal(withCliff.glyphs.length,withCliff.song.notes.length,
  'the cliff inscription still shows every timed melody note');
assert.equal(withCliff.glyphs[0].position.x,
  (0-(Math.min(6,withCliff.song.notes.length)-1)/2)*.23,
  'cliffside notation uses the compact wall-width musical row layout');
assert(withCliff.glyphGlows.every(glow=>glow.material.map),
  'cliffside notes retain the alpha-only luminous glyph materials');
Exterior.clear(area);
console.log('Puzzle Cave exterior: whitelisted vertical cliffs, excluded cave/snow, symmetrical fallback pillars, timed glow, gate and elevation PASS.');
}
verifyExteriorScene().catch(error=>{console.error(error);process.exitCode=1;});
