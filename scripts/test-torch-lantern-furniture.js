'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm'); // Exercises the actual sprite renderer without a browser/WebGL context.
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const lamp = JSON.parse(read('docs/config/furniture-authored/standingLamp.json'));
const torch = JSON.parse(read('docs/config/furniture-authored/wallTorch.json'));
const candleTable = JSON.parse(read('docs/config/furniture-authored/candleTable.json'));
const sourceLamp = JSON.parse(read('docs/assets/models/furniture/data/standing_lamp_bronze.json'));
const lampParts = new Map(lamp.parts.map(part => [part.id, part]));
const torchParts = new Map(torch.parts.map(part => [part.id, part]));
assert.equal(lamp.key, 'standingLamp', 'legacy furniture key remains stable for saves and toggle-light behavior');
assert.ok(lampParts.has('lantern_table_top'), 'replacement has a table top');
assert.ok(lampParts.has('lantern_table_leg_4'), 'replacement has four table legs');
assert.ok(lampParts.has('lantern_glass'), 'table carries amber lantern glass');
assert.ok(lampParts.has('lantern_top_hood'), 'lantern has a bronze hood');
assert.equal(lampParts.get('lantern_glass').surfaceOpacity, .62, 'lantern glass remains translucent');
const tableTop = lampParts.get('lantern_table_top').transform; // Table geometry must not shrink with its accessory.
assert.equal(tableTop.y, .62, 'lantern table remains at its existing authored height');
assert.equal(tableTop.sy, .09, 'lantern tabletop thickness stays unchanged');
const lanternParts = lamp.parts.filter(part => !part.name.startsWith('Lantern Table ')); // Accessory bounding dimensions, including the candle/flame.
const baseBottom = lampParts.get('lantern_base').transform.y - lampParts.get('lantern_base').transform.sy / 2;
const lanternTop = Math.max(...lanternParts.map(part => part.transform.y + part.transform.sy / 2));
const lanternWidth = Math.max(...lanternParts.map(part => Math.abs(part.transform.x) + part.transform.sx / 2)) * 2;
const saucerWidth = candleTable.parts.find(part => part.name === 'Candle Table Disc').transform.sx;
assert.ok(lanternTop - baseBottom >= .28 && lanternTop - baseBottom <= .32, 'mini-lantern height remains close to candle plus flame');
assert.ok(lanternWidth >= saucerWidth && lanternWidth <= saucerWidth * 1.2, 'lantern width stays just above candle saucer');
const glass = lampParts.get('lantern_glass').transform; // Glass must enclose both the wax and the permanent flame.
const candle = lampParts.get('lantern_candle')?.transform;
const flame = lampParts.get('lantern_flame')?.transform;
assert.ok(candle && flame, 'lantern physically contains wax and a flame');
assert.ok(candle.y - candle.sy / 2 >= glass.y - glass.sy / 2 - .01, 'wax begins inside the glass');
assert.ok(flame.y - flame.sy / 2 >= candle.y + candle.sy / 2 - .005, 'flame sits on the wax');
assert.ok(flame.y + flame.sy / 2 < glass.y + glass.sy / 2, 'flame fits inside the lantern glass');
assert.equal(lampParts.get('lantern_flame').materialLighting, 'unlit', 'flame remains visible even when no particle tick is active');
const emitter = lamp.particleEmitters.find(part => part.id === 'lantern_candle_fire'); // Particle anchoring follows the wax after height adjustments.
assert.equal(emitter?.attachedPartId, 'lantern_candle', 'ambient flame stays parented to the candle');
assert.equal(emitter?.type, 'fire', 'existing ambient fire effect powers the lantern');
assert.ok(read('docs/js/interior-fire-floor-runtime.js').includes("'candleTable', 'candleCluster', 'standingLamp', 'hearth'"), 'lantern and cluster both share the existing furniture fire scheduler');
assert.ok(!lamp.parts.some(part => /lampshade|fabric shade/i.test(part.name)), 'old lampshade parts are gone');
assert.equal(sourceLamp.lightSource.enabled, true, 'existing toggle-light and furniture-light metadata is retained');
assert.deepEqual([...torchParts.keys()], ['wall_torch_plate','wall_torch_arm','wall_torch_rest'],
  'wall torch JSON has only the mounting perch, never the old geometry torch and fake flames');
