'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('docs/js/particle-compositor.js','utf8');
const anatomySource=fs.readFileSync('docs/js/particle-anatomy.js','utf8');
(function exercise(load,assert) {
  // Three-like lifecycle fixture: no browser or WebGL is required for the fast suite.
  // Real shader compilation and device rendering remain separate acceptance tests.
  let disposal=0,instanceDisposals=0,borrowedDisposed=0,registered=0,enabled=false,frame,probe;
  class Vector {
    constructor(x=0,y=0,z=0){this.set(x,y,z);}
    set(x,y,z){this.x=x;this.y=y;this.z=z;return this;}
    copy(v){return this.set(v.x,v.y,v.z);}
    setScalar(v){return this.set(v,v,v);}
    applyQuaternion(){return this;}
    sub(v){return this.set(this.x-v.x,this.y-v.y,this.z-v.z);}
    multiplyScalar(k){return this.set(this.x*k,this.y*k,this.z*k);}
    length(){return Math.hypot(this.x,this.y,this.z);}
    addScaledVector(v,k){return this.set(this.x+v.x*k,this.y+v.y*k,this.z+v.z*k);}
    add(v){return this.addScaledVector(v,1);}
  }
  class Quaternion {setFromEuler(){return this;}copy(){return this;}invert(){return this;}}
  class Euler extends Vector {}
  class Group {
    constructor(){this.children=[];this.userData={};this.position=new Vector();this.rotation=new Euler();this.scale=new Vector(1,1,1);this.quaternion=new Quaternion();this.parent=null;this.visible=true;this.matrix={};}
    add(o){o.parent?.remove(o);this.children.push(o);o.parent=this;}
    remove(o){this.children=this.children.filter(c=>c!==o);if(o.parent===this)o.parent=null;}
    getWorldPosition(out){out.copy(this.position);for(let p=this.parent;p;p=p.parent){out.x+=p.position.x;out.y+=p.position.y;out.z+=p.position.z;}return out;}
    worldToLocal(out){for(let p=this;p;p=p.parent){out.x-=p.position.x;out.y-=p.position.y;out.z-=p.position.z;}return out;}
    updateMatrix(){this.matrix={x:this.position.x,y:this.position.y,z:this.position.z,size:this.scale.x};}
    updateMatrixWorld(){}
    rotateZ(){}
  }
  class Scene extends Group{constructor(){super();this.isScene=true;}}
  class Geometry{constructor(){this.attributes={};}clone(){return new Geometry();}setAttribute(k,v){this.attributes[k]=v;}dispose(){disposal++;}}
  class Material{constructor(opts){Object.assign(this,opts);this.color=new Color(opts.color);this.onBeforeCompile=()=>{};}dispose(){disposal++;}}
  class Attribute{constructor(values,itemSize){this.array=values;this.itemSize=itemSize;this.updateRange={count:-1};}setX(i,v){this.array[i]=v;}setUsage(){return this;}}
  class Mesh extends Group{constructor(g,m,c){super();this.geometry=g;this.material=m;this.limit=c;this.instanceMatrix=new Attribute([],16);this.matrices=[];}setMatrixAt(i,m){assert.ok(i<this.limit);this.matrices[i]={...m};}setColorAt(i,c){this.instanceColor=this.instanceColor||new Attribute(new Float32Array(this.count*3));assert.ok(i*3+2<this.instanceColor.array.length,'r128 lazy instanceColor must not allocate against zero visible count');this.instanceColor[i]=c.value;}dispose(){instanceDisposals++;}}
  class NativeSprite extends Group{constructor(m){super();this.material=m;}}
  class NativeMesh extends Group{constructor(g,m){super();this.geometry=g;this.material=m;}}
  class Color{constructor(v){this.value=v;}copy(c){this.value=c.value;return this;}lerp(){return this;}}
  const borrowed={image:{width:64,height:64},dispose(){borrowedDisposed++;}}; // Enchantment cache, deliberately not owned by the composition.
  const T={Group,Scene,Object3D:Group,Sprite:NativeSprite,Mesh:NativeMesh,SpriteMaterial:Material,CanvasTexture:class{constructor(image){this.image=image;}dispose(){disposal++;}},Matrix4:class{},Vector3:Vector,Quaternion,Euler,PlaneGeometry:Geometry,TetrahedronGeometry:Geometry,BoxGeometry:Geometry,OctahedronGeometry:Geometry,InstancedBufferAttribute:Attribute,MeshStandardMaterial:Material,MeshBasicMaterial:Material,InstancedMesh:Mesh,Color,TextureLoader:class{load(){return {dispose(){disposal++;}}}},DynamicDrawUsage:1,DoubleSide:2,NormalBlending:1,AdditiveBlending:2};
  const currentScene=new Scene(),secondScene=new Scene(),source=new Group(),victim=new Group();currentScene.add(source);currentScene.add(victim);source.position.set(2,1,3);victim.position.set(5,1,3);
  let displayedScene=currentScene,legacyCalls=0,legacyDisposed=0,legacyRecord;
  const w={THREE:T,document:{createElement(){return {getContext(){return {drawImage(){},fillRect(){}}}}}},WeaponEnchantmentVFX:{ALIGNMENTS:{Ohthic:{id:'Ohthic',effects:[{id:'spirit-wisp',label:'Spirit wisps',shape:'wisp',motion:'wisp',life:1,size:.07,speed:.05,blend:'additive'}]}},particleShapeTexture(){return borrowed;}},
    RuntimeFrameScheduler:{register(id,fn,opts){assert.equal(id,'particle-effect-compositor');assert.equal(opts.enabled,false);assert.equal(opts.phase,'pre-render');registered++;frame=fn;},setEnabled(id,v){enabled=v;}},
    WorldRenderPipeline:{getActiveScene:()=>displayedScene,camera:{quaternion:new Quaternion()}},
    PixelProbeReports:{register(id,fn){assert.equal(id,'particle-compositor');probe=fn;}},
    AuthoredFurniture:{createEmitterVisual(group,record,cap){legacyCalls++;legacyRecord=record;const points=new Group();group.add(points);return {points,update(dt,active){points.visible=active;},dispose(){legacyDisposed++;group.remove(points);}};}}
  };
  load(w);const A=w.ParticleCompositor;
  assert.ok(A);
  const normalized=A.normalize({version:1,id:'bad id!',layers:[{burst:1e9,life:-5,texture:'../secret.png',glow:999,offset:[Infinity,3,-100]}]});
  assert.equal(normalized.id,'bad_id_');assert.equal(normalized.layers[0].burst,256);assert.equal(normalized.layers[0].life,.05);
  assert.deepEqual(Array.from(A.normalizeLayer({rotation:[90,-180,300]}).rotation),[90,-180,180]);
  assert.equal(normalized.layers[0].texture,'');assert.equal(normalized.layers[0].glow,3);assert.equal(normalized.layers[0].offset[2],-30);
  assert.throws(()=>A.normalize({version:2,layers:[]}));assert.throws(()=>A.normalize({version:1,layers:Array(13).fill({})}));
  assert.equal(A.sampleCurve([0,1,2,3,4],.375),1.5);
  const r1=A.rng(71),r2=A.rng(71);for(let n=0;n<10;n++)assert.equal(r1(),r2());
  assert.equal(A.preset('snow').texture,'assets/textures/canvas.png');assert.equal(A.preset('snow').motion,'dig');assert.equal(A.preset('snow').burst,14);assert.equal(A.preset('spirit-wisp').magicId,'spirit-wisp');
  const recipe={version:1,id:'test',seed:51,layers:[{name:'debris',burst:12,start:.1,life:.2,lifeRandom:0,speed:0,gravity:0,sizeRandom:0,radius:0,texture:'assets/textures/canvas.png'},{...A.preset('spirit-wisp'),burst:8,start:.1,life:.3,lifeRandom:0}]};
  const one=A.create(recipe,{scene:currentScene,anchors:{origin:[1,2,3]},camera:w.WorldRenderPipeline.camera,budget:14});
  assert.equal(one.capacity,14);one.update(.05);assert.equal(one.liveCount,0);one.update(.06);assert.equal(one.liveCount,14);
  const mesh=one.root.children[0].children[0];assert.equal(mesh.count,12);assert.equal(mesh.instanceColor.array.length,mesh.limit*3);assert.equal(mesh.userData.noOutline,true);assert.equal(mesh.instanceMatrix.updateRange.count,12*16);
  const shader={vertexShader:'#include <begin_vertex>',fragmentShader:'#include <dithering_fragment>'};mesh.material.onBeforeCompile(shader);assert.ok(shader.vertexShader.includes('effectAlpha'));assert.ok(shader.fragmentShader.includes('vEffectGlow'));
  one.update(.25);assert.equal(mesh.count,0);one.dispose();one.dispose();assert.equal(instanceDisposals,1);assert.equal(one.root.parent,null);assert.equal(A.debugSnapshot().textures,0);
  const small={version:1,id:'small',layers:[{burst:4,life:.15,lifeRandom:0,speed:0,gravity:0,radius:0,sizeRandom:0}]};
  A.register('small',small);const attached=A.playAtAnchor('small',source,{scene:currentScene});assert.ok(attached);assert.equal(registered,1);assert.ok(enabled);frame({deltaMs:16});assert.equal(attached.liveCount,4);
  const liveMesh=attached.root.children[0].children[0];assert.equal(liveMesh.matrices[0].x,2);assert.equal(liveMesh.matrices[0].y,1);
  assert.ok(probe().join(' ').includes('1 effects'));
  displayedScene=secondScene;frame({deltaMs:16});assert.equal(attached.disposed,true);assert.equal(enabled,false);assert.equal(A.debugSnapshot().effects,0);assert.equal(A.count('small'),0);
  displayedScene=currentScene;
  const effect=A.create({version:1,layers:[{...A.preset('spirit-wisp'),burst:2}]},{scene:currentScene,camera:w.WorldRenderPipeline.camera});effect.update(.02);const sprites=effect.root.children[0].children;assert.ok(sprites[0] instanceof NativeSprite);assert.ok(sprites[0].visible);assert.ok(sprites[0].material.opacity>0);assert.equal(sprites[0].material.map,borrowed);assert.equal(sprites[0].material.map.image.width,64);assert.ok(effect.spriteCapacity>0);effect.dispose();assert.equal(borrowedDisposed,0);
  const fire={type:'fire',name:'canonical',size:.19,rate:38,lifetime:.72,colorA:'#ffd45a',colorB:'#ff3d12',attachedPartId:'ash'};
  const fx=A.create({version:1,layers:[{...A.preset('fire'),colorA:'#112233',colorB:'#445566'}]},{scene:currentScene,fireTemplate:fire});fx.update(.1);assert.equal(legacyCalls,1);assert.equal(legacyRecord.colorA,'#112233');assert.equal(fire.colorA,'#ffd45a');assert.equal(legacyRecord.attachedPartId,undefined);fx.dispose();assert.equal(legacyDisposed,1);
  assert.throws(()=>A.importedFurniture(fire));
  {
  let strength=.1; // Live status intensity changes should not rebuild the aura or interrupt it at the cycle boundary.
  const aura=A.create({version:1,layers:[{type:'magic',magicId:'spirit-wisp',anchor:'source',space:'attached',burst:1,rate:0,life:1,lifeRandom:0,duration:0,size:.34,sizeRandom:0,gravity:0,speed:0,orientation:'fixed',sizeCurve:[1,1,1,1,1]}]},{scene:currentScene,anchors:{source},loop:true,statusKind:'enhancedOhthic',statusIntensity:()=>strength});
  aura.update(.07);assert.equal(aura.liveCount,1);const auraSprite=aura.root.children[0].children[0],small=auraSprite.scale.x;strength=1;
  for(let i=0;i<50;i++){aura.update(.07);assert.equal(aura.liveCount,1);}assert.ok(auraSprite.scale.x>small*2);aura.dispose();
  const trailRecipe={version:1,layers:[{type:'magic',magicId:'spirit-wisp',anchor:'source',space:'released',burst:1,rate:0,life:1,lifeRandom:0,size:.1,speed:1,gravity:0,spread:0,inheritVelocity:true}]};
  strength=.1;const weak=A.create(trailRecipe,{scene:currentScene,anchors:{source},loop:true,statusKind:'enhancedTothal',statusIntensity:()=>strength});weak.update(.1);const weakY=weak.root.children[0].children[0].position.y;for(let i=0;i<4;i++)weak.update(.1);assert.equal(weak.liveCount,0);weak.dispose();
  strength=1;const strong=A.create(trailRecipe,{scene:currentScene,anchors:{source},loop:true,statusKind:'enhancedTothal',statusIntensity:()=>strength});strong.update(.1);assert.ok(strong.root.children[0].children[0].position.y>weakY);for(let i=0;i<4;i++)strong.update(.1);assert.equal(strong.liveCount,1);strong.dispose();
  }
  const before=currentScene.children.length;assert.throws(()=>A.create({version:1,layers:[A.preset('fire')]},{scene:currentScene}));assert.equal(currentScene.children.length,before);
  const joint=new Group();joint.position.set(3,2,1);source.add(joint);joint.name='left_foot';const legs={group:{getObjectByName:n=>n==='left_foot'?joint:null}};const anatomy=w.ParticleAnatomy.create(source,{legs});assert.ok(anatomy.available().includes('leftFoot'));assert.equal(anatomy.resolve('leftFoot',new Vector()).x,5);assert.equal(anatomy.resolve('rightFoot',new Vector()),null);
  // Hand VFX follows the rendered model, not the upstream grip socket, and survives async GLB swaps.
  {
    const handGroup=new Group(),socket=new Group(),calibration=new Group(),visual=new Group();
    source.add(handGroup);handGroup.add(socket);socket.add(calibration);calibration.add(visual);
    socket.name='left_hand_socket';visual.name='left_hand_visual';socket.position.set(1,0,0);calibration.position.set(.25,0,0);
    let lookups=0;
    handGroup.getObjectByName=name=>{lookups++;return calibration.children.find(n=>n.name===name);};
    source.userData.proceduralHandRig={group:handGroup};
    const hands=w.ParticleAnatomy.create(source),provider=hands.provider('leftHand'),out=new Vector();
    assert.equal(provider.getWorldPosition(out).x,3.25);
    assert.equal(hands.surfaceNode('leftHand'),visual);
    socket.position.x=4;calibration.position.x=.5;assert.equal(provider.getWorldPosition(out).x,6.5);
    assert.equal(lookups,1,'live transforms do not rescan the hand hierarchy');
    const replacement=new Group();replacement.name=visual.name;replacement.position.x=.125;calibration.remove(visual);calibration.add(replacement);
    assert.equal(provider.getWorldPosition(out).x,6.625);assert.equal(hands.surfaceNode('leftHand'),replacement);assert.equal(lookups,2);
    const attachedHand=A.create({version:1,layers:[{...A.preset('spirit-wisp'),anchor:'leftHand',space:'attached',burst:1,rate:0,life:1,lifeRandom:0,speed:0,gravity:0,radius:0}]},{scene:currentScene,anatomy:hands});
    attachedHand.update(.02);assert.equal(attachedHand.root.children[0].position.x,6.625);
    socket.position.x=5;attachedHand.update(.02);assert.equal(attachedHand.root.children[0].position.x,7.625);
    attachedHand.dispose();source.remove(handGroup);assert.equal(provider.getWorldPosition(out),null,'retired rig must not emit at its old position');
    delete source.userData.proceduralHandRig;
  }
  // Source-pixel anchor regression: padded portrait with a long neck and lower torso.
  const skin=new Group(),width=100,height=120,rgba=new Uint8ClampedArray(width*height*4);
  let readbacks=0,legLookups=0; // Count work on the real anatomy resolver.
  skin.traverse=()=>{legLookups++;};
  for(let y=10;y<=100;y++)for(let x=30;x<=70;x++)rgba[(y*width+x)*4+3]=255;
  skin.userData={sourceCanvas:{width,height,getContext:()=>({getImageData:()=>{readbacks++;return {data:rgba};}})},neckRig:{headBoundsPx:{left:30,right:70,top:10,bottom:42},headCentroidPx:{x:50,y:25}}};
  w.PNGPlaneAvatar={resolveSkinnedPixelWorldPosition:(_root,pixel,out)=>out.set(pixel.x,pixel.y,0)};
  const torso=w.ParticleAnatomy.create(skin);
  assert.ok(torso.resolve('mouth',new Vector()));
  assert.equal(readbacks,0,'head anchors do not read the portrait canvas');
  assert.equal(legLookups,0,'head anchors do not look for legs');
  const chest=torso.resolve('chest',new Vector()),abdomen=torso.resolve('abdomen',new Vector()),head=torso.resolve('head',new Vector());
  assert.ok(chest.y>42+(98-42)*.6,'chest is in the lower torso, not the neck');
  assert.ok(chest.y<abdomen.y,'chest and abdomen remain distinct');
  assert.equal(abdomen.y,42+(98-42)*.72,'existing abdomen stays in place');assert.equal(head.y,25);torso.surface(()=>.5,new Vector());assert.equal(readbacks,1,'torso and surface sampling share one readback');
  const jointEffect=A.create({version:1,layers:[{anchors:['leftFoot','rightFoot'],burst:2,life:1,lifeRandom:0,speed:0,gravity:0,radius:0}]},{scene:currentScene,anatomy});jointEffect.update(.02);assert.equal(jointEffect.liveCount,2);jointEffect.dispose();
  const scatter=A.normalizeLayer({type:'magic',motion:'scattershot',rate:99,gravity:4,spin:9,radius:2,space:'targeted',inheritVelocity:true,outline2D:true});
  assert.equal(scatter.rate,0);assert.equal(scatter.gravity,0);assert.equal(scatter.spin,0);assert.equal(scatter.radius,0);assert.equal(scatter.space,'released');assert.equal(scatter.inheritVelocity,false);assert.ok(scatter.outline2D);
  const burst=A.create({version:1,layers:[{...A.preset('spirit-wisp'),...scatter,magicId:'spirit-wisp',burst:8,life:1,lifeRandom:0,speed:2,drag:5,glow:0,blend:'additive'}]},{scene:currentScene,camera:w.WorldRenderPipeline.camera});
  burst.update(.02);const motes=burst.root.children[0].children.filter(x=>x.visible);assert.equal(motes.length,8);assert.ok(motes.some(x=>x.position.y>0)&&motes.some(x=>x.position.y<0));const angles=motes.map(x=>x.material.rotation);assert.equal(motes[0].material.blending,T.NormalBlending);assert.equal(motes[0].material.map.image.width,76);assert.equal(motes[0].material.map,motes[1].material.map);for(const m of motes)assert.ok(Math.abs(m.material.rotation-Math.atan2(-m.position.x,m.position.y))<1e-6);burst.update(.02);for(let i=0;i<motes.length;i++)assert.ok(Math.abs(motes[i].material.rotation-angles[i])<1e-6);burst.dispose();assert.equal(borrowedDisposed,0);assert.equal(A.debugSnapshot().textures,0);
  // Actual simulated wind heading, independent of the actor's facing.
  const wind=A.create({version:1,layers:[{type:'magic',magicId:'spirit-wisp',burst:1,life:1,lifeRandom:0,speed:2,gravity:0,radius:0,distribution:'point',orientation:'velocity',rotation:[0,0,90]}]},{scene:currentScene,emissionDirection:()=>({x:0,y:-1})});
  wind.update(.1);const gust=wind.root.children[0].children[0];assert.ok(gust.position.z<0&&Math.abs(gust.position.x)<1e-8&&Math.abs(gust.position.y)<1e-8);wind.dispose();
  const ring=A.create({version:1,layers:[{type:'ring',facing:'camera',burst:1,life:1,speed:0,gravity:0}]},{scene:currentScene});
  ring.update(.05);assert.ok(ring.root.children[0].children[0] instanceof NativeSprite,'eye/torso rings are camera-facing');ring.dispose();
  const multi=A.normalize({version:1,layers:[{type:'magic',anchors:['head','leftShoulder','rightShoulder'],burst:2,life:1,lifeRandom:0,glow:0}]});
  assert.equal(A.capacityFor(multi).particles,6);assert.equal(A.capacityFor(multi).sprites,6);
  assert.equal(A.play(multi,{scene:currentScene,loop:true,requireComplete:true,budget:12,spriteBudget:5}),null,'persistent status must not keep only some anchors');
  const empty=A.normalize({version:1,layers:[{enabled:false}]});assert.equal(A.play(empty,{scene:currentScene}),null);
  const fixed=A.normalizeLayer({type:'magic',orientation:'fixed',spin:12,outlineThickness:99});assert.equal(fixed.spin,0);assert.equal(fixed.outlineThickness,8);assert.equal(A.normalizeLayer({type:'magic',outline2D:false}).outline2D,false);assert.equal(A.normalizeLayer({type:'png'}).outlineThickness,6);
  const cfg={version:1,layers:[{...A.preset('pulse-rays'),magicId:'spirit-wisp',burst:3,anchors:['origin','source','target'],outline2D:true,outlineThickness:1}]};const ray=A.create(cfg,{scene:currentScene,budget:9,camera:w.WorldRenderPipeline.camera});ray.update(.05);assert.equal(ray.liveCount,9);const raySprites=ray.root.children[0].children.filter(x=>x.visible),positions=raySprites.map(x=>[x.position.x,x.position.y,x.position.z].join(',')),sizes=raySprites.map(x=>x.scale.x);assert.equal(raySprites[0].material.map.image.width,66);const thicker=A.create({version:1,layers:[{...cfg.layers[0],anchors:[],outlineThickness:4}]},{scene:currentScene,camera:w.WorldRenderPipeline.camera});thicker.update(.05);const thick=thicker.root.children[0].children[0];assert.equal(thick.material.map.image.width,72);assert.ok(thick.material.map!==raySprites[0].material.map);ray.update(.12);assert.equal(String(raySprites.map(x=>[x.position.x,x.position.y,x.position.z].join(','))),String(positions));assert.ok(String(raySprites.map(x=>x.scale.x))!==String(sizes));thicker.dispose();ray.dispose();assert.equal(A.debugSnapshot().textures,0);
  const handles=[];for(let i=0;i<30;i++){const h=A.play({version:1,layers:[{burst:256,rate:120,life:8}]},{scene:currentScene});if(h)handles.push(h);}
  assert.ok(A.debugSnapshot().capacity<=A.LIMITS.totalParticles);assert.ok(handles.length<=A.LIMITS.instances);A.clear(currentScene);assert.equal(A.debugSnapshot().effects,0);assert.equal(enabled,false);assert.ok(disposal>0);
})(window => {vm.runInNewContext(anatomySource,{window});vm.runInNewContext(source,{window});},assert);
console.log('Particle compositor: validation, pooling, scheduler, imported fire, shared shapes and scene cleanup verified');

