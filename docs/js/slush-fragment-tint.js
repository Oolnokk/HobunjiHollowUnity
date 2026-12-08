(() => {
  'use strict';
  if (window.SlushFragmentTint) return;
  const THREE = window.THREE;
  if (!THREE) return;

  // One nearest-filtered RGBA32F texel per mesh subcell: the four real
  // triangle-corner heights. No screen-depth lookup and no stochastic alpha.
  const TILES = 12, CELLS = 4, SIZE = TILES * CELLS;
  const INVALID = -1e6;
  const heightData = new Float32Array(SIZE * SIZE * 4);
  const tileSamples = new Float32Array(25);
  let atlas = null, fallbackMask = null, origin = new THREE.Vector2();
  const active = {value:0}, atlasUniform = {value:null}, maskUniform = {value:null}, originUniform = {value:origin};
  const color = new THREE.Color(0x817c70); // Approximate the authored muddy RGB; retain the exact macro opacity mask.
  const colorUniform = {value:color};
  let enabled = false, scopeActive = false, lastScene = null, revision = -1, uploads = 0, lastWetTiles = 0;
  let frames = 0, materialCount = 0, lastMaterials = 0, lastReason = 'disabled';
  const patched = new WeakSet(), live = new Set(); // Only patched materials; weak ownership in current browsers.
  let gpuNodes = null;

  function ensureTextures() {
    if (atlas) return;
    atlas = new THREE.DataTexture(heightData,SIZE,SIZE,THREE.RGBAFormat,THREE.FloatType);
    atlas.minFilter = atlas.magFilter = THREE.NearestFilter;
    atlas.generateMipmaps = false;
    atlas.flipY = false;
    atlasUniform.value = atlas;
    fallbackMask = new THREE.DataTexture(new Uint8Array([128,128,128,255]),1,1,THREE.RGBAFormat);
    fallbackMask.minFilter = fallbackMask.magFilter = THREE.LinearFilter;
    fallbackMask.wrapS = fallbackMask.wrapT = THREE.RepeatWrapping;
    fallbackMask.generateMipmaps = false;
    fallbackMask.needsUpdate = true;
    maskUniform.value = fallbackMask;
  }

  function rebuild(source, scene, col, row) {
    const x = col - TILES/2, z = row - TILES/2;
    heightData.fill(INVALID);
    lastWetTiles = 0;
    for (let j=0;j<TILES;j++) for (let i=0;i<TILES;i++) {
      if (!source.sampleTile(x+i,z+j,tileSamples)) continue;
      lastWetTiles++;
      for (let v=0;v<CELLS;v++) for (let u=0;u<CELLS;u++) {
        const dst = ((j*CELLS+v)*SIZE+i*CELLS+u)*4;
        const k = v*5+u;
        heightData[dst]=tileSamples[k];
        heightData[dst+1]=tileSamples[k+1];
        heightData[dst+2]=tileSamples[k+5];
        heightData[dst+3]=tileSamples[k+6];
      }
    }
    origin.set(x,z);
    atlas.needsUpdate = true;
    lastScene=scene;revision=source.revision;uploads++;
  }

  function updateAtlas(source, scene, x, z) {
    ensureTextures();
    const col=Math.floor(x),row=Math.floor(z);
    // Hysteresis: a walk across one tile does not upload anything.
    if (scene!==lastScene || revision!==source.revision || col<origin.x+3 || col>=origin.x+TILES-3 ||
        row<origin.y+3 || row>=origin.y+TILES-3) rebuild(source,scene,col,row);
    maskUniform.value=source.mask || fallbackMask;
    if (gpuNodes) gpuNodes.mask.value=maskUniform.value;
    return lastWetTiles>0;
  }

  const glsl = `
    uniform float hobunjiSlushActive;
    uniform sampler2D hobunjiSlushHeights;
    uniform sampler2D hobunjiSlushMask;
    uniform vec2 hobunjiSlushOrigin;
    uniform vec3 hobunjiSlushColor;
    varying vec3 hobunjiSlushWorld;
    float hobunjiSlushAxis(float p) {
      return p < 0.22 ? p/0.22 : p < 0.5 ? 1.0+(p-0.22)/0.28
        : p < 0.78 ? 2.0+(p-0.5)/0.28 : 3.0+(p-0.78)/0.22;
    }
    vec3 hobunjiSlushTint(vec3 rgb) {
      if (hobunjiSlushActive < 0.5) return rgb;
      vec2 tile=floor(hobunjiSlushWorld.xz)-hobunjiSlushOrigin;
      if (any(lessThan(tile,vec2(0.0))) || any(greaterThanEqual(tile,vec2(${TILES}.0)))) return rgb;
      vec2 f=fract(hobunjiSlushWorld.xz);
      vec2 q=vec2(hobunjiSlushAxis(f.x),hobunjiSlushAxis(f.y));
      vec2 cell=min(floor(q),vec2(3.0));
      vec2 t=q-cell;
      vec4 h=texture2D(hobunjiSlushHeights,(tile*4.0+cell+0.5)/${SIZE}.0);
      if (h.x < -99999.0) return rgb;
      float y=h.x*(1.0-max(t.x,t.y))+h.w*min(t.x,t.y)
        +(t.y>=t.x?h.z:h.y)*abs(t.x-t.y);
      float amount=smoothstep(0.0,0.012,y-hobunjiSlushWorld.y)
        *texture2D(hobunjiSlushMask,hobunjiSlushWorld.xz/48.0).g;
      return mix(rgb,hobunjiSlushColor,amount);
    }
  `;

  function nodeTint(builder, base) {
    base();
    if (!enabled) return;
    const { uniform, texture, positionWorld, diffuseColor, floor, fract, vec2, vec3, min, max,
      abs, select, smoothstep, mix, If }=THREE.TSL;
    if (!gpuNodes) {
      gpuNodes={active:uniform(active.value),origin:uniform(origin),atlas:texture(atlas),mask:texture(maskUniform.value),color:uniform(color)};
    }
    const n=gpuNodes;
    const tile=floor(positionWorld.xz).sub(n.origin);
    const axis=p=>select(p.lessThan(0.22),p.div(0.22),
      select(p.lessThan(0.5),p.sub(0.22).div(0.28).add(1),
        select(p.lessThan(0.78),p.sub(0.5).div(0.28).add(2),p.sub(0.78).div(0.22).add(3))));
    If(n.active.greaterThan(0.5).and(tile.x.greaterThanEqual(0)).and(tile.y.greaterThanEqual(0))
      .and(tile.x.lessThan(TILES)).and(tile.y.lessThan(TILES)),()=>{
      const f=fract(positionWorld.xz),q=vec2(axis(f.x),axis(f.y));
      const cell=min(floor(q),vec2(3)),t=q.sub(cell);
      const h=n.atlas.sample(tile.mul(4).add(cell).add(0.5).div(SIZE)).toVar();
      If(h.x.greaterThan(-99999),()=>{
        const y=h.x.mul(max(t.x,t.y).oneMinus()).add(h.w.mul(min(t.x,t.y)))
          .add(select(t.y.greaterThanEqual(t.x),h.z,h.y).mul(abs(t.x.sub(t.y))));
        const amount=smoothstep(0,0.012,y.sub(positionWorld.y)).mul(n.mask.sample(positionWorld.xz.div(48)).g);
        diffuseColor.rgb.assign(mix(diffuseColor.rgb,n.color,amount));
      });
    });
  }

  function patch(material) {
    if (!material?.isMeshBasicMaterial || material.transparent!==true || material.depthTest===false) return false;
    if (patched.has(material)) return true;
    patched.add(material);
    const previous=material.onBeforeCompile;
    material.onBeforeCompile=function(shader,renderer) {
      previous?.call(this,shader,renderer);
      if (!enabled) return;
      shader.uniforms.hobunjiSlushActive=active;
      shader.uniforms.hobunjiSlushHeights=atlasUniform;
      shader.uniforms.hobunjiSlushMask=maskUniform;
      shader.uniforms.hobunjiSlushOrigin=originUniform;
      shader.uniforms.hobunjiSlushColor=colorUniform;
      shader.vertexShader=shader.vertexShader.replace('#include <common>','#include <common>\nvarying vec3 hobunjiSlushWorld;')
        .replace('#include <project_vertex>','hobunjiSlushWorld = (modelMatrix * vec4(transformed,1.0)).xyz;\n#include <project_vertex>');
      shader.fragmentShader=shader.fragmentShader.replace('#include <common>','#include <common>\n'+glsl)
        .replace('#include <alphatest_fragment>','#include <alphatest_fragment>\ndiffuseColor.rgb = hobunjiSlushTint(diffuseColor.rgb);');
    };
    window.HobunjiNodePorts?.extend(material,'setupDiffuseColor','slush-fragment-v1',nodeTint);
    const key=material.customProgramCacheKey;
    material.customProgramCacheKey=function(){return (key?.call(this)||'')+'|slush-fragment:'+(enabled?1:0);};
    material.needsUpdate=true;
    const ref=typeof WeakRef==='function'?new WeakRef(material):{deref:()=>material};
    live.add(ref);
    material.addEventListener?.('dispose',()=>{live.delete(ref);patched.delete(material);});
    materialCount++;
    return true;
  }

  function setEnabled(value) {
    value=value===true;
    if (value===enabled) return;
    enabled=value;active.value=0;
    if (gpuNodes) gpuNodes.active.value=0;
    for(const ref of live){const material=ref.deref();if(material)material.needsUpdate=true;else live.delete(ref);}
    lastScene=null;revision=-1;
    lastReason=enabled?'waiting for slush':'disabled';
  }

  function prepare(renderer,scene,player,portraits,getFeet) {
    if (!enabled || scopeActive || !player || !renderer?.setTransparentSort) return null;
    // Legacy WebGL1 may lack float textures. Do not change ordering on unsupported backends.
    if (!window.HobunjiRenderer?.nodeMaterials && Number(THREE.REVISION)<160 &&
        renderer.capabilities?.isWebGL2!==true && !renderer.extensions?.has?.('OES_texture_float')) {
      lastReason='float textures unavailable';return null;
    }
    const source=window.EnvironmentSurfaceMicroPlateau?.slushFragmentSource?.(scene);
    if (!source) { lastReason='no active slush'; return null; }
    player.updateWorldMatrix?.(true,false);
    const m=player.matrixWorld?.elements;
    if (!Number.isFinite(m?.[12]) || !Number.isFinite(m?.[14])) {lastReason='unknown player position';return null;}
    if (!updateAtlas(source,scene,m[12],m[14])) {lastReason='no covered local tiles';return null;}
    // Use only existing registered body and lower-body meshes. Do not walk the
    // scene, rewrite pose transforms, or install a patch on terrain.
    const composer=window.PlayerBodyTransformComposer;
    const roots=new Set([player,...(composer?.getVisualRoots?.()||[])]);
    const legs=composer?.getPlayerLegHandle?.();
    if(legs)roots.add(legs.group||legs);
    const isPlayerPart=mesh=>{for(let p=mesh;p&&p!==scene;p=p.parent)if(roots.has(p))return true;return false;};
    const materials=new Set();
    for (const sources of [portraits,getFeet()]) for(const mesh of sources) {
      if(!isPlayerPart(mesh))continue;
      for(const material of Array.isArray(mesh.material)?mesh.material:[mesh.material])
        if(patch(material)) materials.add(material);
    }
    lastMaterials=materials.size;
    if(!materials.size){lastReason='no compatible player materials';return null;}
    scopeActive=true;active.value=1;if(gpuNodes)gpuNodes.active.value=1;
    frames++;lastReason='active';
    return {
      // All slush must precede character color; no water order change in this pilot.
      surfaceFirst:item=>item.object?.userData?.environmentSurfaceMicroPlateau===true &&
        item.material?.userData?.environmentSurfaceMicroPlateauMaterial==='slush' &&
        item.material.transparent===true && item.material.depthWrite===false && item.material.depthTest!==false,
      end(){active.value=0;if(gpuNodes)gpuNodes.active.value=0;scopeActive=false;},
    };
  }
  window.SlushFragmentTint={setEnabled,prepare,snapshot:()=>({enabled,active:scopeActive,uploads,frames,materialCount,lastMaterials,wetTiles:lastWetTiles,origin:[origin.x,origin.y],reason:lastReason})};
})();