assert.equal(torchParts.get('wall_torch_arm').transform.z,.145,'arm reaches the painted handle');
assert.equal(torchParts.get('wall_torch_rest').transform.z,.34,'30° socket sits along the torch centerline');
assert.equal(torchParts.get('wall_torch_rest').transform.rx,30,'authored socket pitches 30° outward to match the PNG');
const socket=torchParts.get('wall_torch_rest').transform; // Center of the actual tilted 3D socket relative to the sprite grip.
assert.deepEqual([socket.x,socket.y,socket.z],[0,.865,.34], 'socket centroid remains unchanged');
const authoredTorchSource=read('docs/js/authored-furniture-runtime.js'); // Validate the art bridge for rendered authored furniture.
const fallbackTorchSource=read('docs/js/wall-ornament-placement.js'); // JSON-cold fallback must match the authored version.
const houseTorchSource=read('docs/js/house-wall-fixtures.js'); // Older house fixtures must not use cubes.
assert.ok(authoredTorchSource.includes("new URL('../assets/toolsprites/torch_wall.png'"),
  'wall torch uses the offline off-white copy of the handheld tool PNG in the game and editors');
assert.ok(authoredTorchSource.includes('png.rotation.z = Math.PI'),
  'PNG -Y business end is rotated to world up');
assert.ok(authoredTorchSource.includes("data.key === 'wallTorch') attachWallTorchSprite(group, THREE)"),
  'authored furniture builds the sprite onto the perch');
assert.ok(fallbackTorchSource.includes('AuthoredFurniture?.attachWallTorchSprite?.(group, THREE)'),
  'procedural fallback uses the same cached texture renderer');
assert.ok(houseTorchSource.includes('AuthoredFurniture?.attachWallTorchSprite?.(mount,THREE,spriteOptions)'),
  'house fixtures use the shared sprite where available');
assert.ok(houseTorchSource.includes('art.rotation.z=Math.PI'),
  'isolated house editor fallback flips the sprite too');
assert.ok(fallbackTorchSource.includes("rx: 30, ry: 0, rz: 0"),
  'procedural wall socket uses the same thirty-degree X-axis tilt');
assert.ok(houseTorchSource.includes('handleRest.rotation.x=Math.PI/6'),
  'house wall support surface rotates to align with the handheld torch');
assert.ok(houseTorchSource.includes('tilt.rotation.x=Math.PI/6'),
  'isolated house editor art tilts outward too');
assert.ok(houseTorchSource.includes('spriteWidth=spriteHeight*(.26/.70)'),
  'isolated house editor keeps exactly the same torch sprite width/height ratio');
assert.ok(houseTorchSource.includes('art.position.set(-.0416*(h/.72),.0261627907*(h/.72),0)'),
  'isolated house editor places the handle at the same scaled local grip offset');
assert.ok(houseTorchSource.includes('position:[0,-h*.40,.21]') && houseTorchSource.includes('tilt.position.set(0,-h*.40,.21)'),
  'both house paths put the grip pivot at the existing socket centroid');
assert.ok(houseTorchSource.includes("new URL('../assets/toolsprites/torch_wall.png'"), 'standalone house editor uses the same baked wick art');
assert.ok(!fallbackTorchSource.includes("id: 'wall_torch_shaft'"),
  'procedural fallback never recreates the unwanted cylinder shaft');
