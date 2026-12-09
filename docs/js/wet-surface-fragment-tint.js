(() => {
  'use strict';
  if (window.WetSurfaceFragmentTint) return;
  const THREE = window.THREE;
  if (!THREE) return;

  // Each tile stores its topology in an extra column and one RGBA32F texel
  // per original slush subcell. The spare column also holds water's quad
  // heights and its color/opacity in rows 1 and 2 of each tile.
  const TILES = 12, CELLS = 4, STRIDE = 5, WIDTH = TILES * STRIDE, HEIGHT = TILES * CELLS;
  const INVALID = -1e6;
  const WATER_TINT_GAIN = 1.75; // Preserve ordinary water tint in both shader backends.
  const SLUSH_TINT_RANGE = Object.freeze([0.82, 1.00]); // Per-pixel actor tint only; about 90% mean on the authored macro mask.
  const SLUSH_FALLBACK_ALPHA = Math.round(0.90 * 255); // Per-pixel actor tint while the physical cap mask loads.
  const heightData = new Float32Array(WIDTH * HEIGHT * 4);
  const tileSamples = new Float32Array(25);
  const MASK_SIZE = 128; // Matches the cap renderer's macro opacity texture.
  let atlas = null, mask = null, lastSourceMask = null;
  const origin = new THREE.Vector2(); // Origin of the current texture window.
  const active = {value:0}, atlasUniform = {value:null}, maskUniform = {value:null}, originUniform = {value:origin};
  const color = new THREE.Color(0x817c70); // Approximate the authored muddy RGB; retain the macro pattern with independent actor coverage.
  const colorUniform = {value:color};
  let enabled = false, scopeActive = false, scopeOpen = false, lastScene = null, revision = -1, uploads = 0, lastWetTiles = 0;
  let lastPortraitTargets = 0, lastPortraitPatched = 0, lastEarlyCovers = 0; // Mobile Pixel Probe, including dry sort-only frames.
  let frames = 0, materialCount = 0, lastMaterials = 0, lastReason = 'disabled';
  const patched = new WeakSet(); // Material lifetime stays with the owning avatar.
  let gpuNodes = null;
  let outlineScene = null, outlineRenderer = null; // Successful main preparation, consumed by the existing outline passes.
  const outlineVariants = new WeakMap(); // One lazy wet variant per original override material.
  let slushTiles = 0, waterTiles = 0; // Counts in the current atlas for Pixel Probe.
  let atlasWater = []; // Mesh and geometry identities used to detect water rebuilds and visibility changes.

  function ensureTextures() {
    if (atlas) return;
    atlas = new THREE.DataTexture(heightData,WIDTH,HEIGHT,THREE.RGBAFormat,THREE.FloatType);
    atlas.minFilter = atlas.magFilter = THREE.NearestFilter;
    atlas.generateMipmaps = false;
    atlas.flipY = false;
    atlasUniform.value = atlas;
    // Keep texture bindings stable even when the cap's asynchronous mask loads.
    mask = new THREE.DataTexture(new Uint8Array(MASK_SIZE * MASK_SIZE * 4).fill(SLUSH_FALLBACK_ALPHA),
      MASK_SIZE, MASK_SIZE, THREE.RGBAFormat);
    mask.minFilter = mask.magFilter = THREE.LinearFilter;
    mask.wrapS = mask.wrapT = THREE.RepeatWrapping;
    mask.generateMipmaps = false;
    mask.needsUpdate = true;
    maskUniform.value = mask;
  }

  function rebuild(source, water, scene, col, row) {
    const x = col - TILES/2, z = row - TILES/2;
    heightData.fill(INVALID);
    slushTiles = waterTiles = lastWetTiles = 0;
    if (source) for (let j=0;j<TILES;j++) for (let i=0;i<TILES;i++) {
      const n=source.sampleTile(x+i,z+j,tileSamples);
      if (n!==4&&n!==5) continue;
      slushTiles++;
      lastWetTiles++;
      const header=(j*CELLS*WIDTH+i*STRIDE+CELLS)*4; // Topology and conservative upper height in the same texel.
      heightData[header]=n;
      for(let k=0;k<n*n;k++) heightData[header+2]=Math.max(heightData[header+2],tileSamples[k]);
      for (let v=0;v<n-1;v++) for (let u=0;u<n-1;u++) {
        const dst = ((j*CELLS+v)*WIDTH+i*STRIDE+u)*4;
        const k = v*n+u;
        heightData[dst]=tileSamples[k];
        heightData[dst+1]=tileSamples[k+1];
        heightData[dst+2]=tileSamples[k+n];
        heightData[dst+3]=tileSamples[k+n+1];
      }
    }
    const writeWater = (tileCol, tileRow, y00, y10, y01, y11, alpha, r, g, b) => {
      const header = (((tileRow-z)*CELLS)*WIDTH+(tileCol-x)*STRIDE+CELLS)*4;
      const heights = header + WIDTH*4;
      const color = heights + WIDTH*4;
      if (!(alpha > 0) || ![y00,y10,y01,y11,r,g,b,alpha].every(Number.isFinite)) return false;
      // Conservative even if overlapping quads choose a different representative.
      heightData[header+2]=Math.max(heightData[header+2],y00,y10,y01,y11);
      if (heightData[color+3] > 0) {
        // Overlapping flood and local quads represent the upper exposed surface.
        if (y00+y10+y01+y11 < heightData[heights]+heightData[heights+1]+heightData[heights+2]+heightData[heights+3]) return true;
      } else {
        waterTiles++;
        if (heightData[header]<0) lastWetTiles++;
      }
      heightData[heights]=y00;
      heightData[heights+1]=y10;
      heightData[heights+2]=y01;
      heightData[heights+3]=y11;
      heightData[color]=r;
      heightData[color+1]=g;
      heightData[color+2]=b;
      heightData[color+3]=alpha;
      heightData[header+1]=1;
      return true;
    };
    atlasWater = water.map(mesh => {
      const u=mesh.material.uniforms; // Snapshot live appearance; animation time does not invalidate static height data.
      const s=u.uShallowColor.value,d=u.uDeepColor.value;
      return {mesh,geometry:mesh.geometry,material:mesh.material,opacity:u.uOpacity.value,
        sr:s.r,sg:s.g,sb:s.b,dr:d.r,dg:d.g,db:d.b};
    });
    for (const mesh of water) {
      const [left, top, right, bottom] = mesh.userData.hobunjiWaterTileFootprint.bounds;
      if (right<=x || bottom<=z || left>=x+TILES || top>=z+TILES) continue;
      window.MergedWaterRenderer.visitFragmentTiles(mesh,x,z,TILES,TILES,(col,row,y00,y10,y01,y11,alpha,r,g,b)=>{
        writeWater(col,row,y00,y10,y01,y11,alpha,r,g,b);
      });
    }
    origin.set(x,z);
    atlas.needsUpdate = true;
    lastScene=scene;revision=source?.revision;uploads++;
  }

  // Reuse the private atlas mask texture: remap once when the authored mask
  // changes, never modify the shared cap texture or add fragment math.
  function copySlushTintMask(source, target, range) {
    if (!source || source.length!==target.length) {
      target.fill(SLUSH_FALLBACK_ALPHA);
      return;
    }
    const low=range?.[0]??0.20, high=range?.[1]??0.85; // Source coverage endpoints, supplied by the cap owner.
    const span=high-low;
    for(let i=0;i<target.length;i+=4){
      const alpha=source[i+1]/255; // Green is the cap's physical opacity.
      const blend=span>0?Math.max(0,Math.min(1,(alpha-low)/span)):0.5;
      const value=alpha===0?0:Math.round(255*(SLUSH_TINT_RANGE[0]+(SLUSH_TINT_RANGE[1]-SLUSH_TINT_RANGE[0])*blend));
      target[i]=target[i+1]=target[i+2]=value;
      target[i+3]=255;
    }
  }

  function updateAtlas(renderer, source, water, scene, x, z) {
    ensureTextures();
    const col=Math.floor(x),row=Math.floor(z);
    // Hysteresis: a walk across one tile does not upload anything.
    const waterChanged = water.length!==atlasWater.length || water.some((mesh,i) => {
      const old=atlasWater[i];
      if(mesh!==old.mesh || mesh.geometry!==old.geometry || mesh.material!==old.material) return true;
      const u=mesh.material.uniforms,s=u.uShallowColor.value,d=u.uDeepColor.value;
      return u.uOpacity.value!==old.opacity || s.r!==old.sr || s.g!==old.sg || s.b!==old.sb ||
        d.r!==old.dr || d.g!==old.dg || d.b!==old.db;
    });
    if (scene!==lastScene || revision!==source?.revision || waterChanged ||
        col<origin.x+3 || col>=origin.x+TILES-3 || row<origin.y+3 || row>=origin.y+TILES-3) {
      rebuild(source,water,scene,col,row);
      // A static WebGPU render object can skip refreshing sampled bindings.
      // Upload the new pixels in place even when none of its material state changed.
      if (renderer.isWebGPURenderer && renderer.hasInitialized?.()) renderer.initTexture(atlas);
    }
    const sourceMask=source?.mask || null;
    if (sourceMask!==lastSourceMask) {
      lastSourceMask=sourceMask;
      copySlushTintMask(sourceMask?.image?.data,mask.image.data,source?.alphaRange);
      mask.needsUpdate=true;
      if (renderer.isWebGPURenderer && renderer.hasInitialized?.()) renderer.initTexture(mask);
    }
    return lastWetTiles>0;
  }

  const glslSample = `
    uniform float hobunjiWetActive;
    uniform sampler2D hobunjiWetHeights;
    uniform sampler2D hobunjiWetMask;
    uniform vec2 hobunjiWetOrigin;
    uniform vec3 hobunjiWetColor;
    varying vec3 hobunjiWetWorld;
    float hobunjiWetAxis(float p, float n) {
      if (n < 4.5) return p < 0.22 ? p/0.22 : p < 0.78 ? 1.0+(p-0.22)/0.56 : 2.0+(p-0.78)/0.22;
      return p < 0.22 ? p/0.22 : p < 0.5 ? 1.0+(p-0.22)/0.28
        : p < 0.78 ? 2.0+(p-0.5)/0.28 : 3.0+(p-0.78)/0.22;
    }
    float hobunjiWetHeight(vec4 h, vec2 t) {
      return h.x*(1.0-max(t.x,t.y))+h.w*min(t.x,t.y)
        +(t.y>=t.x?h.z:h.y)*abs(t.x-t.y);
    }
    bool hobunjiWetSample(out float submergedDepth, out vec4 tint) {
      submergedDepth=0.0;
      tint=vec4(0.0);
      if (hobunjiWetActive < 0.5) return false;
      vec2 tile=floor(hobunjiWetWorld.xz)-hobunjiWetOrigin;
      if (any(lessThan(tile,vec2(0.0))) || any(greaterThanEqual(tile,vec2(${TILES}.0)))) return false;
      vec2 base=tile*vec2(5.0,4.0), size=vec2(${WIDTH}.0,${HEIGHT}.0);
      vec2 header=base+vec2(4.5,0.5);
      vec3 kinds=texture2D(hobunjiWetHeights,header/size).rgb;
      // A triangle cannot rise higher than its highest vertex. Dry tiles and
      // dry upper-body pixels need no further texture fetch or tint math.
      if ((kinds.x < 3.5 && kinds.y < 0.5) || hobunjiWetWorld.y >= kinds.z) return false;
      vec2 f=fract(hobunjiWetWorld.xz);
      float slushY=-1e6;
      if (kinds.x > 3.5) {
        float n=kinds.x;
        vec2 q=vec2(hobunjiWetAxis(f.x,n),hobunjiWetAxis(f.y,n));
        vec2 cell=min(floor(q),vec2(n-2.0));
        vec4 h=texture2D(hobunjiWetHeights,(base+cell+0.5)/size);
        slushY=hobunjiWetHeight(h,q-cell);
        tint=vec4(hobunjiWetColor,texture2D(hobunjiWetMask,hobunjiWetWorld.xz/48.0).g);
      }
      float surfaceY=slushY;
      if (kinds.y > 0.5) {
        float waterY=hobunjiWetHeight(texture2D(hobunjiWetHeights,(header+vec2(0.0,1.0))/size),f);
        if (waterY >= slushY) {
          surfaceY=waterY;
          tint=texture2D(hobunjiWetHeights,(header+vec2(0.0,2.0))/size);
          tint.a=clamp(tint.a*${WATER_TINT_GAIN},0.0,1.0);
        }
      }
      submergedDepth=surfaceY-hobunjiWetWorld.y;
      return submergedDepth>0.0;
    }
  `;
  const glsl = glslSample + `
    vec3 hobunjiWetTint(vec3 rgb) {
      float submergedDepth;
      vec4 tint;
      if (!hobunjiWetSample(submergedDepth,tint)) return rgb;
      // Tint only; existing outline passes own the contour.
      return mix(rgb,tint.rgb,tint.a*smoothstep(0.0,0.012,submergedDepth));
    }
  `;

  // Shared sampling graph. The color and outline paths use the identical
  // surface triangulation, highest wet layer and opacity coverage.
  function withWetSample(activeNode, visit) {
    const { uniform, renderGroup, texture, positionWorld, floor, fract, vec2, vec4, float, min, max,
      abs, select, If }=THREE.TSL;
    if (!gpuNodes) {
      // Static converted materials may refresh only render-scoped bindings.
      // The scope flag must still reach those draws when a mode/pass changes.
      gpuNodes={
        active:uniform(active.value).setGroup(renderGroup),
        origin:uniform(origin).setGroup(renderGroup),
        atlas:texture(atlas),
        mask:texture(maskUniform.value),
        color:uniform(color),
      };
    }
    const n=gpuNodes;
    const tile=floor(positionWorld.xz).sub(n.origin);
    const axis=(p,width)=>select(p.lessThan(0.22),p.div(0.22),
      select(width.lessThan(4.5),
        select(p.lessThan(0.78),p.sub(0.22).div(0.56).add(1),p.sub(0.78).div(0.22).add(2)),
        select(p.lessThan(0.5),p.sub(0.22).div(0.28).add(1),
          select(p.lessThan(0.78),p.sub(0.5).div(0.28).add(2),p.sub(0.78).div(0.22).add(3)))));
    If((activeNode||n.active).greaterThan(0.5).and(tile.x.greaterThanEqual(0)).and(tile.y.greaterThanEqual(0))
      .and(tile.x.lessThan(TILES)).and(tile.y.lessThan(TILES)),()=>{
      const base=tile.mul(vec2(5,4)),size=vec2(WIDTH,HEIGHT);
      const header=base.add(vec2(4.5,0.5));
      const kinds=n.atlas.sample(header.div(size)).rgb.toVar();
      If(kinds.x.greaterThan(3.5).or(kinds.y.greaterThan(0.5)).and(positionWorld.y.lessThan(kinds.z)),()=>{
      const f=fract(positionWorld.xz);
      const surfaceY=float(INVALID).toVar(), tint=vec4(0).toVar();
      const height=(h,t)=>h.x.mul(max(t.x,t.y).oneMinus()).add(h.w.mul(min(t.x,t.y)))
        .add(select(t.y.greaterThanEqual(t.x),h.z,h.y).mul(abs(t.x.sub(t.y))));
      If(kinds.x.greaterThan(3.5),()=>{
        const q=vec2(axis(f.x,kinds.x),axis(f.y,kinds.x));
        const cell=min(floor(q),vec2(kinds.x.sub(2)));
        const h=n.atlas.sample(base.add(cell).add(0.5).div(size)).toVar();
        surfaceY.assign(height(h,q.sub(cell)));
        tint.assign(vec4(n.color,n.mask.sample(positionWorld.xz.div(48)).g));
      });
      If(kinds.y.greaterThan(0.5),()=>{
        const h=n.atlas.sample(header.add(vec2(0,1)).div(size)).toVar();
        const waterY=height(h,f).toVar();
        If(waterY.greaterThanEqual(surfaceY),()=>{
          surfaceY.assign(waterY);
          tint.assign(n.atlas.sample(header.add(vec2(0,2)).div(size)));
          tint.a.assign(min(max(tint.a.mul(WATER_TINT_GAIN),0),1));
        });
      });
      const submergedDepth=surfaceY.sub(positionWorld.y).toVar(); // Shared by the tint and outline clipping paths.
      visit(submergedDepth,tint);
      });
    });
  }

  function nodeTint(builder, base) {
    base();
    const { diffuseColor, smoothstep, mix }=THREE.TSL;
    withWetSample(null,(submergedDepth,tint)=>{
      const amount=smoothstep(0,0.012,submergedDepth).mul(tint.a);
      diffuseColor.rgb.assign(mix(diffuseColor.rgb,tint.rgb,amount));
    });
  }

  // Only the generated limb contour is clipped. PNG ink, terrain, trees and
  // target highlights never use these variants. No new pass or render target.
  function isLimbOutline(object) {
    const data=object?.userData;
    return data?.hobunjiProceduralHand===true || data?.hobunjiProceduralFoot===true;
  }
  const outlineClipGLSL=glslSample+`
    void hobunjiClipWetOutline() {
      float depth; vec4 tint;
      if (hobunjiWetSample(depth,tint) && tint.a>0.0) discard;
    }
  `;
  const worldVarying='varying vec3 hobunjiWetWorld;';
  const worldPositionGLSL=`
      vec4 wetPosition=vec4(transformed,1.0);
      #ifdef USE_INSTANCING
        wetPosition=instanceMatrix*wetPosition;
      #endif
      hobunjiWetWorld=(modelMatrix*wetPosition).xyz;
  `;
  function outlineUniforms(uniforms) {
    return Object.assign(uniforms,{hobunjiWetActive:{value:0},hobunjiWetHeights:atlasUniform,
      hobunjiWetMask:maskUniform,hobunjiWetOrigin:originUniform,hobunjiWetColor:colorUniform});
  }
  function nodeClipOutline() {
    const { If, Discard }=THREE.TSL;
    const limb=window.HobunjiNodePorts.fromDrawn(0,frame=>isLimbOutline(frame.object)?1:0);
    withWetSample(limb,(depth,tint)=>{
      If(depth.greaterThan(0).and(tint.a.greaterThan(0)),()=>{Discard();});
    });
  }
  function createWetOutline(original,renderer) {
    const shell=original.userData?.hobunjiGeneratedShellOutline===true;
    const screen=original.userData?.hobunjiScreenOutlineMask===true;
    if(!shell&&!screen)return original;
    let variant;
    if(renderer.isWebGPURenderer && THREE.TSL && window.HobunjiNodePorts?.enabled()){
      variant=original.clone();
      if(shell){
        // Keep the original thickness/fog slots and extruded vertex graph,
        // including the limb parity owner's temporary thickness edits.
        variant.uniforms=original.uniforms;
        variant.vertexNode=original.vertexNode;
        const colorNode=original.fragmentNode;
        variant.fragmentNode=THREE.TSL.Fn(()=>{nodeClipOutline();return colorNode;})();
      }else{
        window.HobunjiNodePorts.extend(variant,'setupDiffuseColor','wet-limb-outline-mask-v1',(builder,base)=>{
          base();nodeClipOutline();
        });
      }
    }else{
      if(shell){
        variant=original.clone();
        variant.uniforms=outlineUniforms({...original.uniforms});
        variant.vertexShader=original.vertexShader.replace('varying float vFogDepth;',worldVarying+'\nvarying float vFogDepth;')
          .replace('vec4 viewPos = mvMatrix * vec4(transformed, 1.0);',worldPositionGLSL+'\nvec4 viewPos = mvMatrix * vec4(transformed, 1.0);');
        variant.fragmentShader=outlineClipGLSL+original.fragmentShader.replace('void main() {','void main() { hobunjiClipWetOutline();');
      }else{
        // ShaderMaterial provides a true per-draw uniformsNeedUpdate path
        // even for consecutive draws of the same override. The unexpanded
        // position is the standard basic-material morph/skin/project chain.
        variant=new THREE.ShaderMaterial({
          side:original.side,depthWrite:original.depthWrite,depthTest:original.depthTest,depthFunc:original.depthFunc,
          skinning:true,morphTargets:true,
          uniforms:outlineUniforms({}),
          vertexShader:`
            ${worldVarying}
            #include <common>
            #include <morphtarget_pars_vertex>
            #include <skinning_pars_vertex>
            #include <logdepthbuf_pars_vertex>
            #include <clipping_planes_pars_vertex>
            void main() {
              #include <begin_vertex>
              #include <morphtarget_vertex>
              #include <skinbase_vertex>
              #include <skinning_vertex>
              ${worldPositionGLSL}
              #include <project_vertex>
              #include <logdepthbuf_vertex>
              #include <clipping_planes_vertex>
            }
          `,
          fragmentShader:outlineClipGLSL+`
            #include <logdepthbuf_pars_fragment>
            #include <clipping_planes_pars_fragment>
            void main(){
              #include <clipping_planes_fragment>
              hobunjiClipWetOutline();
              #include <logdepthbuf_fragment>
              gl_FragColor=vec4(1.0);
            }
          `,
        });
      }
      variant.onBeforeRender=function(renderer,scene,camera,geometry,object){
        this.uniforms.hobunjiWetActive.value=isLimbOutline(object)?1:0;
        this.uniformsNeedUpdate=true;
      };
    }
    variant.name=(original.name||'generated-outline')+'-wet-limbs';
    variant.userData={...original.userData}; // Preserve secondary-pass recognition and pose parity.
    return variant;
  }
  function outlineMaterial(original,scene,renderer) {
    const mode=window.HeldObjectRenderOrder?.getReplayMode?.();
    if(!original||!enabled||(mode&&mode!=='material')||outlineScene!==scene||outlineRenderer!==renderer||!lastWetTiles)return original;
    let variants=outlineVariants.get(original);
    if(!variants){variants={};outlineVariants.set(original,variants);}
    const key=renderer.isWebGPURenderer?'gpu':'gl';
    return variants[key] || (variants[key]=createWetOutline(original,renderer));
  }

  function patch(material) {
    if (!material?.isMeshBasicMaterial || material.transparent!==true || material.depthTest===false || material.colorWrite===false) return false;
    if (patched.has(material)) return true;
    const previous=material.onBeforeCompile;
    const originalKey=material.customProgramCacheKey?.call(material)||'';
    material.onBeforeCompile=function(shader,renderer) {
      previous?.call(this,shader,renderer);
      shader.uniforms.hobunjiWetActive=active;
      shader.uniforms.hobunjiWetHeights=atlasUniform;
      shader.uniforms.hobunjiWetMask=maskUniform;
      shader.uniforms.hobunjiWetOrigin=originUniform;
      shader.uniforms.hobunjiWetColor=colorUniform;
      shader.vertexShader=shader.vertexShader.replace('#include <common>','#include <common>\nvarying vec3 hobunjiWetWorld;')
        .replace('#include <project_vertex>','hobunjiWetWorld = (modelMatrix * vec4(transformed,1.0)).xyz;\n#include <project_vertex>');
      shader.fragmentShader=shader.fragmentShader.replace('#include <common>','#include <common>\n'+glsl)
        .replace('#include <specularmap_fragment>','diffuseColor.rgb = hobunjiWetTint(diffuseColor.rgb);\n#include <specularmap_fragment>'); // After authored ink/alpha policy, before outgoing RGB is calculated.
    };
    window.HobunjiNodePorts?.extend(material,'setupDiffuseColor','wet-surface-fragment-v8',nodeTint);
    const key=material.customProgramCacheKey;
    material.customProgramCacheKey=function(){return originalKey+'|'+(key?.call(this)||'')+'|wet-surface-fragment-v8';};
    material.needsUpdate=true;
    patched.add(material);
    materialCount++;
    return true;
  }

  function setScopeActive(value) {
    scopeActive=value;
    active.value=value ? 1 : 0;
    if (gpuNodes) gpuNodes.active.value=active.value;
  }

  function setEnabled(value) {
    value=value===true;
    if (value===enabled) return;
    enabled=value;scopeOpen=false;setScopeActive(false);
    outlineScene=outlineRenderer=null;
    lastScene=null;revision=-1;
    atlasWater=[];
    lastPortraitTargets=lastPortraitPatched=lastEarlyCovers=0;
    lastReason=enabled?'waiting for a wet surface':'disabled';
  }

  // Explicit live avatar references cover rig replacements and shoulder split cards
  // even if a portrait's material/name changed after the registry classified it.
  // No full scene or rig traversal; ordinary registered portraits already arrive visible.
  function collectPortraitTargets(scene, portraits) {
    const targets=new Set(portraits); // Registered humanoid and animal cards, not just player descendants.
    const add=mesh=>{
      if(!mesh?.isMesh || mesh.userData?.cloudForestAvatarDepthOccluder) return;
      for(let p=mesh;p;p=p.parent){
        if(p.visible===false) return;
        if(p===scene){targets.add(mesh);return;}
      }
    };
    const addAvatar=avatar=>{
      const group=avatar?.group;
      if(!group) return;
      add(group.userData?.neckRig?.skinnedPlane);
      add(avatar.frontPlane);add(avatar.backPlane);
      const assembly=group.userData?.portraitAssembly;
      for(const mesh of assembly?.children||[]) add(mesh);
      for(const mesh of group.children||[]) if(mesh.userData?.hobunjiShoulderSplitOverlay===true) add(mesh);
    };
    addAvatar(window.WorldPortraitLife?.getPlayerAvatar?.());
    const deps=window.Combat?.deps;
    for(const companion of deps?.companionObjects||[]) addAvatar(companion?.avatarRef);
    for(const pet of deps?.shoulderPetObjects||[]) addAvatar(pet?.avatarRef);
    return targets;
  }

  function prepare(renderer,scene,player,portraits,getParts,getCovers) {
    if (!enabled || scopeOpen) return null;
    outlineScene=outlineRenderer=null; // A failed/dry preparation cannot reuse last frame's outline atlas.
    lastPortraitTargets=lastPortraitPatched=lastEarlyCovers=0;
    if (scene!==lastScene) {lastScene=null;revision=-1;} // Do not retain an evicted scene when entering a dry or unsupported zone.
    if (!player || !renderer?.setTransparentSort) {
      lastReason=player ? 'transparent sorting unavailable' : 'waiting for player visual';
      return null;
    }
    // Legacy WebGL1 may lack float textures. Do not change ordering on unsupported backends.
    if (!window.HobunjiRenderer?.nodeMaterials && Number(THREE.REVISION)<160 &&
        renderer.capabilities?.isWebGL2!==true && !renderer.extensions?.has?.('OES_texture_float')) {
      lastReason='float textures unavailable';return null;
    }
    const source=window.EnvironmentSurfaceMicroPlateau?.slushFragmentSource?.(scene);
    const covers=getCovers?.()||[]; // All visible horizontal water/slush, not just atlas contributors.
    const water=window.MergedWaterRenderer?.visitFragmentTiles
      ? covers.filter(mesh=>mesh.userData?.mergedWaterStatKey&&mesh.userData?.hobunjiWaterTileFootprint) : [];
    if (!source && covers.length===0) {
      lastScene=null;revision=-1;atlasWater=[];
      waterTiles=slushTiles=lastWetTiles=lastMaterials=0;
      lastReason='no active water or slush';
      return null;
    }
    player.updateWorldMatrix?.(true,false);
    const m=player.matrixWorld?.elements;
    if (!Number.isFinite(m?.[12]) || !Number.isFinite(m?.[14])) {lastReason='unknown player position';return null;}
    const hasWetTiles=updateAtlas(renderer,source,water,scene,m[12],m[14]);
    const earlyCovers=new Set(covers); // Draw all horizontal covers before transparent actor color,
    // even when the player is nowhere near them. The old empty-atlas exit let distant water
    // paint over dry portraits, exactly the camera-space failure this mode is meant to prevent.
    lastEarlyCovers=earlyCovers.size;
    const materials=new Set();
    if(hasWetTiles){
      const patchMesh=mesh=>{
        let found=false;
        for(const material of Array.isArray(mesh.material)?mesh.material:[mesh.material])
          if(patch(material)){materials.add(material);found=true;}
        return found;
      };
      const portraitTargets=collectPortraitTargets(scene,portraits);
      lastPortraitTargets=portraitTargets.size;
      for(const mesh of portraitTargets) if(patchMesh(mesh)) lastPortraitPatched++;
      // Preserve the local gear/feet budget. Portraits of independent companions
      // are NOT required to belong to the player's transform composer.
      const composer=window.PlayerBodyTransformComposer;
      const roots=new Set([player,...(composer?.getVisualRoots?.()||[])]);
      const legs=composer?.getPlayerLegHandle?.();
      if(legs)roots.add(legs.group||legs);
      const isPlayerPart=mesh=>{for(let p=mesh;p&&p!==scene;p=p.parent)
        if(roots.has(p)||roots.has(p.userData?.hobunjiHeldPortraitOwner))return true;return false;};
      for(const parts of getParts()) for(const mesh of parts)
        if(!portraitTargets.has(mesh)&&isPlayerPart(mesh)) patchMesh(mesh);
    }
    lastMaterials=materials.size;
    if(hasWetTiles&&materials.size>0){outlineScene=scene;outlineRenderer=renderer;}
    scopeOpen=true;
    setScopeActive(hasWetTiles&&materials.size>0);
    frames++;
    lastReason=scopeActive?'active':hasWetTiles?'sort only: no compatible materials':'sort only: no covered local tiles';
    return {
      // A foreground river without a local atlas entry must still precede portrait color.
      // No tint is applied outside the atlas or above the exact surface.
      surfaceFirst:item=>item.material?.transparent===true && item.material.depthWrite===false && item.material.depthTest!==false &&
        (earlyCovers.has(item.object) || (source && item.object?.userData?.environmentSurfaceMicroPlateau===true &&
         item.material.userData?.environmentSurfaceMicroPlateauMaterial==='slush')),
      end(){scopeOpen=false;setScopeActive(false);},
    };
  }
  // Only called by Pixel Probe on a tap. No per-frame hook, allocation or
  // readback during ordinary gameplay. Record actual submission order, rather
  // than inferring it from renderOrder or registry membership.
  function beginDrawTrace(renderer) {
    const gpu=renderer?.isWebGPURenderer===true;
    const key=gpu?'_renderObjectDirect':'renderBufferDirect';
    const original=renderer?.[key];
    if(typeof original!=='function') return null;
    const records=new Map(), waterPasses=new Map(); // One captured frame; bounded metadata, no live mesh references.
    let sequence=0,dropped=0,finished=false,error=null;
    function trace(...args){
      const object=args[gpu?0:4],material=args[gpu?1:3];
      try{
        const n=++sequence;
        if(object&&material){
          const pass=window.WorldRenderPipeline?.currentPass?.()||'unknown';
          const data=object.userData||{};
          const wet=!!(data.mergedWaterStatKey||data.waterSurfaceRole||data.waterfallSurfaceHeightMode||data.waterfallTexture||
            material.userData?.environmentSurfaceMicroPlateauMaterial==='slush');
          const color=material.colorWrite!==false;
          const activeMaterial=patched.has(material)||String(material.customProgramCacheKey?.call(material)||'').includes('wet-surface-fragment-v');
          const entry={draw:n,pass,scope:scopeOpen,wetShader:activeMaterial,tintActive:scopeActive,
            material:material.name||material.type||'',transparent:material.transparent===true,
            depthWrite:material.depthWrite!==false,depthTest:material.depthTest!==false,color,
            order:object.renderOrder,skinned:object.isSkinnedMesh===true};
          if(wet&&color){
            let summary=waterPasses.get(pass);
            if(!summary)waterPasses.set(pass,summary={count:0,first:n,last:n,examples:[]});
            summary.count++;summary.last=n;
            if(summary.examples.length<8)summary.examples.push({id:object.id,name:object.name,...entry});
          }
          let record=records.get(object.id);
          if(!record&&records.size<12000){record={id:object.id,name:object.name||'',draws:[]};records.set(object.id,record);}
          if(record&&record.draws.length<8)record.draws.push(entry);
          else dropped++;
        }
      }catch(e){error=String(e?.message||e);}
      return original.apply(this,args);
    }
    renderer[key]=trace;
    return ()=>{
      if(finished)return null;
      finished=true;
      if(renderer[key]===trace)renderer[key]=original;
      const state=snapshot();
      return {state,sequence,dropped,error,waterPasses:Object.fromEntries(waterPasses),records};
    };
  }

  // Raycaster uses the world geometry at the probe position; this is a CPU
  // comparison against the exact packed tile (not a claim about GPU varyings).
  function inspectPoint(point){
    if(!lastWetTiles||!point||![point.x,point.y,point.z].every(Number.isFinite))return {status:'no local wet tiles'};
    const col=Math.floor(point.x),row=Math.floor(point.z),i=col-origin.x,j=row-origin.y;
    if(i<0||j<0||i>=TILES||j>=TILES)return {status:'outside atlas',tile:[col,row]};
    const header=((j*CELLS*WIDTH+i*STRIDE+CELLS)*4);
    const n=heightData[header],water=heightData[header+1]>0.5;
    if(n<3.5&&!water)return {status:'dry tile',tile:[col,row]};
    const x=point.x-col,z=point.z-row;
    const height=(k,a,b)=>heightData[k]*(1-Math.max(a,b))+heightData[k+3]*Math.min(a,b)+heightData[k+(b>=a?2:1)]*Math.abs(a-b);
    let slushY=INVALID,waterY=INVALID;
    if(n>3.5){
      const axis=p=>p<.22?p/.22:n<4.5?(p<.78?1+(p-.22)/.56:2+(p-.78)/.22):
        (p<.5?1+(p-.22)/.28:p<.78?2+(p-.5)/.28:3+(p-.78)/.22);
      const u=axis(x),v=axis(z),a=Math.min(Math.floor(u),n-2),b=Math.min(Math.floor(v),n-2);
      slushY=height(((j*CELLS+b)*WIDTH+i*STRIDE+a)*4,u-a,v-b);
    }
    if(water)waterY=height(header+WIDTH*4,x,z);
    const surfaceY=Math.max(slushY,waterY);
    return {status:point.y<surfaceY?'submerged':'above surface',tile:[col,row],worldY:point.y,surfaceY,
      maxY:heightData[header+2],kind:waterY>=slushY?'water':'slush'};
  }

  function formatTrace(trace,hits){
    if(!trace)return null;
    const unique=new Set(), selected=[];
    for(const hit of hits||[]){
      const object=hit.object;
      if(!object||unique.has(object.id))continue;
      unique.add(object.id);
      if(selected.length>=24)break;
      const p=hit.point;
      selected.push({id:object.id,name:object.name,point:p?[p.x,p.y,p.z]:null,
        atlas:inspectPoint(p),native:trace.records.get(object.id)||null});
    }
    return {state:trace.state,sequence:trace.sequence,dropped:trace.dropped,error:trace.error,
      waterPasses:trace.waterPasses,hits:selected};
  }

  function snapshot(){return {enabled,active:scopeActive,uploads,frames,materialCount,lastMaterials,portraitTargets:lastPortraitTargets,portraitPatched:lastPortraitPatched,earlyCovers:lastEarlyCovers,wetTiles:lastWetTiles,waterTiles,slushTiles,origin:[origin.x,origin.y],reason:lastReason};}
  window.WetSurfaceFragmentTint={setEnabled,prepare,snapshot,beginDrawTrace,formatTrace,outlineMaterial};
})();
