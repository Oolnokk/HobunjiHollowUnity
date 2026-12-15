#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict'); // Used for fail-fast source-contract assertions.
const fs = require('node:fs'); // Used to inspect the live fog, player-layering and depth-occluder sources.
const path = require('node:path'); // Used to resolve repository-relative paths portably.

const root = path.resolve(__dirname, '..'); // Repository root used for every source-file lookup below.
const housePieces = fs.readFileSync(path.join(root, 'docs/js/house-pieces.js'), 'utf8'); // Confirms the retired overlay stays out and the avatar depth helper loads.
const cloudFog = fs.readFileSync(path.join(root, 'docs/js/cloud-forest-fog.js'), 'utf8'); // Confirms native mist remains an ordinary depth-tested transparent draw.
const avatarDepth = fs.readFileSync(path.join(root, 'docs/js/cloud-forest-avatar-depth-occluder.js'), 'utf8'); // Guards the colorless player/pet depth copies that precede the mist.
const game = fs.readFileSync(path.join(root, 'docs/game.js'), 'utf8'); // Attachment state is supplied by gameplay.
const heldCompositor = fs.readFileSync(path.join(root, 'docs/js/held-object-render-order.js'), 'utf8'); // Shared renderer controls shoulder-pet depth and layering.

assert.doesNotMatch(
  housePieces,
  /\['CloudForestMistSoftDepth', 'cloud-forest-mist-soft-depth\.js/,
  'Cloud Forest mist must not load the retired post-composite soft-depth renderer',
);
assert.match(
  housePieces,
  /\['CloudForestAvatarDepthOccluder', 'cloud-forest-avatar-depth-occluder\.js\?v=[A-Za-z0-9_.-]+'\]/,
  'Cloud Forest runtime must load the attached-avatar depth occluder before rendering mist',
);
assert.match(
  housePieces,
  /\['OutlineRenderPerformance', 'outline-render-performance\.js\?v=[A-Za-z0-9_.-]+'\]/,
  'fog repair must not remove the ordinary outline renderer',
);
assert.match(
  cloudFog,
  /transparent: true,[\s\S]{0,180}depthWrite: false,[\s\S]{0,80}depthTest: true/,
  'native Cloud Forest mist stays transparent and uses the ordinary scene depth buffer',
);
assert.match(
  cloudFog,
  /mesh\.renderOrder = 890 \+ index/,
  'native mist cylinders retain render orders 890-892',
);

assert.match(game, /HeldObjectRenderOrder\?\.setShoulderPetLayering\?\.\(/,
  'gameplay forwards the live shoulder pet to the shared compositor');
assert.match(heldCompositor, /setShoulderPartDepthWrite\(state\.frontMaterial, false\);/,
  'active shoulder pets keep player front portrait depth-write-free');
assert.match(heldCompositor, /setShoulderPartDepthWrite\(state\.backMaterial, false\);/,
  'active shoulder pets keep player back portrait depth-write-free');
assert.match(heldCompositor, /setShoulderPartDepthWrite\(mesh\.material, false\);/,
  'both live pet faces share the depth-write-free owner portrait stack');
assert.doesNotMatch(heldCompositor, /const writesDepth = mode === 'world-depth'/,
  'legacy depth-write override is retired; world mist is still handled by its own depth helper');

assert.match(avatarDepth, /const DEPTH_RENDER_ORDER = 889/,
  'attached-avatar depth helpers must render immediately before mist 890-892');
assert.match(avatarDepth, /material\.transparent = true/,
  'depth helpers stay in the transparent render queue so renderOrder 889 is authoritative');
assert.match(avatarDepth, /material\.colorWrite = false/,
  'depth helpers must not alter visible player/pet color ordering');
assert.match(avatarDepth, /material\.depthWrite = true/,
  'depth helpers write the missing cutout silhouette depth');
assert.match(avatarDepth, /material\.depthTest = true/,
  'depth helpers still respect nearer world geometry');
assert.match(avatarDepth, /originals\.some\(material => material\.depthWrite === false\)/,
  'extra depth draws run only while another layering mode intentionally disabled normal depth writes');
assert.match(avatarDepth, /window\.Combat\?\.deps\?\.companionObjects/,
  'depth helper resolves the same live companion collection already exposed to avatar runtime code');
assert.match(avatarDepth, /syncRecord\('shoulder_pet_front', pet\?\.avatarRef\?\.frontPlane \|\| null\);/,
  'active shoulder-pet front art participates in mist occlusion');
assert.match(avatarDepth, /syncRecord\('shoulder_pet_back', pet\?\.avatarRef\?\.backPlane \|\| null\);/,
  'active shoulder-pet back art participates in mist occlusion');
assert.match(avatarDepth, /activeScene !== lastMistSearchScene/,
  'mist-group discovery is scene-change-scoped rather than a permanent per-frame traversal');
assert.match(avatarDepth, /const result = priorUpdate\.call\(this, dt\);[\s\S]{0,140}sync\(\);/,
  'depth helpers synchronize from the existing CloudForestFog update immediately before scene rendering');
assert.doesNotMatch(avatarDepth, /requestAnimationFrame\s*\(/,
  'fog repair must not add an independent per-frame polling loop');
assert.match(avatarDepth, /DEPTH_OCCLUDER_MIN_ALPHA_TEST\s*=\s*0\.5/,
  'depth occluders must raise the portrait materials\' permissive 0.001 alphaTest, or faint edge/glow pixels cut a hole in the mist well past the visible silhouette');
assert.match(avatarDepth, /depth\.alphaTest = Math\.max\(Number\(original\.alphaTest\)[\s\S]{0,20}DEPTH_OCCLUDER_MIN_ALPHA_TEST\)/,
  'depth occluder alphaTest must be raised, never simply copied from the visible material');

console.log('Cloud Forest fog depth regression checks passed.');


// Run the real mist helper with ordinary depth still enabled before a
// render-scoped pair. No duplicate base records; auxiliary helpers disappear
// when the pair is removed, and hidden material groups remain hidden.
{
  let id=0;
  class Node {
    constructor(name=''){this.name=name;this.id=++id;this.children=[];this.userData={};this.visible=true;this.layers={mask:1};}
    add(n){n.parent=this;this.children.push(n);}
    remove(n){this.children=this.children.filter(x=>x!==n);n.parent=null;}
    traverse(fn){fn(this);for(const child of this.children)child.traverse(fn);}
  }
  const makeMat=()=>({name:'npc_avatar_front_material',depthWrite:true,alphaTest:.35,side:0,visible:true,map:{},
    clone(){return {...this,dispose(){}};}});
  class Mesh extends Node{
    constructor(geometry,material){super();this.isMesh=true;this.geometry=geometry;this.material=material;}
  }
  const mesh=name=>{const m=new Mesh({},makeMat());m.name=name;return m;};
  const scene=new Node('scene');scene.isScene=true;
  const mist=new Node('cloud_forest_mist_cylinders');scene.add(mist);
  const owner=new Node('player');scene.add(owner);
  const portrait=mesh('player_avatar');owner.add(portrait);
  const petRoot=new Node('pet');scene.add(petRoot);
  const front=mesh('pet_front'),back=mesh('pet_back'),split=mesh('pet_split');for(const p of [front,back,split])petRoot.add(p);
  const hat=mesh('hat_overflow_front_plane');owner.add(hat);
  const companion={health:1,stableRole:'shoulderPet',avatarRef:{group:petRoot,frontPlane:front,backPlane:back}};
  let pair=[portrait,front,back,split,hat];
  const win={THREE:{Mesh,NoBlending:0},addEventListener(){},
    GridTileAccessors:{getActiveScene:()=>scene},
    PlayerBodyTransformComposer:{getPlayerMesh:()=>owner},
    Combat:{deps:{companionObjects:[companion]}},
    HeldObjectRenderOrder:{pairedShoulderDepthSources:s=>s===scene?pair:[]}};
  new Function('window','document',avatarDepth)(win,{readyState:'loading'});
  const api=win.CloudForestAvatarDepthOccluder;
  api.sync();
  const first=api.snapshot().records;
  assert.equal(Object.keys(first).length,5,'one helper for each distinct paired source');
  for(const rec of Object.values(first)){assert.equal(rec.helperVisible,true);assert.equal(rec.sourceDepthWrite[0],true);}
  assert.equal(front.children.length,1,'no duplicate pet front helper');
  assert.equal(front.children[0].material.depthWrite,true);
  front.layers.mask=1|(1<<4);api.sync();
  assert.equal(front.children[0].layers.mask,1,'mist helper does not duplicate the later PNG outline depth pass');
  front.material.opacity=0;api.sync();
  assert.equal(api.snapshot().records.shoulder_pet_front.helperVisible,false,'fully faded source does not punch a hole in mist');
  front.material.opacity=1;api.sync();
  assert.equal(api.snapshot().records.shoulder_pet_front.helperVisible,true);
  portrait.material.visible=false;api.sync();
  assert.equal(portrait.children[0].material.visible,false,'hidden source material cannot be revived by depth helper');
  pair=[];api.sync();
  assert.equal(split.children.length,0,'detached split helper disposed');
  assert.equal(hat.children.length,0,'detached overflow helper disposed');
  assert.equal(api.snapshot().records.shoulder_pet_front.helperVisible,false,'ordinary depth needs no paired helper');
}
console.log('render-scoped shoulder mist preflight and auxiliary lifecycle passed');