assert.equal(torch.wallOrnament.attachmentSurfaceId, 'wall_torch_plate:surface:4', 'wall attachment contract remains stable');
assert.ok(torch.recognizedSurfaces[0].bounds.maxU > torch.recognizedSurfaces[0].bounds.minU, 'mounting surface bounds remain valid');
const procedural = read('docs/js/procedural-furniture.js');
const fallback = procedural.match(/CATALOG\.standingLamp = \[[\s\S]*?\n  \];/)?.[0] || '';
assert.ok(fallback.includes("box(0, .62, 0") && fallback.includes("cyl(0, .869, 0"), 'procedural fallback uses the miniature authored lantern');
assert.ok(fallback.includes("cyl(0, .748, 0") && fallback.includes("cyl(0, .814, 0"), 'fallback already contains the inner candle and flame');
assert.ok(!fallback.includes('roundLeg(0, 0, 1.3'), 'old standing lamp fallback is removed');
assert.match(read('docs/tools/map-editor/index.html'), /standingLamp:\{icon:'🏮',label:'Lantern Table'/, 'Map Editor labels the legacy key Lantern Table');
assert.match(read('docs/tools/building-interior-author/index.html'), /key:'standingLampFurniture',\s+label:'Lantern Table',\s+modelFile:null/, 'interior author previews the authored/procedural Lantern Table');
assert.ok(!read('docs/tools/locale-editor/locale-preview3d.js').includes("standingLamp: 'furniture/standing_lamp_bronze.glb'"), 'locale preview no longer loads the old lampshade GLB');
assert.match(read('docs/index.html'), /procedural-furniture\.js\?v=[A-Za-z0-9_-]+/, 'game procedural furniture loader has a cache-bust token');
console.log('Torch and Lantern Table furniture regressions passed.');


const loadedTorchTextures=[]; // Verifies that separate wall torches reuse one GPU texture.
const registeredTorchLights=[]; // Verifies exactly one renderer light per wall torch.
class TorchNode {
  constructor() {
    this.children=[]; this.userData={}; this.name='';
    this.position={ set(...xyz){ this.xyz=xyz; } };
    this.rotation={}; this.scale={ setScalar(value){ this.value=value; } };
    this.listeners=new Map(); // Test the real Three.js 'added' event used to distinguish live furniture from temporary upgrade groups.
  }
  add(node) { this.children.push(node); node.parent=this; for(const callback of node.listeners.get('added')||[]) callback({type:'added'}); }
  addEventListener(type,callback) { if(!this.listeners.has(type)) this.listeners.set(type,[]); this.listeners.get(type).push(callback); }
  getObjectByName(name) { return this.children.find(child=>child.name===name)||null; }
}
class TorchMesh extends TorchNode {
  constructor(geometry,material) { super();this.geometry=geometry;this.material=material; }
}
const fakeThree={
  Group:TorchNode,Mesh:TorchMesh,Sprite:TorchMesh,PointLight:TorchNode,
  Matrix4:class {},Vector3:class {},Quaternion:class {},
  TextureLoader:class { load(url){const texture={url};loadedTorchTextures.push(texture);return texture;} },
  PlaneGeometry:class { constructor(width,height){this.width=width;this.height=height;} },
  MeshBasicMaterial:class { constructor(args){Object.assign(this,args);} },
  DoubleSide:2,NearestFilter:1003,SRGBColorSpace:'srgb'
}; // Only the Three entry points needed by the static torch artwork.
const fireRegistrations=[]; // Temporary authored upgrade groups must not create invisible emitters.
const artWindow={THREE:fakeThree,
  FurnitureLightRegistry:{register(light){registeredTorchLights.push(light);}},
  InteriorFireFloorRuntime:{onAuthoredFurnitureReady(group,data,key){fireRegistrations.push({group,key});}}};
vm.runInNewContext(authoredTorchSource,{window:artWindow,THREE:fakeThree}, {filename:'authored-furniture-runtime.js'});
const firstMount=new TorchNode(),secondMount=new TorchNode(); // Independent furniture roots must not share mutable transforms.
const sprite1=artWindow.AuthoredFurniture.attachWallTorchSprite(firstMount,fakeThree);
const sprite2=artWindow.AuthoredFurniture.attachWallTorchSprite(secondMount,fakeThree);
assert.ok(sprite1&&sprite2,'wall torches assemble with the real runtime helper');
assert.notEqual(sprite1,sprite2,'each placed torch has its own support-relative transform');
assert.equal(loadedTorchTextures.length,1,'all mounted sprites share the same precolored handheld PNG');
assert.equal(loadedTorchTextures[0].url,'assets/toolsprites/torch_wall.png','wall fixtures never display the purple marker source');
const paintedSprite=sprite1.children.find(child=>child.name==='wall_torch_actual_handheld_png');
assert.ok(paintedSprite,'one handheld torch PNG plane is attached to the perch');
assert.equal(paintedSprite.rotation.z,Math.PI,'painted down points up in world space');
assert.equal(sprite1.rotation.x,Math.PI/6,'torch leans exactly thirty degrees toward the room');
assert.equal(paintedSprite.geometry.width,.26,'wall sprite maintains the intended narrow handheld proportions');
assert.equal(paintedSprite.geometry.height,.70,'wall sprite maintains the original elongated torch aspect');
// Independently project the committed held-tool grip onto the wall PNG, then apply its PI flip.
const gripWindow={RuntimeFrameScheduler:{register(){}}}; // Load the actual committed grip table without scheduling rendering.
vm.runInNewContext(read('docs/js/hand-tool-grips.js'),{window:gripWindow},{filename:'hand-tool-grips.js'});
const handGrip=gripWindow.HobunjiHandToolGrips.authoredPrimaryGripForTool('torch','melee').position; // Fail if future grip edits make the static wall artwork stale.
const heldWidth=.5,heldHeight=.5*1204/450; // Source plane size from belt-stow-torch-display.js.
const gx=-handGrip.x/heldWidth*paintedSprite.geometry.width;
const gy=handGrip.z/heldHeight*paintedSprite.geometry.height;
const [px,py,pz]=paintedSprite.position.xyz;
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,`${a} != ${b}`);
close(px+gx,0);close(py+gy,0);close(pz,0);
assert.deepEqual(Array.from(sprite1.position.xyz),[socket.x,socket.y,socket.z], 'actual grip, not the PNG edge, is centered in the socket');
const canonicalFlameAnchor=sprite1.children.find(child=>child.name==='wall_torch_campfire_flame_anchor'); // Real campfire particles, not a painted glow sprite, now occupy the torch tip.
assert.ok(canonicalFlameAnchor,'wall torch exposes a tilted campfire-emitter attachment point');
const wickUV=[.4698016858051974,.8473299783551307]; // Opaque original purple-mask pixel centroid, baked from the source PNG.
close(canonicalFlameAnchor.position.xyz[0],px+(.5-wickUV[0])*.26);
close(canonicalFlameAnchor.position.xyz[1],py+(wickUV[1]-.5)*.70);
assert.equal(firstMount.userData.wallTorchFireAnchor,canonicalFlameAnchor,'ambient furniture VFX resolves the same tip anchor as the authored sprite');
assert.ok(!sprite1.children.some(child=>child.name==='wall_torch_flame_sprite'),'obsolete gradient-flame sprite is not rendered');
assert.ok(!authoredTorchSource.includes('new Three.SpriteMaterial('),'wall torches do not synthesize a second flame renderer');

