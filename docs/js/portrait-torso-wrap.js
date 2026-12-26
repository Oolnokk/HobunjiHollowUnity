// Portrait torso wrap (window.HobunjiPortraitTorsoWrap).
//
// Curves a character portrait in DEPTH ONLY so it reads as a rounded body instead
// of an infinitely thin card: its sides bend away from the camera, a little more
// around the shoulder line. The head curves with the body by default (`head`: a
// flat head over a curved torso folds visibly at the neck on wide-headed species).
// Straight on, nothing moves on screen; from an angle the 3D hands come out of the
// side of a rounded torso instead of piercing a flat sheet. The overwear wing mask
// (js/overwear-hand-occlusion.js) tests against the same curved surface.
//
// One shape, three consumers that must agree:
//   * GPU: a vertex-shader offset on the portrait materials (chained
//     onBeforeCompile, like the shared-face mirror in png-plane-avatar.js), added in
//     bind space before skinning so the spine, breathing and lean carry it. Clones
//     (fades, depth occluders) keep it. Frozen portraits (pre-skinned NPC bakes)
//     run the same shader on their baked positions.
//   * CPU: PNGPlaneAvatar.resolveSkinnedPixelWorldPosition and the shoulder-pet
//     perch sampler add the same offset, so hand shoulders, perched pets and other
//     portrait landmarks stay on the curved surface.
//   * Lab: tools/camera-geometry-lab tunes the parameters live.
//
// Which way is "away from the camera" flips with the side of the card being seen.
// The flip is smoothed over |facing| < 0.35 (about 70°–110° from the card normal),
// inside the 40° edge-on band the game's facing deadzone never shows, so in play
// it only ever changes while a character is turned through that band.
//
// Cost: a few ALU ops per portrait vertex (~180 vertices at the default density);
// on the CPU one short formula per landmark sample. No per-frame CPU geometry work.
// WebGPU: not ported yet (the node path draws the portrait flat).
// Multiplayer: presentation only, from the local camera; each client curves for its own view.
//
// Shrinkwrap spheres (js/portrait-shrinkwrap.js) stack on the curve in the same formula:
// vertices under a sphere are pulled onto its camera-facing cap, nearby ones partway.
(function(global){
  'use strict';
  if(global.HobunjiPortraitTorsoWrap)return;
  // Fractions of portrait height (depth, curl) and width (radius).
  const DEFAULTS=Object.freeze({enabled:true,depth:.05,radius:.3,curl:.03,head:1}); // head: share of the curve kept above the neck (0 = flat head).
  const FLIP_BAND=.35; // |facing| below this blends the bend direction through zero.
  const params={...DEFAULTS};
  const stateByMaterial=new WeakMap(); // Portrait material (or clone) -> its portrait's shape state.
  const frozenByMaterial=new WeakMap(); // Ghost-only copies of the canonical shape uniforms; no references to live actors.
  const stateByMesh=new WeakMap();
  const layerByMaterial=new WeakMap(); // Child head-layer material -> {joint,x,y}: the head-scale bone and its pivot (js/portrait-head-layers.js).
  const patched=new WeakSet();
  const stats={portraits:0,materials:0,cpuSamples:0};
  const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));
  const smooth=(a,b,x)=>{const t=clamp((x-a)/(b-a),0,1);return t*t*(3-2*t);};

  function cameraPosition(){
    return global.SharedAttackPose?.getCameraPosition?.()||global.PerpRotation?.liveCameraPosition?.()||null;
  }
  // +1 when the camera sees the portrait's front (+Z), -1 its back, blended near edge-on.
  function bendSign(mesh){
    const cam=cameraPosition(),e=mesh?.matrixWorld?.elements;
    if(!cam||!e)return 1;
    const nx=e[8],ny=e[9],nz=e[10],nl=Math.hypot(nx,ny,nz);
    const dx=cam.x-e[12],dy=cam.y-e[13],dz=cam.z-e[14],dl=Math.hypot(dx,dy,dz);
    if(!(nl>1e-9)||!(dl>1e-9))return 1;
    return smooth(-FLIP_BAND,FLIP_BAND,(nx*dx+ny*dy+nz*dz)/(nl*dl))*2-1;
  }
  // Depth offset (mesh-local z) at a bind-space point; the shader below is the same formula.
  function shapeAt(s,x,y){
    const H=s.height,u=(x-s.centerX)/(Math.max(1e-6,params.radius)*s.width),f=u*u/(1+.35*u*u);
    const above=smooth(s.neckY-.04*H,s.neckY+.04*H,y),t=(y-s.shoulderY)/(.1*H);
    return -H*f*(params.depth*(1-(1-params.head)*above)+params.curl*(1-above)*Math.exp(-t*t));
  }
  // One shrinkwrap sphere t = [x, y, z, r, strength] applied to depth z at (x, y); the shader's hobunjiShrinkwrap.
  function sphereZ(z,x,y,t,falloff,sign){
    if(!(t[4]>0))return z;
    const d=Math.hypot(x-t[0],y-t[1]),h=Math.sqrt(Math.max(0,t[3]*t[3]-d*d));
    const influence=t[4]*(1-smooth(t[3],t[3]+falloff,d));
    return z+(t[2]+sign*h-z)*influence;
  }
  const spheresOf=s=>global.HobunjiPortraitShrinkwrap?.spheresFor?.(s)||null;
  // Full surface depth: the curve, then the shrinkwrap spheres. `sign` is the camera side (bendSign).
  function surfaceZ(s,x,y,sign){
    let z=params.enabled?shapeAt(s,x,y)*sign:0;
    const spheres=spheresOf(s);
    if(spheres){z=sphereZ(z,x,y,spheres.s[0],spheres.falloff,sign);z=sphereZ(z,x,y,spheres.s[1],spheres.falloff,sign);}
    return z;
  }
  function offsetZ(mesh,x,y){
    const s=stateByMesh.get(mesh);
    if(!s)return 0;
    return surfaceZ(s,x,y,bendSign(mesh));
  }
  // A number that changes whenever the surface does (view side, tuning, spheres); 0 when it is flat.
  // CPU caches of skinned landmarks (png-plane-avatar.js anchor tracker) recompute on a change.
  function stateKey(mesh){
    const s=stateByMesh.get(mesh);
    if(!s)return 0;
    const sign=bendSign(mesh),spheres=spheresOf(s);
    let key=params.enabled?sign*(1+params.depth+3*params.curl+7*params.radius+11*params.head):0;
    if(spheres){
      key+=13*sign+17*spheres.falloff;
      spheres.s.forEach((t,i)=>{key+=(i+1)*(t[0]*1.3+t[1]*1.7+t[2]*2.1+t[3]*2.9+t[4]*3.7);});
    }
    return key;
  }
  // Adds the offset at bind point (x, y) to a world-space sample of `mesh`'s surface.
  function addWorldOffset(mesh,x,y,out){
    const z=offsetZ(mesh,x,y);
    if(!z||!out)return out;
    const e=mesh.matrixWorld.elements; // Local +Z in world, including the mesh's scale.
    out.x+=e[8]*z;out.y+=e[9]*z;out.z+=e[10]*z;
    stats.cpuSamples++;
    return out;
  }

  // The GLSL shape: the portrait shader uses it, and so does the overwear mask's depth test
  // (js/overwear-hand-occlusion.js), so the two can never disagree about where the surface is.
  const GLSL=[
    'uniform vec4 hobunjiTorsoWrapA; // centre x, 1/(radius*width), neck y, shoulder y',
    'uniform vec4 hobunjiTorsoWrapB; // height, depth*sign, curl*sign, head share',
    'uniform vec4 hobunjiTorsoWrapS0; // shrinkwrap sphere 0 (left): centre xyz, radius',
    'uniform vec4 hobunjiTorsoWrapS1; // shrinkwrap sphere 1 (right)',
    'uniform vec4 hobunjiTorsoWrapSW; // strength 0, strength 1, falloff, camera side',
    'float hobunjiShrinkwrap( float z, vec2 p, vec4 s, float w ) {',
    '\tif ( w <= 0.0 ) return z;',
    '\tfloat d = length( p - s.xy );',
    '\tfloat h = sqrt( max( 0.0, s.w * s.w - d * d ) );',
    '\tfloat influence = w * ( 1.0 - smoothstep( s.w, s.w + max( hobunjiTorsoWrapSW.z, 1e-4 ), d ) );',
    '\treturn mix( z, s.z + hobunjiTorsoWrapSW.w * h, influence );',
    '}',
    'float hobunjiTorsoCurveZ( vec2 p ) {',
    '\tif ( hobunjiTorsoWrapB.y == 0.0 && hobunjiTorsoWrapB.z == 0.0 ) return 0.0;',
    '\tfloat H = hobunjiTorsoWrapB.x;',
    '\tfloat u = ( p.x - hobunjiTorsoWrapA.x ) * hobunjiTorsoWrapA.y;',
    '\tfloat f = u * u / ( 1.0 + 0.35 * u * u );',
    '\tfloat above = smoothstep( hobunjiTorsoWrapA.z - 0.04 * H, hobunjiTorsoWrapA.z + 0.04 * H, p.y );',
    '\tfloat t = ( p.y - hobunjiTorsoWrapA.w ) / ( 0.1 * H );',
    '\treturn - H * f * ( hobunjiTorsoWrapB.y * ( 1.0 - ( 1.0 - hobunjiTorsoWrapB.w ) * above ) + hobunjiTorsoWrapB.z * ( 1.0 - above ) * exp( - t * t ) );',
    '}',
    'float hobunjiTorsoWrapZ( vec2 p ) {',
    '\tfloat z = hobunjiTorsoCurveZ( p );',
    '\tz = hobunjiShrinkwrap( z, p, hobunjiTorsoWrapS0, hobunjiTorsoWrapSW.x );',
    '\treturn hobunjiShrinkwrap( z, p, hobunjiTorsoWrapS1, hobunjiTorsoWrapSW.y );',
    '}',
  ].join('\n');
  const LAYER_UNIFORM='uniform vec4 hobunjiTorsoWrapMap; // Bind xy -> posed body-plane xy (scale.xy, offset.zw); identity except on child head layers.\n'
    +'#ifdef USE_SKINNING\n#define HOBUNJI_WRAP_XY mix( transformed.xy, transformed.xy * hobunjiTorsoWrapMap.xy + hobunjiTorsoWrapMap.zw, skinWeight.z )\n' // Weight slot z is the head-scale bone (png-plane-avatar.js).
    +'#else\n#define HOBUNJI_WRAP_XY transformed.xy\n#endif\n';
  const VERTEX_APPLY='transformed.z += hobunjiTorsoWrapZ( HOBUNJI_WRAP_XY ); // Portrait torso wrap (js/portrait-torso-wrap.js), bind space.\n';
  function injectVertex(source){
    for(const anchor of ['#include <skinning_vertex>','#include <project_vertex>']){
      if(source.includes(anchor))return LAYER_UNIFORM+GLSL+'\n'+source.replace(anchor,VERTEX_APPLY+anchor);
    }
    return null;
  }
  function writeA(s,A){return s?A.set(s.centerX,1/(Math.max(1e-6,params.radius)*s.width),s.neckY,s.shoulderY):A.set(0,0,0,0);}
  function writeB(s,B){
    if(!s||!params.enabled)return B.set(1,0,0,0);
    const sign=bendSign(s.mesh);
    return B.set(s.height,params.depth*sign,params.curl*sign,params.head);
  }
  // Sphere uniforms (S0, S1: centre + radius; SW: strengths, falloff, camera side). Zero strength = off.
  function writeSpheres(s,S0,S1,SW){
    const spheres=s&&spheresOf(s);
    if(!spheres){SW.set(0,0,1e-4,1);return false;}
    const a=spheres.s[0],b=spheres.s[1];
    S0.set(a[0],a[1],a[2],a[3]);S1.set(b[0],b[1],b[2],b[3]);
    SW.set(a[4],b[4],spheres.falloff,bendSign(s.mesh));
    return true;
  }
  // Fills the shape uniforms for `mesh` (for other shaders that test against the wrapped surface).
  // Returns true when the surface is not flat. S0/S1/SW are optional (no spheres without them).
  function shaderValues(mesh,A,B,S0,S1,SW){
    const s=stateByMesh.get(mesh);
    writeA(s,A);writeB(s,B);
    const spheres=!!(S0&&S1&&SW&&writeSpheres(s,S0,S1,SW));
    return !!(s&&(params.enabled||spheres));
  }
  // A head layer is scaled after the curve is added, so it must read the curve where its pixels end up on the body plane.
  function writeMap(layer,M){
    if(!layer)return M.set(1,1,0,0);
    const s=layer.joint.scale,p=layer.joint.position;
    return M.set(s.x,s.y,layer.x*(1-s.x)+p.x,layer.y*(1-s.y)+p.y);
  }
  function patchMaterial(THREE,material){
    if(!material||patched.has(material))return material;
    patched.add(material);stats.materials++;
    const A=new THREE.Vector4(),B=new THREE.Vector4(),S0=new THREE.Vector4(),S1=new THREE.Vector4(),SW=new THREE.Vector4(),M=new THREE.Vector4();
    const previous=material.onBeforeCompile;
    material.onBeforeCompile=function torsoWrapCompile(shader,renderer){
      previous?.call(this,shader,renderer);
      const owner=this,next=injectVertex(shader.vertexShader);
      if(!next)return;
      shader.vertexShader=next;
      // Read on every uniform upload: the bend sign follows the live camera without a per-frame hook.
      shader.uniforms.hobunjiTorsoWrapA={get value(){return frozenByMaterial.get(owner)?.[0]||writeA(stateByMaterial.get(owner),A);}};
      shader.uniforms.hobunjiTorsoWrapB={get value(){return frozenByMaterial.get(owner)?.[1]||writeB(stateByMaterial.get(owner),B);}};
      shader.uniforms.hobunjiTorsoWrapMap={get value(){return writeMap(layerByMaterial.get(owner),M);}};
      const spheres=()=>{writeSpheres(stateByMaterial.get(owner),S0,S1,SW);};
      shader.uniforms.hobunjiTorsoWrapS0={get value(){const f=frozenByMaterial.get(owner);if(f)return f[2];spheres();return S0;}};
      shader.uniforms.hobunjiTorsoWrapS1={get value(){const f=frozenByMaterial.get(owner);if(f)return f[3];spheres();return S1;}}; // spheresFor caches, so three calls cost one blend.
      shader.uniforms.hobunjiTorsoWrapSW={get value(){const f=frozenByMaterial.get(owner);if(f)return f[4];spheres();return SW;}};
    };
    const previousKey=material.customProgramCacheKey;
    material.customProgramCacheKey=function torsoWrapCacheKey(){
      return 'hobunji-torso-wrap|'+(previousKey?previousKey.call(this):'');
    };
    const baseClone=material.clone; // Material.copy drops onBeforeCompile: clones (fades, depth occluders) re-enable it.
    if(typeof baseClone==='function')material.clone=function torsoWrapClone(){
      const copy=patchMaterial(THREE,baseClone.call(this)),s=stateByMaterial.get(this);
      if(s)stateByMaterial.set(copy,s);
      const layer=layerByMaterial.get(this);if(layer)layerByMaterial.set(copy,layer);
      const frozen=frozenByMaterial.get(this);if(frozen)frozenByMaterial.set(copy,frozen.map(v=>v.clone()));
      return copy;
    };
    material.needsUpdate=true;
    return material;
  }
  // Afterimages freeze the source's current depth curve and sphere blend.
  // Reuse the exact shader formula, but do not let a detached ghost follow a
  // later camera turn, shape edit or the live portrait's material state.
  function freezeMaterialPose(THREE,source,material){
    if(!stateByMesh.has(source)||!material||!THREE?.Vector4)return false;
    patchMaterial(THREE,material);
    let frozen=frozenByMaterial.get(material);
    if(!frozen){frozen=Array.from({length:5},()=>new THREE.Vector4());frozenByMaterial.set(material,frozen);}
    shaderValues(source,...frozen);stateByMaterial.delete(material);
    return true;
  }
  // Called by png-plane-avatar.js for every skinned humanoid portrait it builds.
  // dims: {width, height, neckY, shoulderY, centerX} in the mesh's local units.
  function attach(THREE,mesh,dims={}){
    if(!THREE?.Vector4||!mesh)return false;
    const width=Number(dims.width),height=Number(dims.height);
    if(!(width>0)||!(height>0))return false;
    const neckY=Number.isFinite(Number(dims.neckY))?Number(dims.neckY):height*.25;
    const state={mesh,width,height,neckY,
      shoulderY:Number.isFinite(Number(dims.shoulderY))?Number(dims.shoulderY):neckY-.08*height,
      centerX:Number.isFinite(Number(dims.centerX))?Number(dims.centerX):0};
    if(!stateByMesh.has(mesh))stats.portraits++;
    stateByMesh.set(mesh,state);
    for(const material of [].concat(mesh.material||[])){patchMaterial(THREE,material);stateByMaterial.set(material,state);}
    return true;
  }
  // An extra portrait plane (js/portrait-head-layers.js) on `base`'s surface. `layer` {joint,x,y}: it scales with that bone around (x,y).
  function attachLayer(THREE,mesh,base,layer=null){
    const state=stateByMesh.get(base);
    if(!state||!mesh)return false;
    stateByMesh.set(mesh,state); // One shape, one camera side for the whole stack.
    for(const material of [].concat(mesh.material||[])){patchMaterial(THREE,material);stateByMaterial.set(material,state);if(layer)layerByMaterial.set(material,layer);}
    return true;
  }
  function setParams(next={}){
    if('enabled' in next)params.enabled=next.enabled!==false;
    if(Number.isFinite(Number(next.depth)))params.depth=clamp(Number(next.depth),0,.3);
    if(Number.isFinite(Number(next.radius)))params.radius=clamp(Number(next.radius),.05,1);
    if(Number.isFinite(Number(next.curl)))params.curl=clamp(Number(next.curl),0,.3);
    if(Number.isFinite(Number(next.head)))params.head=clamp(Number(next.head),0,1);
    return {...params};
  }

  global.HobunjiPortraitTorsoWrap=Object.freeze({
    DEFAULTS,GLSL,attach,attachLayer,setParams,shaderValues,freezeMaterialPose,getParams:()=>({...params}),
    offsetZ,addWorldOffset,bendSign,stateKey,isAttached:mesh=>stateByMesh.has(mesh),
    shapeOf:mesh=>stateByMesh.get(mesh)||null, // Read-only per-portrait dims (lab gizmos).
    debug:()=>({...params,...stats}),
  });
})(typeof window==='undefined'?globalThis:window);
