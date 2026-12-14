// Shared particle composition runtime for gameplay and the isolated authoring tool.
(function installParticleCompositor(global) {
  'use strict';
  if (global.ParticleCompositor) return;
  const LIMITS=Object.freeze({layers:12,particles:512,instances:24,totalParticles:2048,spritesPerLayer:64,totalSprites:192,duration:30,rate:120,textureBytes:1500000}); // Bounds for authored and live effects.
  const ID='particle-effect-compositor'; // Scheduler identity, active only during playback.
  const active=new Set(), definitions=new Map(); // World instances and normalized effect recipes.
  const anchorIds=['origin','source','target',...(global.ParticleAnatomy?.IDS||[])]; // Shared schema accepts actual anatomical IDs as well as legacy anchors.
  const types=['geometry','magic','png','ring','beam','trail','ribbon','furniture','fire','refraction','wind-shader'];
  const num=(v,d,min,max)=>v!==null&&v!==''&&Number.isFinite(Number(v))?Math.max(min,Math.min(max,Number(v))):d;
  const int=(v,d,min,max)=>Math.round(num(v,d,min,max));
  const str=(v,d='')=>typeof v==='string'?v.slice(0,100):d;
  const color=(v,d='#ffffff')=>/^#[0-9a-f]{6}$/i.test(v||'')?v:d;
  const choice=(v,list,d)=>list.includes(v)?v:d;
  const vec=(v)=>[0,1,2].map(i=>num(v?.[i],0,-30,30));
  const curve=(v,d,max=4)=>Array.from({length:5},(_,i)=>num(v?.[i],d[i],0,max));
  const copy=v=>JSON.parse(JSON.stringify(v));
  const normalTexture=v=>typeof v==='string'&&v.length<=LIMITS.textureBytes&&(/^(?:assets\/[a-z0-9_./ -]+\.png)$/i.test(v)&&!v.includes('..')||/^data:image\/png;base64,[a-z0-9+/=]+$/i.test(v))?v:'';
  function normalizeLayer(raw={}) {
    const r=raw&&typeof raw==='object'?raw:{},type=choice(r.type,types,'geometry');
    const l={name:str(r.name,'Emitter'),type,enabled:r.enabled!==false,start:num(r.start,0,0,LIMITS.duration),duration:num(r.duration,0,0,LIMITS.duration),
      burst:int(r.burst,16,0,256),rate:num(r.rate,0,0,LIMITS.rate),life:num(r.life,.8,.05,8),lifeRandom:num(r.lifeRandom,.15,0,.95),
      size:num(r.size,.12,.005,5),sizeRandom:num(r.sizeRandom,.35,0,.95),
      shape:choice(r.shape,['tetrahedron','box','octahedron'],'tetrahedron'),magicId:str(r.magicId,'spirit-wisp'),
      texture:normalTexture(r.texture),colorA:color(r.colorA),colorB:color(r.colorB,color(r.colorA)),
      outline2D:r.outline2D===true&&['magic','png','ring','trail','beam'].includes(type),outlineThickness:int(r.outlineThickness,6,1,8),occludesActor:r.occludesActor===true,glow:num(r.glow,0,0,3),opacity:num(r.opacity,1,0,1),blend:choice(r.blend,['normal','additive'],'normal'),
      facing:choice(r.facing,['camera','ground','free'],'camera'),space:type==='beam'||r.distribution==='surface'?'released':choice(r.space,['released','attached','targeted'],'released'),
      anchor:choice(r.anchor,anchorIds,'origin'),anchors:Array.isArray(r.anchors)?[...new Set(r.anchors.filter(id=>anchorIds.includes(id)))].slice(0,6):[],targetAnchor:choice(r.targetAnchor,anchorIds,'target'),inheritRotation:r.inheritRotation===true,inheritScale:r.inheritScale===true,inheritVelocity:r.inheritVelocity===true,offset:vec(r.offset),rotation:[0,1,2].map(i=>num(r.rotation?.[i],0,-180,180)),
      distribution:choice(r.distribution,['point','ring','ring-edge','sphere','box','cone','surface'],'point'),radius:num(r.radius,.12,0,5),
      speed:num(r.speed,1,0,20),horizontalMin:num(r.horizontalMin,.3,0,20),horizontalMax:num(r.horizontalMax,1.3,0,20),verticalMin:num(r.verticalMin,.6,-20,20),verticalMax:num(r.verticalMax,2.2,-20,20),spread:num(r.spread,.8,0,3.14),gravity:num(r.gravity,3.8,-20,20),
      drag:num(r.drag,0,0,12),spin:num(r.spin,4,-30,30),orientation:choice(r.orientation,['spin','fixed','velocity'],r.motion==='scattershot'||r.motion==='pulse-rays'?'velocity':'spin'),orientationOffset:num(r.orientationOffset,0,-180,180),motion:choice(r.motion,['linear','swirl','converge','authored','dig','scattershot','pulse-rays'],'linear'),motionStrength:num(r.motionStrength,.4,0,5),
      stretch:num(r.stretch,1,.1,20),bounce:num(r.bounce,0,0,1),sizeCurve:curve(r.sizeCurve,[1,1,.8,.5,0]),opacityCurve:curve(r.opacityCurve,[1,1,.85,.45,0],1),glowCurve:curve(r.glowCurve,[1,1,.8,.4,0]),speedCurve:curve(r.speedCurve,[1,1,1,1,1]),furniture:null};
    if(l.motion==='scattershot'){
      if(!['magic','png','geometry','ring','trail'].includes(type))l.motion='linear';
      else { // A single radial impulse; no gravity, tumbling, continuous births, or target steering.
        l.distribution='point';l.radius=0;l.rate=0;l.space='released';l.inheritVelocity=false;l.spin=0;l.gravity=0;l.bounce=0;l.drag=num(r.drag,5,0,12);l.speedCurve=curve(r.speedCurve,[1,.65,.22,.05,0]);
      }
    }
    if(l.motion==='pulse-rays'){
      if(!['magic','png'].includes(type))l.motion='linear';
      else {l.distribution='point';l.rate=0;l.space='attached';l.inheritVelocity=false;l.spin=0;l.gravity=0;l.bounce=0;l.speed=0;l.drag=0;}
    }
    if(['scattershot','pulse-rays'].includes(l.motion)&&l.orientation==='spin')l.orientation='velocity';
    if(l.orientation!=='spin')l.spin=0;
    if(type==='furniture'&&r.furniture&&typeof r.furniture==='object'&&r.furniture.type!=='fire') {
      const f=r.furniture; // Only supported furniture fields, no foreign part references.
      l.furniture={id:str(f.id,'imported'),name:str(f.name,'Furniture emitter'),type:str(f.type,'sparkle'),enabled:true,position:{x:0,y:0,z:0},rotation:{x:0,y:0,z:0},size:l.size,rate:l.rate,lifetime:l.life,speed:l.speed,spread:l.spread,gravity:l.gravity,radius:l.radius,colorA:l.colorA,colorB:l.colorB};
    }
    if(type==='refraction'||type==='wind-shader'){ // Shader parameters are persisted only on the new layer types.
      Object.assign(l,{windMode:choice(r.windMode,['cheap','medium','heavy','pulse','directional','gust'],type==='refraction'?'cheap':'directional'),windDirectionMode:choice(r.windDirectionMode,['angle','target'],'angle'),windDirection:num(r.windDirection,0,-180,180),distortionStrength:num(r.distortionStrength,22,0,100),ringWidth:num(r.ringWidth,.16,.025,.5),turbulence:num(r.turbulence,.7,0,2),chromatic:num(r.chromatic,.25,0,1),lineCount:int(r.lineCount,6,1,12),lineLength:num(r.lineLength,.4,.08,.9),lineWidth:num(r.lineWidth,.014,.003,.06),curvature:num(r.curvature,.7,-2,2),scroll:num(r.scroll,.8,-4,4),burst:1,rate:0,lifeRandom:0,glow:0,outline2D:false});
      l.windMode=choice(l.windMode,type==='refraction'?['cheap','medium','heavy','pulse']:['directional','gust'],type==='refraction'?'cheap':'directional');
    }
    return l;
  }
  function normalize(raw) {
    if(!raw||raw.version!==1||!Array.isArray(raw.layers))throw new Error('Expected particle compositor JSON version 1 with layers.');
    if(raw.layers.length>LIMITS.layers)throw new Error('Maximum '+LIMITS.layers+' layers.');
    const layers=raw.layers.map(normalizeLayer);
    const duration=Math.max(global.GpuMagicStatusVfx?.replacesLegacy?.(String(raw.id).replace(/^status-/,''))?3:.05,...layers.filter(l=>l.enabled).map(l=>l.start+l.duration+l.life*(1+l.lifeRandom)));
    return {version:1,id:str(raw.id,'effect').replace(/[^a-z0-9_-]/gi,'_')||'effect',name:str(raw.name,'Untitled effect'),seed:int(raw.seed,1,0,4294967295),layers,surfaces:(Array.isArray(raw.surfaces)?raw.surfaces:[]).slice(0,8).map(s=>global.ActorSurfaceEffects?.normalize(s)||s),effectMode:raw.effectMode==='cycle'||(raw.effectMode!=='instant'&&String(raw.id).startsWith('status-'))?'cycle':'instant',duration};
  }
  function sampleCurve(values,t) {
    const p=Math.min(4,Math.max(0,t*4)),i=Math.min(3,Math.floor(p));
    return values[i]+(values[i+1]-values[i])*(p-i);
  }
  function rng(seed) {let x=seed>>>0;return ()=>{x=(Math.imul(1664525,x)+1013904223)>>>0;return x/4294967296;};}
  const AIR_PUFF_STYLE=Object.freeze({id:'air-puff',label:'Air puff',shape:'air-puff',motion:'wisp',blend:'normal',size:.057,life:.48,speed:.023}); // Compositor-only cached silhouette; never enters weapon enchantment choices.
  function magicPresets() {
    return [...Object.values(global.WeaponEnchantmentVFX?.ALIGNMENTS||{}).flatMap(a=>a.effects.map(e=>({id:e.id,label:e.label,style:e,alignment:a.id}))),{id:AIR_PUFF_STYLE.id,label:AIR_PUFF_STYLE.label,style:AIR_PUFF_STYLE,alignment:'Status'}];
  }
  function preset(key) {
    const base={name:key,burst:14,size:.264,sizeRandom:.5,life:.705,lifeRandom:.225/.705,gravity:3.8,radius:.15,distribution:'ring-edge',motion:'dig',spin:4,texture:'assets/textures/canvas.png',sizeCurve:[1,1,1,1,1],opacityCurve:[1,1,1,1,1]}; // Exact initial ranges of the former wildlife dig spray.
    if(key==='snow')return normalizeLayer({...base,name:'Snow dig fragments',colorA:'#ffffff',colorB:'#ffffff'});
    if(key==='rock')return normalizeLayer({...base,name:'Rock / dirt dig fragments',colorA:'#423d35',colorB:'#423d35'});
    if(key==='fire')return normalizeLayer({name:'Canonical campfire',type:'fire',duration:1,burst:0,rate:38,size:.19,life:.72,colorA:'#ffd45a',colorB:'#ff3d12',gravity:0});
    if(key==='pulse-rays')return normalizeLayer({name:'Pulsing pain rays',type:'magic',magicId:'sleet-needle',motion:'pulse-rays',orientation:'velocity',burst:6,duration:.5,life:.65,lifeRandom:0,size:.14,sizeRandom:0,stretch:2.1,radius:.14,outline2D:false,outlineThickness:6,occludesActor:true,colorA:'#ffe4bd',colorB:'#f5bc83',opacityCurve:[0,1,.85,.65,0],sizeCurve:[.4,1,.65,1,0]});
    if(key==='scattershot')return normalizeLayer({name:'Scattershot · sharp pain',type:'magic',magicId:'stone-spray',motion:'scattershot',burst:9,life:.3,lifeRandom:.12,size:.13,sizeRandom:.22,speed:2.8,drag:5,outline2D:false,occludesActor:true,colorA:'#ffe9d4',colorB:'#e9a489',opacityCurve:[1,1,.85,.35,0],sizeCurve:[1,1,.85,.6,0]});
    if(key==='ring')return normalizeLayer({name:'Impact ring',type:'ring',magicId:'dead-light-orb',burst:1,size:.4,life:.55,lifeRandom:0,sizeRandom:0,gravity:0,speed:0,spread:0,radius:0,glow:1,blend:'additive',facing:'ground',sizeCurve:[.1,1,2,3,4],colorA:'#c6e4ff',colorB:'#78baff'});
    if(key==='beam')return normalizeLayer({name:'Source → target beam',type:'beam',burst:1,size:.16,sizeRandom:0,life:1,lifeRandom:0,anchor:'source',gravity:0,speed:0,spin:0,blend:'additive',glow:.7,colorA:'#b7d7ff',colorB:'#816aff',sizeCurve:[.1,1,1,.8,0]});
    if(key==='ribbon')return normalizeLayer({name:'Continuous ribbon',type:'ribbon',anchor:'source',burst:0,rate:48,duration:1.2,life:.45,lifeRandom:0,size:.16,sizeRandom:0,colorA:'#d7edff',colorB:'#688bff',blend:'additive',opacity:.85,glow:.35,sizeCurve:[1,1,.8,.4,0],opacityCurve:[1,1,.7,.3,0]});
    if(key==='trail')return normalizeLayer({name:'Moving magical trail',type:'trail',anchor:'source',burst:0,rate:32,duration:1.2,life:.6,lifeRandom:.1,size:.14,sizeRandom:.1,gravity:0,speed:.15,distribution:'point',blend:'additive',glow:.6,colorA:'#c4e8ff',colorB:'#83a7ff'});
    if(key==='png')return normalizeLayer({name:'Custom PNG',type:'png',burst:12,life:1.2,gravity:.3,speed:.6,distribution:'sphere'});
    if(key.startsWith('shout-distortion-')){
      const mode=key.slice('shout-distortion-'.length),styles={cheap:[18,.12,0,0,1.1,1.15],medium:[32,.18,.7,0,1.6,1.5],heavy:[48,.22,1.3,.45,1.9,1.65],pulse:[26,.2,0,0,0,1]};
      if(Object.prototype.hasOwnProperty.call(styles,mode)){const [distortionStrength,ringWidth,turbulence,chromatic,speed,stretch]=styles[mode];return normalizeLayer({name:'Shout distortion · '+mode,type:'refraction',windMode:mode,anchor:'source',burst:1,life:.85,size:2.1,speed,stretch,distortionStrength,ringWidth,turbulence,chromatic,gravity:0,opacity:1,sizeCurve:[.55,.8,1,1.15,1.3],opacityCurve:[0,1,1,.75,0]});}
    }
    if(key==='wind-lines-directional'||key==='wind-lines-gust'){const gust=key.endsWith('gust');return normalizeLayer({name:gust?'Wind lines · gust burst':'Wind lines · directional',type:'wind-shader',windMode:gust?'gust':'directional',anchor:'source',space:gust?'released':'attached',duration:gust?0:1.8,life:gust?.75:.8,size:gust?1.25:1.5,stretch:gust?2.6:2.3,speed:gust?2.3:.08,scroll:gust?1.7:.65,lineCount:gust?8:6,lineLength:gust?.48:.35,lineWidth:gust?.025:.013,curvature:gust?.8:1.2,colorA:'#e7f5ff',opacity:.92,sizeCurve:[.8,1,1,1,1],opacityCurve:[0,1,1,.9,0]});}
    const m=magicPresets().find(p=>p.id===key);
    if(m)return normalizeLayer({name:m.label,type:'magic',magicId:m.id,burst:16,life:m.style.life,size:Math.max(.18,m.style.size*3),speed:m.style.speed*12,gravity:0,spread:1.4,distribution:'sphere',radius:.34,offset:[0,.65,0],motion:'authored',glow:m.style.blend==='additive'?.65:0,blend:m.style.blend,colorA:'#e7dbff',colorB:'#a6c7ff',opacityCurve:[.15,1,1,.65,0]});
    if(key==='geometry')return normalizeLayer(base);
    throw new Error('Unknown particle preset: '+key);
  }
  function importedFurniture(record) {
    if(!record||record.type==='fire')throw new Error('Fire must use the canonical campfire preset.');
    return normalizeLayer({name:record.name||'Furniture emitter',type:'furniture',furniture:record,duration:1,burst:0,rate:record.rate,size:record.size,life:record.lifetime,speed:record.speed,spread:record.spread,gravity:record.gravity,radius:record.radius,colorA:record.colorA,colorB:record.colorB,offset:[record.position?.x,record.position?.y,record.position?.z],rotation:[record.rotation?.x,record.rotation?.y,record.rotation?.z]});
  }
  const geoCache=new Map(),texCache=new Map(); // Shared immutable sources, reference-counted across concurrent effects.
  let lastError='';
  function acquire(cache,key,create,dispose) {
    let entry=cache.get(key);
    if(!entry){entry={value:create(),refs:0};cache.set(key,entry);}
    entry.refs++;
    return {value:entry.value,release(){if(--entry.refs===0){cache.delete(key);dispose(entry.value);}}};
  }
  function geometryFor(T,type,shape) {
    return acquire(geoCache,type==='geometry'?shape:'plane',()=>{
      const source=type!=='geometry'?new T.PlaneGeometry(1,1):shape==='box'?new T.BoxGeometry(1,1,1):shape==='octahedron'?new T.OctahedronGeometry(.5,0):new T.TetrahedronGeometry(.5,0);
      // Faceted debris uses the game's detected-surface stretch authority, once per shared geometry.
      const mapped=type==='geometry'?(global.HobunjiSurfaceStretchUV?.mapGeometry?.(source,{edgeReferenceWorldSize:1,avoidCollapsedUvs:true})||source):source;
      if(mapped!==source)source.dispose();return mapped;
    },g=>g.dispose());
  }
  // Raster silhouette outline: one cached PNG-like texture, no extra mesh, pass or per-particle shader.
  function outlineCanvas(source,radius) {
    const w=source.naturalWidth||source.width,h=source.naturalHeight||source.height;
    if(!w||!h||w>2048||h>2048)throw Error('2D particle outline requires a decoded PNG up to 2048 × 2048.');
    radius=int(radius,6,1,8); // Authored source texels, independent of world size.
    const canvas=global.document.createElement('canvas');canvas.width=w+radius*2;canvas.height=h+radius*2;
    const ctx=canvas.getContext('2d');ctx.imageSmoothingEnabled=false;
    // Dilate the alpha silhouette with integer offsets; paint the expanded alpha black.
    for(let y=-radius;y<=radius;y++)for(let x=-radius;x<=radius;x++)if(x*x+y*y<=radius*radius)ctx.drawImage(source,radius+x,radius+y);
    ctx.globalCompositeOperation='source-in';ctx.fillStyle='#000000';ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.globalCompositeOperation='source-over';ctx.drawImage(source,radius,radius);
    return canvas;
  }
  const outlineKeys=new WeakMap(); // Distinguish thicknesses without owning borrowed texture identities.
  function outlineKey(tex,radius){let keys=outlineKeys.get(tex);if(!keys){keys=new Map();outlineKeys.set(tex,keys);}if(!keys.has(radius))keys.set(radius,{});return keys.get(radius);}
  function paddedTexture(texture,source,radius){const canvas=outlineCanvas(source,radius);texture.hobunjiOutlineScale=[canvas.width/(canvas.width-2*radius),canvas.height/(canvas.height-2*radius)];return canvas;}
  function textureFor(T,l,assetBase,outlined=false) {
    if(l.texture){
      const url=l.texture.startsWith('data:')?l.texture:assetBase+l.texture;
      return acquire(texCache,outlined?'outline:'+l.outlineThickness+':'+url:url,()=>{const t=new T.TextureLoader().load(url,outlined?loaded=>{try{loaded.image=paddedTexture(loaded,loaded.image,l.outlineThickness);loaded.needsUpdate=true;}catch(e){lastError=String(e.message||e);}}:undefined,undefined,()=>{lastError='Texture failed: '+(l.texture.startsWith('data:')?'embedded PNG':l.texture);});t.encoding=T.sRGBEncoding;return t;},t=>t.dispose());
    }
    if(['magic','ring','beam','trail','png'].includes(l.type)){
      const m=magicPresets().find(p=>p.id===l.magicId),shape=l.type==='beam'?{shape:'thread'}:l.type==='trail'?{shape:'firefly'}:l.type==='png'?{shape:'orb'}:m?.style||{shape:'ring'},tex=global.WeaponEnchantmentVFX?.particleShapeTexture?.(shape);
      if(!tex)throw new Error('Shared enchantment shape unavailable. Reload the editor; weapon-enchantment-vfx.js must load before the compositor.');
      if(outlined&&global.WeaponEnchantmentVFX?.outlinedParticleTexture)return {value:global.WeaponEnchantmentVFX.outlinedParticleTexture(tex,l.outlineThickness),release(){}};
      if(outlined)return acquire(texCache,outlineKey(tex,l.outlineThickness),()=>{const ink=new T.CanvasTexture(outlineCanvas(tex.image,l.outlineThickness));ink.hobunjiOutlineScale=[ink.image.width/(ink.image.width-2*l.outlineThickness),ink.image.height/(ink.image.height-2*l.outlineThickness)];ink.encoding=tex.encoding;ink.flipY=tex.flipY;ink.needsUpdate=true;return ink;},ink=>ink.dispose());
      return {value:tex,release(){}}; // Borrowed texture, owned by the enchantment cache.
    }
    return {value:null,release(){}};
  }
  // Cache coordinate transforms once per emitter; no per-particle matrix lookup or allocation.
  function makeOrientation(T,group,l){
    const dir=new T.Vector3(),up=new T.Vector3(0,1,0),groupQ=new T.Quaternion(),cameraInv=new T.Quaternion();
    const offset=l.orientationOffset*Math.PI/180;
    function begin(camera){
      if(l.orientation!=='velocity')return;
      if(l.orientation!=='velocity')return;
      if(group.getWorldQuaternion)group.getWorldQuaternion(groupQ);
      if(camera?.getWorldQuaternion)camera.getWorldQuaternion(cameraInv);
      else if(camera?.quaternion)cameraInv.copy(camera.quaternion);
      else cameraInv.set?.(0,0,0,1);
      cameraInv.invert?.();
    }
    function angle(p,ground=false){
      if(l.orientation!=='velocity')return p.phase+(l.orientation==='spin'?p.age*l.spin:0)+offset;
      dir.set(p.dx,p.dy,p.dz);
      if(!ground)dir.applyQuaternion(groupQ).applyQuaternion(cameraInv);
      const x=dir.x,y=ground?-dir.z:dir.y;
      if(x*x+y*y>1e-14)p.heading=Math.atan2(-x,y);
      return p.heading+offset;
    }
    function free(object,p){
      if(l.orientation==='velocity'){
        dir.set(p.dx,p.dy,p.dz);
        if(dir.lengthSq()>1e-14){object.quaternion.setFromUnitVectors(up,dir.normalize());if(offset)object.rotateZ(offset);}
      }else {const a=angle(p);object.rotation.set(a,l.orientation==='spin'?p.age*l.spin*.7:0,p.phase*.5+(l.orientation==='spin'?p.age*l.spin*.3:0));}
    }
    return {begin,angle,free};
  }
  function createNativeVisual(T,group,l,capacity,assetBase) {
    // Magic uses the exact native SpriteMaterial factory used on enchanted weapons.
    // Ground/free planes and beams use native MeshBasicMaterial: no custom GLSL or instance-alpha dependency.
    const texture=textureFor(T,l,assetBase,l.outline2D),visuals=[],halos=[],isSprite=l.facing==='camera'&&l.type!=='beam';
    const geom=isSprite?null:geometryFor(T,'png','plane'),a=new T.Color(l.colorA),b=new T.Color(l.colorB);
    const direction=new T.Vector3(),side=new T.Vector3(),normal=new T.Vector3(),basis=new T.Matrix4(),orientation=makeOrientation(T,group,l);
    const blend=l.outline2D||l.blend==='normal'?T.NormalBlending:T.AdditiveBlending; // Black requires normal blending; the separate glow remains additive.
    let haloTexture=null;
    const base={color:l.colorA,opacity:0,blending:blend,toneMapped:false,transparent:true,depthWrite:false,depthTest:true};
    function make(glow=false) {
      const solid=!glow&&l.occludesActor&&blend===T.NormalBlending;const map=glow&&haloTexture?haloTexture.value:texture.value;const opts={...base,blending:glow?T.AdditiveBlending:blend,depthWrite:solid,alphaTest:solid?.22:0};
      const object=isSprite?(global.WeaponEnchantmentVFX?.createParticleSprite?.(map,opts)||new T.Sprite(new T.SpriteMaterial({...opts,map}))):
        new T.Mesh(geom.value,global.HobunjiSpritePngSurface?.makeMaterial?.(T,map,'particle-compositor-plane',{...opts,side:T.DoubleSide})||new T.MeshBasicMaterial({...opts,map,side:T.DoubleSide}));
      object.visible=false;object.renderOrder=l.occludesActor?(glow?4:3):0;object.name='particle_compositor_'+l.type;object.userData.noOutline=true;object.userData.hobunjiNoOutline=true;object.userData.particleCompositor=true;object.raycast=()=>{};
      group.add(object);return object;
    }
    try {if(l.outline2D&&l.glow>0)haloTexture=textureFor(T,l,assetBase);for(let i=0;i<capacity;i++){visuals.push(make());if(l.glow>0)halos.push(make(true));}}
    catch(e){for(const o of visuals.concat(halos)){group.remove(o);o.material.dispose();}texture.release();haloTexture?.release();geom?.release();throw e;}
    function pose(object,p,size,camera,target,origin) {
      object.position.set(p.x,p.y,p.z);
      if(l.type==='beam'&&target&&origin){
        direction.copy(target).sub(origin);const length=direction.length();
        if(length<.0001){object.scale.setScalar(.0001);return;}
        direction.multiplyScalar(1/length);normal.set(0,0,1);if(camera?.quaternion)normal.applyQuaternion(camera.quaternion);
        side.crossVectors(direction,normal);if(side.lengthSq()<.00001)side.set(1,0,0).cross(direction);if(side.lengthSq()<.00001)side.set(0,0,1).cross(direction);
        side.normalize();normal.crossVectors(side,direction).normalize();basis.makeBasis(side,direction,normal);
        object.quaternion.setFromRotationMatrix(basis);object.position.copy(origin).add(target).multiplyScalar(.5);const padding=object.material.map?.hobunjiOutlineScale;object.scale.set(size*(padding?.[0]||1),length*(padding?.[1]||1),1);return;
      }
      const padding=object.material.map?.hobunjiOutlineScale;
      object.scale.set(size*(padding?.[0]||1),size*l.stretch*(padding?.[1]||1),1);
      if(isSprite)object.material.rotation=orientation.angle(p);
      else if(l.facing==='ground')object.rotation.set(-Math.PI/2,0,orientation.angle(p,true));
      else if(l.orientation==='velocity')orientation.free(object,p);
      else object.rotation.set(orientation.angle(p),p.phase*.5,p.phase*.3);
    }
    return {begin:orientation.begin,write(i,p,camera,target,origin) {
      const t=p.age/p.life,size=Math.max(.0001,p.size*sampleCurve(l.sizeCurve,t)),opacity=l.opacity*sampleCurve(l.opacityCurve,t),glow=l.glow*sampleCurve(l.glowCurve,t);
      const visual=visuals[i];pose(visual,p,size,camera,target,origin);visual.material.color.copy(a).lerp(b,t);visual.material.opacity=opacity;
      visual.visible=opacity>0;
      if(halos[i]){const halo=halos[i];pose(halo,p,size*(1+.45*Math.min(glow,2)),camera,target,origin);halo.material.color.copy(visual.material.color);halo.material.opacity=Math.min(.85,opacity*glow*.5);halo.visible=halo.material.opacity>0;}
    },finish(n){for(let i=n;i<capacity;i++){visuals[i].visible=false;if(halos[i])halos[i].visible=false;}},dispose(){for(const o of visuals.concat(halos)){group.remove(o);o.material.dispose();}texture.release();haloTexture?.release();geom?.release();}};
  }
  function markLive(attr,count){if(!attr)return;if(attr.updateRange){attr.updateRange.offset=0;attr.updateRange.count=count;}attr.needsUpdate=true;} // Update only live buffer prefix, with no per-frame array allocation.
  function createBatch(T,group,l,capacity,assetBase) {
    if(l.type!=='geometry')return createNativeVisual(T,group,l,capacity,assetBase);
    const source=geometryFor(T,l.type,l.shape);
    let texture,geo,mat,mesh;
    try {
      texture=textureFor(T,l,assetBase);geo=source.value.clone(); // Attributes belong to one emitter, not the shared source.
      const alphas=new T.InstancedBufferAttribute(new Float32Array(capacity),1),glows=new T.InstancedBufferAttribute(new Float32Array(capacity),1);
      alphas.setUsage(T.DynamicDrawUsage);glows.setUsage(T.DynamicDrawUsage);
      geo.setAttribute('effectAlpha',alphas);geo.setAttribute('effectGlow',glows);
      const opt={map:texture.value,transparent:true,depthWrite:l.occludesActor&&l.blend==='normal',depthTest:true,color:0xffffff,opacity:1,side:T.DoubleSide,blending:l.blend==='additive'?T.AdditiveBlending:T.NormalBlending};
      mat=l.type==='geometry'?new T.MeshStandardMaterial({...opt,roughness:1,flatShading:true}):global.HobunjiSpritePngSurface?.makeMaterial?.(T,texture.value,'particle-compositor',{...opt,alphaTest:0,toneMapped:false})||new T.MeshBasicMaterial({...opt,toneMapped:false});
      const original=mat.onBeforeCompile; // Preserve canonical PNG material behavior.
      mat.onBeforeCompile=function(shader,renderer){
        original.call(this,shader,renderer);
        shader.vertexShader='attribute float effectAlpha; attribute float effectGlow; varying float vEffectAlpha; varying float vEffectGlow;\n'+shader.vertexShader;
        shader.vertexShader=shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\nvEffectAlpha=effectAlpha; vEffectGlow=effectGlow;');
        shader.fragmentShader='varying float vEffectAlpha; varying float vEffectGlow;\n'+shader.fragmentShader;
        shader.fragmentShader=shader.fragmentShader.replace('#include <dithering_fragment>','gl_FragColor.a *= vEffectAlpha; '+(l.occludesActor&&l.blend==='normal'?'if(gl_FragColor.a < 0.22) discard; ':'')+'gl_FragColor.rgb += diffuseColor.rgb * vEffectGlow;\n#include <dithering_fragment>');
      };
      mat.customProgramCacheKey=()=> 'hobunji-effect-instance-v1-'+Number(l.occludesActor&&l.blend==='normal');
      mesh=new T.InstancedMesh(geo,mat,capacity);mesh.name='particle_compositor_'+l.type;mesh.userData.particleCompositor=true;mesh.userData.noOutline=true;mesh.userData.hobunjiNoOutline=true;
      mesh.raycast=()=>{}; // Cosmetic instances never claim interactions or collisions.
      // r128 lazily sizes instanceColor from mesh.count in setColorAt. Reserve the full pool before hiding it.
      mesh.instanceColor=new T.InstancedBufferAttribute(new Float32Array(capacity*3),3);mesh.instanceColor.setUsage(T.DynamicDrawUsage);
      mesh.frustumCulled=false;mesh.count=0;mesh.visible=false;
      mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);group.add(mesh);
      const dummy=new T.Object3D(),a=new T.Color(l.colorA),b=new T.Color(l.colorB),tint=new T.Color(),identity=new T.Quaternion(),orientation=makeOrientation(T,group,l);
      return {begin:orientation.begin,write(i,p,camera){
        const age=p.age,t=age/p.life,scale=Math.max(.0001,p.size*sampleCurve(l.sizeCurve,t));
        dummy.position.set(p.x,p.y,p.z);
        if(l.type==='geometry'||l.facing==='free')orientation.free(dummy,p);
        else if(l.facing==='ground'||l.type==='ring')dummy.rotation.set(-Math.PI/2,0,p.phase+age*l.spin);
        else {dummy.quaternion.copy(camera?.quaternion||identity);dummy.rotateZ(age*l.spin);}
        dummy.scale.setScalar(scale);dummy.updateMatrix();mesh.setMatrixAt(i,dummy.matrix);tint.copy(a).lerp(b,t);mesh.setColorAt(i,tint);
        alphas.setX(i,l.opacity*sampleCurve(l.opacityCurve,t));glows.setX(i,l.glow*sampleCurve(l.glowCurve,t));
      },finish(n){mesh.count=n;mesh.visible=n>0;if(n){markLive(mesh.instanceMatrix,n*16);markLive(mesh.instanceColor,n*3);markLive(alphas,n);markLive(glows,n);}},dispose(){group.remove(mesh);geo.dispose();mat.dispose();source.release();texture.release();}};
    }catch(e){if(mesh)group.remove(mesh);geo?.dispose();mat?.dispose();source.release();texture?.release();throw e;}
  }
  const defaultOrigin=[0,0,0]; // Backward-compatible origin for legacy effects without explicit anchors.
  function resolveAnchor(options,id){return options.anchors?.[id]||options.anatomy?.provider?.(id)||(['origin','source','target'].includes(id)?options.anchors?.origin||defaultOrigin:null);}
  function makeRibbon(T,root,l,capacity,options) {
    const samples=Array.from({length:capacity},()=>({x:0,y:0,z:0,time:0})); // Fixed history of sampled source positions.
    const positions=new T.BufferAttribute(new Float32Array((capacity-1)*18),3),colors=new T.BufferAttribute(new Float32Array((capacity-1)*18),3);
    positions.setUsage(T.DynamicDrawUsage);colors.setUsage(T.DynamicDrawUsage);
    const geometry=new T.BufferGeometry();geometry.setAttribute('position',positions);geometry.setAttribute('color',colors);geometry.setDrawRange(0,0);
    const material=new T.MeshBasicMaterial({color:0xffffff,vertexColors:true,transparent:true,opacity:l.opacity,side:T.DoubleSide,depthTest:true,depthWrite:false,toneMapped:false,blending:l.blend==='additive'?T.AdditiveBlending:T.NormalBlending});
    const mesh=new T.Mesh(geometry,material);mesh.name='particle_compositor_ribbon';mesh.frustumCulled=false;mesh.visible=false;mesh.userData.noOutline=true;mesh.userData.hobunjiNoOutline=true;mesh.userData.particleCompositor=true;mesh.raycast=()=>{};root.add(mesh);
    const origin=new T.Vector3(),normal=new T.Vector3(),direction=new T.Vector3(),side=new T.Vector3(),a=new T.Color(l.colorA),b=new T.Color(l.colorB),tint=new T.Color(); // Reused scratch state for the strip.
    let first=0,count=0,debt=0,disposed=false,lastPhase=-1;
    function at(i){return samples[(first+i)%capacity];}
    function point(){const value=resolveAnchor(options,l.anchor);
      if(value?.getWorldPosition){if(!value.getWorldPosition(origin))return false;root.worldToLocal(origin);}
      else if(Array.isArray(value))origin.set(...value);
      else if(value&&Number.isFinite(value.x))origin.copy(value);
      else origin.set(0,0,0);
      origin.x+=l.offset[0];origin.y+=l.offset[1];origin.z+=l.offset[2];return !!value;}
    function add(time){
      const last=count?at(count-1):null;
      if(last&&Math.hypot(last.x-origin.x,last.y-origin.y,last.z-origin.z)<.002)return;
      if(count===capacity){first=(first+1)%capacity;count--;}
      const sample=at(count++);sample.x=origin.x;sample.y=origin.y;sample.z=origin.z;sample.time=time;
    }
    function write(index,p,sign,width,time){
      positions.setXYZ(index,p.x+side.x*width*sign,p.y+side.y*width*sign,p.z+side.z*width*sign);
      const age=Math.min(1,Math.max(0,(time-p.time)/l.life));
      tint.copy(a).lerp(b,age).multiplyScalar(sampleCurve(l.opacityCurve,age)*(1+l.glow*.35*sampleCurve(l.glowCurve,age)));
      colors.setXYZ(index,tint.r,tint.g,tint.b);
    }
    return {cap:capacity,update(dt,time,camera){
      if(disposed)return 0;
      if(time<lastPhase){first=0;count=0;debt=0;}lastPhase=time;
      while(count&&time-at(0).time>=l.life){first=(first+1)%capacity;count--;}
      if(l.enabled&&time>=l.start&&time<=l.start+l.duration&&l.rate>0){debt+=dt*l.rate;if(!count||debt>=1){debt%=1;if(point())add(time);}}
      normal.set(0,0,1);if(camera?.quaternion)normal.applyQuaternion(camera.quaternion);
      let used=0;
      for(let i=1;i<count;i++){
        const p=at(i-1),q=at(i);direction.set(q.x-p.x,q.y-p.y,q.z-p.z);side.crossVectors(direction,normal);
        if(side.lengthSq()<1e-8)continue;side.normalize();
        const pw=l.size*.5*sampleCurve(l.sizeCurve,(time-p.time)/l.life),qw=l.size*.5*sampleCurve(l.sizeCurve,(time-q.time)/l.life);
        write(used++,p,-1,pw,time);write(used++,p,1,pw,time);write(used++,q,-1,qw,time);
        write(used++,q,-1,qw,time);write(used++,p,1,pw,time);write(used++,q,1,qw,time);
      }
      geometry.setDrawRange(0,used);mesh.visible=used>0;if(used){positions.needsUpdate=true;colors.needsUpdate=true;}return count;
    },dispose(){if(disposed)return;disposed=true;root.remove(mesh);geometry.dispose();material.dispose();}};
  }
  const shaderLayer=l=>l.type==='refraction'||l.type==='wind-shader'; // Preview renderer explicitly provides the scene-capture capability.
  function makeLayer(T,root,l,seed,cap,options) {
    if(shaderLayer(l))return options.windEffects.layer(root,l,options,resolveAnchor(options,l.anchor),resolveAnchor(options,l.targetAnchor),sampleCurve);
    if(l.type==='ribbon')return makeRibbon(T,root,l,cap,options);
    const anchor=new T.Group();root.add(anchor); // Disposable transform, never edits actor/furniture-owned groups.
    const rnd=rng(seed),pool=[],live=[]; // Fixed pool; zero particle-object allocations during active playback.
    let batch=null,legacy=null,emitted=false,debt=0,disposed=false,lastPhase=-1;
    const origin=new T.Vector3(),target=new T.Vector3(),previousOrigin=new T.Vector3(),anchorVelocity=new T.Vector3(),anchorQuaternion=new T.Quaternion(),anchorScale=new T.Vector3(1,1,1),localOffset=new T.Vector3(),surfacePoint=new T.Vector3(),motionOut={x:0,y:0},rotation=new T.Quaternion().setFromEuler(new T.Euler(...l.rotation.map(v=>v*Math.PI/180))),velocity=new T.Vector3();
    let hadOrigin=false,scatterAngle=0; // Burst-wide seeded azimuth offset; individual scattershot directions are evenly distributed.
    const sourceAnchor=resolveAnchor(options,l.anchor),targetAnchor=resolveAnchor(options,l.targetAnchor);
    const authoredStyle=l.motion==='authored'?magicPresets().find(m=>m.id===l.magicId)?.style:null; // Resolve authored motion once, not per particle.
    if(l.motion==='pulse-rays')scatterAngle=rnd()*Math.PI*2; // Stable ray layout across cycles.
    for(let i=0;i<cap;i++)pool.push({});
    try{
      if(l.type==='furniture'||l.type==='fire'){
        const f=l.type==='fire'?(options.fireTemplate||global.AuthoredFurniture?.peek?.('campfire')?.particleEmitters?.find(e=>e.type==='fire'&&e.enabled!==false)):l.furniture;
        if(!f||(l.type==='fire'&&f.type!=='fire')||!global.AuthoredFurniture?.createEmitterVisual)throw new Error('Furniture/campfire source unavailable.');
        const record=copy(f);delete record.attachedPartId;delete record.emissionOrigins;record.position={x:0,y:0,z:0};record.colorA=l.colorA;record.colorB=l.colorB;
        if(l.type==='fire')anchor.scale.setScalar(l.size/Math.max(.01,Number(record.size)||.19));
        anchor.rotation.set(...l.rotation.map(v=>v*Math.PI/180));legacy=global.AuthoredFurniture.createEmitterVisual(anchor,record,cap);
        anchor.visible=false; // No stationary furniture glow flashes before its authored start.
      }else batch=createBatch(T,anchor,l,cap,options.assetBase||'');
    }catch(e){root.remove(anchor);throw e;}
    function positionFor(value,out){
      if(value?.getWorldPosition){if(!value.getWorldPosition(out))return false;root.worldToLocal(out);}
      else if(Array.isArray(value))out.set(...value);
      else if(value&&Number.isFinite(value.x))out.copy(value);
      else return false;
      return true;
    }
    function spawn(index=0,count=1){
      if(!pool.length)return;
      if(l.distribution==='surface'&&!options.anatomy?.surface?.(rnd,surfacePoint))return;
      if(l.distribution==='surface')root.worldToLocal(surfacePoint);
      const p=pool.pop(),angle=rnd()*Math.PI*2,rad=l.distribution==='ring-edge'?l.radius:l.radius*Math.sqrt(rnd()),elevation=rnd()*2-1;
      let x=0,y=0,z=0;
      if(l.distribution==='ring'||l.distribution==='ring-edge'||l.distribution==='cone'){x=Math.cos(angle)*rad;z=Math.sin(angle)*rad;}
      else if(l.distribution==='sphere'){x=Math.cos(angle)*rad*Math.sqrt(1-elevation*elevation);z=Math.sin(angle)*rad*Math.sqrt(1-elevation*elevation);y=rad*elevation;}
      else if(l.distribution==='box'){x=(rnd()*2-1)*l.radius;y=(rnd()*2-1)*l.radius;z=(rnd()*2-1)*l.radius;}
      const theta=rnd()*l.spread,speed=l.speed*(.65+rnd()*.7);
      if(l.motion==='pulse-rays'){
        // Fixed radial points around a live socket; retain the outward direction even at zero speed.
        const azimuth=scatterAngle+index*2*Math.PI/count;velocity.set(Math.cos(azimuth),Math.sin(azimuth),0).applyQuaternion(rotation);
        x=velocity.x*l.radius;y=velocity.y*l.radius;z=velocity.z*l.radius;
      }else if(l.motion==='scattershot'){
        const e=count>1?1-2*(index+.5)/count:elevation,azimuth=scatterAngle+index*Math.PI*(3-Math.sqrt(5)),radial=Math.sqrt(Math.max(0,1-e*e));
        velocity.set(Math.cos(azimuth)*radial*speed,e*speed,Math.sin(azimuth)*radial*speed).applyQuaternion(rotation);
      }else if(l.motion==='dig'){const horizontal=l.horizontalMin+(l.horizontalMax-l.horizontalMin)*rnd(),vertical=l.verticalMin+(l.verticalMax-l.verticalMin)*rnd();velocity.set(Math.cos(angle)*horizontal,vertical,Math.sin(angle)*horizontal).applyQuaternion(rotation);}
      else velocity.set(Math.cos(angle)*Math.sin(theta)*speed,Math.cos(theta)*speed,Math.sin(angle)*Math.sin(theta)*speed).applyQuaternion(rotation);
      // An external directional effect may borrow its actual simulation heading at birth.
      // Only linear, world-released particles accept this override; preview keeps authored rotation.
      const wind=l.motion==='linear'&&l.space==='released'?options.emissionDirection?.():null;
      if(wind&&Number.isFinite(wind.x)&&Number.isFinite(wind.y)&&Math.hypot(wind.x,wind.y)>1e-8){
        const length=Math.hypot(wind.x,wind.y);
        velocity.set(wind.x*speed/length,0,wind.y*speed/length);
      }else if(l.inheritRotation&&l.space!=='attached')velocity.applyQuaternion(anchorQuaternion);
      if(l.inheritVelocity&&l.space!=='attached')velocity.add(anchorVelocity);
      if(l.distribution==='surface'){x=surfacePoint.x-origin.x;y=surfacePoint.y-origin.y;z=surfacePoint.z-origin.z;}
      p.x=x;p.y=y;p.z=z;p.dx=velocity.x;p.dy=velocity.y;p.dz=velocity.z;p.heading=0;p.vx=l.motion==='pulse-rays'?0:velocity.x;p.vy=l.motion==='pulse-rays'?0:velocity.y;p.vz=l.motion==='pulse-rays'?0:velocity.z;p.age=0;
      if(l.space!=='attached'){p.x+=origin.x;p.y+=origin.y;p.z+=origin.z;}
      p.baseX=p.x;p.baseY=p.y;p.speed=speed;p.motion=authoredStyle?.motion;p.floor=l.space==='attached'?0:origin.y;p.life=l.life*(1+(rnd()*2-1)*l.lifeRandom);p.size=l.size*(1+(rnd()*2-1)*l.sizeRandom)*(l.inheritScale?Math.abs(anchorScale.y):1);p.phase=rnd()*Math.PI*2;live.push(p);
    }
    return {cap,update(dt,time,camera){
      if(disposed)return 0;
      if(time<lastPhase){emitted=false;debt=0;}lastPhase=time; // Cycling reuses existing particle pools.
      const previous=time-dt,elapsed=Math.max(0,Math.min(time,l.start+l.duration)-Math.max(previous,l.start)),emitting=l.enabled&&elapsed>0;
      const needOrigin=!!legacy||l.space==='attached'||l.type==='beam'||l.motion==='converge'||l.inheritVelocity||(!emitted&&l.enabled&&l.burst>0&&time>=l.start)||(emitting&&debt+elapsed*l.rate>=1);
      const originReady=!needOrigin||positionFor(sourceAnchor,origin); // Never invent a missing semantic socket or delay its burst.
      if(needOrigin&&originReady){
      localOffset.set(...l.offset);
      if(l.inheritScale&&sourceAnchor?.getWorldScale){sourceAnchor.getWorldScale(anchorScale);localOffset.multiply(anchorScale);}
      if(l.inheritRotation&&sourceAnchor?.getWorldQuaternion){sourceAnchor.getWorldQuaternion(anchorQuaternion);localOffset.applyQuaternion(anchorQuaternion);}
      origin.x+=localOffset.x;origin.y+=localOffset.y;origin.z+=localOffset.z;
      if(l.inheritVelocity){if(hadOrigin&&dt>0)anchorVelocity.copy(origin).sub(previousOrigin).multiplyScalar(1/dt);previousOrigin.copy(origin);hadOrigin=true;}
      }
      const targetReady=!(l.space==='targeted'||l.motion==='converge'||l.type==='beam')||positionFor(l.space==='targeted'||l.type==='beam'?targetAnchor:sourceAnchor,target);
      if(legacy){if(!originReady){anchor.visible=false;return 0;}anchor.position.copy(origin);anchor.visible=l.enabled&&time>=l.start;legacy.update(dt,emitting);return anchor.visible&&legacy.points?.visible?cap:0;}
      const canBirth=originReady&&targetReady;
      if(!emitted&&l.enabled&&time>=l.start){emitted=true;if(canBirth){const count=Math.min(l.burst,pool.length);if(l.motion==='scattershot')scatterAngle=rnd()*Math.PI*2;for(let i=0;i<count;i++)spawn(i,count);}}
      if(emitting){debt+=elapsed*l.rate;const n=Math.floor(debt);debt-=n;if(canBirth)for(let i=0;i<n&&pool.length;i++)spawn();}
      if((!originReady&&l.space==='attached')||!targetReady){while(live.length)pool.push(live.pop());batch.finish(0);return 0;} // Attached/targeted motes cannot survive loss of their coordinate frame.
      if(l.space==='attached'){anchor.position.copy(origin);if(l.inheritRotation)anchor.quaternion.copy(anchorQuaternion);}
      const drag=Math.exp(-l.drag*dt);
      for(let i=live.length-1;i>=0;i--){
        const p=live[i];p.age+=dt;if(p.age>=p.life){pool.push(p);live[i]=live[live.length-1];live.pop();continue;}
        if(l.motion==='pulse-rays')continue; // Only size/opacity change; never translate or fall.
        const t=p.age/p.life,k=sampleCurve(l.speedCurve,t),oldX=p.x,oldY=p.y,oldZ=p.z;
        p.vx*=drag;p.vy=p.vy*drag-l.gravity*dt;p.vz*=drag;
        if(l.motion==='swirl'){p.vx+=Math.cos(p.phase+p.age*8)*l.motionStrength*dt;p.vz+=Math.sin(p.phase+p.age*8)*l.motionStrength*dt;}
        if(l.space==='targeted'||l.motion==='converge'){p.vx+=(target.x-(l.space==='attached'?origin.x:0)-p.x)*l.motionStrength*dt;p.vy+=(target.y-(l.space==='attached'?origin.y:0)-p.y)*l.motionStrength*dt;p.vz+=(target.z-(l.space==='attached'?origin.z:0)-p.z)*l.motionStrength*dt;}
        if(authoredStyle&&global.WeaponEnchantmentVFX?.sampleParticleMotion&&l.space!=='targeted'){
          global.WeaponEnchantmentVFX.sampleParticleMotion(p,motionOut);p.x=motionOut.x;p.y=motionOut.y;p.z+=p.vz*dt*k;
        }else{p.x+=p.vx*dt*k;p.y+=p.vy*dt*k;p.z+=p.vz*dt*k;}
        if(l.bounce>0&&p.y<p.floor&&p.vy<0){p.y=p.floor;p.vy=-p.vy*l.bounce;}
        if(l.orientation==='velocity'){const dx=p.x-oldX,dy=p.y-oldY,dz=p.z-oldZ;if(dx*dx+dy*dy+dz*dz>1e-14){p.dx=dx;p.dy=dy;p.dz=dz;}}
      }
      batch.begin?.(camera);
      for(let i=0;i<live.length;i++)batch.write(i,live[i],camera,target,origin);
      batch.finish(live.length);return live.length;
    },dispose(){if(disposed)return;disposed=true;batch?.dispose();legacy?.dispose();root.remove(anchor);live.length=0;pool.length=0;}};
  }
  function layerCapacity(l){return Math.max(1,l.burst+Math.ceil(l.rate*l.life*(1+l.lifeRandom))+(l.rate>0?1:0));}
  function capacityFor(def){let particles=0,sprites=0;for(const l of def.layers){if(!l.enabled)continue;const count=l.anchors.length||1,cap=layerCapacity(l)*count;particles+=cap;if(!shaderLayer(l)&&!['geometry','furniture','fire','ribbon'].includes(l.type))sprites+=cap*(l.glow>0?2:1);}return {particles,sprites};}
  function create(raw,options={}){return createNormalized(normalize(raw),options);}
  function createNormalized(def,options={}){
    const T=global.THREE;
    if(!T||!options.scene?.add)throw new Error('Particle compositor needs THREE and a scene.');
    const root=new T.Group();root.name='particle_composition_'+def.id;root.userData.particleCompositor=true;options.scene.add(root);
    const layers=[];let remaining=int(options.budget,LIMITS.particles,0,LIMITS.particles),spriteRemaining=int(options.spriteBudget,LIMITS.totalSprites,0,LIMITS.totalSprites),time=0,disposed=false,liveCount=0,capacity=0,spriteCapacity=0;
    try{
      const expanded=def.layers.flatMap(l=>(l.anchors.length?l.anchors:[l.anchor]).map(anchor=>({...l,anchor}))); // Each selected joint owns an independent emitter under the same total budget.
      for(const [index,l] of expanded.entries()){
        if(!l.enabled||remaining<=0||shaderLayer(l)&&!options.windEffects)continue;
        const native=!shaderLayer(l)&&!['geometry','furniture','fire','ribbon'].includes(l.type),cost=l.glow>0?2:1;
        const cap=Math.min(remaining,l.type==='ribbon'?64:remaining,native?Math.min(LIMITS.spritesPerLayer,Math.floor(spriteRemaining/cost)):remaining,layerCapacity(l));
        if(cap<=0||(l.type==='ribbon'&&cap<2))continue;
        if(native){spriteRemaining-=cap*cost;spriteCapacity+=cap*cost;}
        layers.push(makeLayer(T,root,l,(def.seed+Math.imul(index+1,2654435761))>>>0,cap,options));remaining-=cap;capacity+=cap;
      }
    }catch(e){for(const l of layers)l.dispose();options.scene.remove(root);throw e;}
    const instance={root,id:def.id,capacity,spriteCapacity,get time(){return time;},get liveCount(){return liveCount;},get done(){return disposed||(!options.loop&&time>=def.duration);},get disposed(){return disposed;},
      update(dt,camera=options.getCamera?.()||options.camera){if(disposed)return;dt=num(dt,0,0,.25);if(!dt)return;time+=dt;const phase=options.loop?time%def.duration:time;liveCount=0;for(const l of layers)liveCount+=l.update(dt,phase,camera);if(!options.sceneManaged)root.updateMatrixWorld(true);},
      dispose(){if(disposed)return;disposed=true;for(const l of layers)l.dispose();root.parent?.remove(root);liveCount=0;active.delete(instance);if(!active.size&&schedulerRegistered)global.RuntimeFrameScheduler?.setEnabled(ID,false);}};
    return instance;
  }
  let schedulerRegistered=false;
  function frame({deltaMs}){
    const visibleScene=global.WorldRenderPipeline?.getActiveScene?.(); // One active-scene read, only while a compositor effect is live.
    for(const i of active){
      if(i.done||!i.root.parent||(visibleScene&&i.root.parent!==visibleScene)){i.dispose();continue;}
      try{i.update(Math.min(.25,deltaMs/1000));if(i.done)i.dispose();}catch(e){lastError=String(e.message||e);i.dispose();}
    }
  }
  function register(id,raw){const def=normalize(raw);definitions.set(id,def);return copy(def);}
  const pendingLoads=new Map(); // One in-flight config read per effect ID, with retry after a failure.
  function load(id) {
    if(!/^[a-z0-9_-]{1,100}$/i.test(id||''))return Promise.reject(new Error('Invalid particle effect ID.'));
    if(definitions.has(id))return Promise.resolve(copy(definitions.get(id)));
    if(pendingLoads.has(id))return pendingLoads.get(id);
    const promise=Promise.resolve().then(()=>global.fetch('config/particle-effects/'+(id.startsWith('status-')?'afflictions/'+id.slice(7):id)+'.json',{cache:'no-cache'})).then(r=>{
      if(!r.ok)throw new Error('Effect not found: '+id);
      return r.json();
    }).then(async raw=>{
      const def=normalize(raw);
      if(def.layers.some(l=>l.enabled&&l.type==='fire')){
        const camp=await global.AuthoredFurniture?.load?.('campfire');
        if(!camp?.particleEmitters?.some(e=>e.type==='fire'&&e.enabled!==false))throw new Error('Canonical campfire unavailable.');
      }
      return register(id,def);
    }).finally(()=>pendingLoads.delete(id));
    pendingLoads.set(id,promise);return promise;
  }
  function playAtAnchor(id,anchor,options={}) {
    // Caller supplies the exact wearer/victim root, never a guessed global actor.
    try {
    if(!anchor?.getWorldPosition||!global.THREE)return null;
    const scene=options.scene||global.WorldRenderPipeline?.getActiveScene?.();
    if(!scene?.isScene)return null;
    const position=new global.THREE.Vector3();anchor.getWorldPosition(position);scene.worldToLocal(position);
    const opts={sceneManaged:true,...options,scene,anchors:{origin:position,source:anchor,...options.anchors},
      getCamera:options.getCamera||(()=>global.WorldRenderPipeline?.camera||global.Combat?.deps?.getActiveCamera?.())};
    const belongs=()=>{for(let node=anchor;node;node=node.parent)if(node===scene)return true;return false;};
    if(!belongs())return null;
    function prepared(){const def=definitions.get(id);if(!opts.anatomy&&def?.layers.some(l=>l.distribution==='surface'||[l.anchor,l.targetAnchor,...l.anchors].some(k=>global.ParticleAnatomy?.IDS.includes(k))))opts.anatomy=global.ParticleAnatomy?.create?.(anchor,{avatar:options.avatar,legs:options.legs,handRoot:options.handRoot,weaponAnchor:options.weaponAnchor});return opts;}
    if(definitions.has(id))return play(id,prepared());
    if(options.readyOnly)return null; // Gameplay status bursts must never replay after asynchronous recipe loading.
    // First activation may wait for its recipe; never replay in a different area.
    load(id).then(()=>{const current=global.WorldRenderPipeline?.getActiveScene?.();if((!current||current===scene)&&belongs())play(id,prepared());}).catch(e=>{lastError=String(e.message||e);});
    return null;
    }catch(e){lastError=String(e.message||e);return null;} // Cosmetic failures cannot interrupt gameplay.
  }
  let probeRegistered=false; // On-demand mobile diagnostics, no separate polling.
  function ensureProbe(){
    if(probeRegistered||!global.PixelProbeReports?.register)return;
    global.PixelProbeReports.register('particle-compositor',()=>{const d=debugSnapshot();const s=global.StatusVfx?.debugSnapshot?.();return ['Particle compositor: '+d.effects+' effects, '+d.particles+' live / '+d.capacity+' reserved','Shared geometry sources '+d.geometrySources+', PNG textures '+d.textures+(d.lastError?' · '+d.lastError:''),...(s?['Status VFX: '+s.actors+' actors, '+s.cycleInstances+' recurring emitters, '+s.cycleSprites+' sprite slots, '+s.droppedBursts+' skipped bursts'+(s.lastError?' · '+s.lastError:'')]:[])];});
    probeRegistered=true;
  }
  function play(idOrDef,options={}){
    let instance=null;
    try{
      const def=typeof idOrDef==='string'?definitions.get(idOrDef):normalize(idOrDef);
      if(!def)throw new Error('Unknown effect '+idOrDef);
      if(!global.RuntimeFrameScheduler?.register)throw new Error('Runtime scheduler unavailable.');
      if(active.size>=LIMITS.instances)return null;
      let used=0,sprites=0;for(const i of active){used+=i.capacity;sprites+=i.spriteCapacity;}
      const budget=Math.min(int(options.budget,LIMITS.particles,0,LIMITS.particles),LIMITS.totalParticles-used);if(budget<=0)return null;
      const spriteBudget=Math.min(int(options.spriteBudget,LIMITS.totalSprites,0,LIMITS.totalSprites),LIMITS.totalSprites-sprites);
      if(options.requireComplete){if(def.layers.some(l=>l.enabled&&shaderLayer(l))&&!options.windEffects)return null;const demand=capacityFor(def);if(demand.particles>budget||demand.sprites>spriteBudget)return null;}
      instance=createNormalized(def,{...options,budget,spriteBudget});if(!instance.capacity){instance.dispose();return null;}
      if(!schedulerRegistered){global.RuntimeFrameScheduler.register(ID,frame,{phase:'pre-render',owner:'ParticleCompositor',description:'Active authored effect compositions only',enabled:false});schedulerRegistered=true;}
      const wasIdle=active.size===0;active.add(instance);if(wasIdle)global.RuntimeFrameScheduler.setEnabled(ID,true);ensureProbe();return instance;
    }catch(e){instance?.dispose();lastError=String(e.message||e);return null;}
  }
  function count(id){let n=0;for(const i of active)if(i.id===id)n+=i.capacity;return n;}
  function clear(scene){for(const i of active)if(!scene||i.root.parent===scene)i.dispose();}
  function debugSnapshot(){let particles=0,capacity=0,sprites=0;for(const i of active){particles+=i.liveCount;capacity+=i.capacity;sprites+=i.spriteCapacity;}return {effects:active.size,particles,capacity,sprites,geometrySources:geoCache.size,textures:texCache.size,lastError};}
  global.ParticleCompositor=Object.freeze({LIMITS,normalize,normalizeLayer,capacityFor,sampleCurve,rng,preset,magicPresets,importedFurniture,create,register,load,play,playAtAnchor,count,clear,debugSnapshot});
})(typeof window !== 'undefined' ? window : globalThis);