assert.equal(registeredTorchLights.length,2,'one light source per mounted torch, not per primitive flame');
assert.equal(artWindow.AuthoredFurniture.attachWallTorchSprite(firstMount,fakeThree),sprite1,
  'repeated attachments never duplicate the torch or its light');
assert.equal(registeredTorchLights.length,2,'reattachment does not register duplicate lights');
assert.equal(fireRegistrations.length,0,'an unattached authored furniture build must not register an orphan fire');
const liveScene=new TorchNode(); // Mounting an actual fixture is the first moment it owns ambient fire.
liveScene.add(firstMount);
assert.equal(fireRegistrations.length,1,'mounting a live torch registers exactly one shared campfire effect');
assert.equal(fireRegistrations[0].group,firstMount,'the live host, not its sprite pivot, owns the fire');
assert.equal(fireRegistrations[0].key,'wallTorch','the canonical wall-torch furniture key reaches the ambient owner');
assert.equal(secondMount.parent,undefined,'temporary authored replacement remains detached');
assert.equal(fireRegistrations.length,1,'detached authored replacement never creates a second orphan emitter');

// Compare the baked wall art against the original source, not a screenshot or file-name assertion.
const zlib=require('node:zlib');
function readRgbaPng(file) {
  const bytes=fs.readFileSync(path.join(root,file)); // Original and wall-only texture are ordinary RGBA PNGs.
  const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
  assert.equal(bytes[24],8);assert.equal(bytes[25],6);assert.equal(bytes[28],0);
  const blocks=[];
  for(let p=8;p<bytes.length;){const length=bytes.readUInt32BE(p);if(bytes.toString('ascii',p+4,p+8)==='IDAT')blocks.push(bytes.subarray(p+8,p+8+length));p+=12+length;}
  const filtered=zlib.inflateSync(Buffer.concat(blocks)),stride=width*4,rgba=Buffer.alloc(stride*height);
  assert.equal(filtered.length,(stride+1)*height);
  for(let y=0;y<height;y++)for(let x=0;x<stride;x++){
    const i=y*stride+x,l=x>=4?rgba[i-4]:0,u=y?rgba[i-stride]:0,ul=y&&x>=4?rgba[i-stride-4]:0;
    const mode=filtered[y*(stride+1)],p=l+u-ul,pa=Math.abs(p-l),pb=Math.abs(p-u),pc=Math.abs(p-ul);
    assert.ok(mode<=4);
    rgba[i]=filtered[y*(stride+1)+1+x]+(mode===0?0:mode===1?l:mode===2?u:mode===3?((l+u)>>1):pa<=pb&&pa<=pc?l:pb<=pc?u:ul);
  }
  return {width,height,rgba};
}
const rawTorch=readRgbaPng('docs/assets/toolsprites/torch.png');
const wallArt=readRgbaPng('docs/assets/toolsprites/torch_wall.png');
assert.equal(wallArt.width,rawTorch.width);assert.equal(wallArt.height,rawTorch.height);
let changed=0,opaqueMarkers=0,sumX=0,sumY=0; // Independently check the baked tint and the emitter placement using the held recipe.
for(let i=0;i<rawTorch.rgba.length;i+=4){
  const [r,g,b,a]=rawTorch.rgba.subarray(i,i+4),max=Math.max(r,g,b),min=Math.min(r,g,b),delta=max-min;
  const hue=delta?((60*(max===r?(g-b)/delta:max===g?(b-r)/delta+2:(r-g)/delta+4)+360)%360):0;
  const isFuel=a>=4&&max>0&&delta/max>=.42&&Math.abs(hue-(4+127/255)*60)<=15;
  const shade=Math.max(.24,Math.min(1.08,max/179));
  const expected=isFuel?[231,221,201].map(c=>Math.round(c*shade)):[r,g,b];
  for(let c=0;c<3;c++)assert.equal(wallArt.rgba[i+c],expected[c]);
  assert.equal(wallArt.rgba[i+3],a);
  if(isFuel){changed++;if(a>=128){opaqueMarkers++;sumX+=(i/4)%rawTorch.width;sumY+=Math.floor((i/4)/rawTorch.width);}}
}
assert.ok(changed>0,'wall art contains the off-white marker tint');
close((sumX/opaqueMarkers+.5)/rawTorch.width,wickUV[0]);
close((sumY/opaqueMarkers+.5)/rawTorch.height,wickUV[1]);
console.log('Baked wall torch art, grip and flame-anchor regressions passed.');