// A game hit can return undefined; feedback must depend on the actual Health loss.
{
  const fired=[];const player={x:1,y:2,health:90,maxHealth:100};
  let damageModifier=1.4,afflictionReads=0; // Simulate swapping out the trinket after a projectile launches.
  const window={Combat:{deps:{player},init(){},update(){}},ResourceSystem:{statModifier:(entity,key)=>key==='outgoingHealthDamage'?damageModifier:1,getEffectiveMax:()=>100,getAffliction:()=>{afflictionReads++;return 0;}},TrinketSystem:{statMultiplier:(entity,key)=>key==='outgoingHealthDamage'?damageModifier:1},ParticleCompositor:{playAtAnchor:id=>fired.push(id)}};
  vm.runInNewContext(fs.readFileSync('docs/js/combat/double-edged-combat-trinkets.js','utf8'),{window});
  const api=window.DoubleEdgedCombatTrinkets,target={health:100,footing:100,root:{}};
  api.modifyPlayerHit(target,10,1,2,0,{attacker:player},(victim,amount)=>{victim.health-=amount;});
  assert.equal(fired.join(','),'trinket-damage');
  api.modifyPlayerHit(target,10,1,2,0,{attacker:player},()=>false);
  assert.equal(fired.length,1);
  api.modifyPlayerHit(target,10,1,2,0,{attacker:player},()=>{});
  assert.equal(fired.length,1);
  damageModifier=1;
  api.modifyPlayerHit(target,10,1,2,0,{attacker:player,ranged:true,rangedTrinketDamageMultiplier:1.6},(victim,amount)=>{
    assert.equal(amount,16);victim.health-=amount;
  });
  assert.equal(fired.at(-1),'trinket-damage');
  assert.equal(fired.length,2,'launch-time trinket still contributes at impact');
  const reads=afflictionReads;
  api.modifyPlayerHit(target,10,1,2,0,{attacker:player},(victim,amount)=>{victim.health-=amount;});
  assert.equal(fired.length,2);
  assert.equal(afflictionReads,reads,'ordinary hits skip cosmetic resource snapshots');
}
