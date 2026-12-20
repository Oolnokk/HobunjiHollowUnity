// GPU-rendered projectile comet ribbons. One small ring of centerline samples
// per projectile; vertex shaders reconstruct the original tapered color lanes.
// This is a purely visual effect; trajectory and swept collision stay on the CPU.
(() => {
  'use strict';
  const CAP = 14, POOL_LIMIT = 16;
  const pool = []; // Detached buffer/material pairs, never live scene or projectile references.
  const stats = {created:0,reused:0,overflowDisposals:0,samplesWritten:0,vertexWritesAvoided:0};
  function makeMaterial(samples, params) {
    const options = {transparent:true,opacity:.86,depthWrite:false,blending:THREE.AdditiveBlending,side:THREE.DoubleSide,fog:false};
    const tsl = THREE.TSL;
    if(window.HobunjiRenderer?.nodeMaterials && THREE.MeshBasicNodeMaterial && tsl?.uniformArray){
      const {uniformArray,uniform,attribute,int,float,vec2,vec3,varying} = tsl;
      const trail = uniformArray(samples,'vec3'); // One buffer of 14 position samples, not duplicating positions for each color lane.
      const state = uniform(params); // (oldest sample index, sample count, half-width at tip).
      const spec=attribute('trailSpec','vec3'); // Sample ordinal, lane offset in widths, signed edge.
      const last=state.y.sub(1);
      const sample=k=>trail.element(int(state.x.add(k).mod(float(CAP))));
      const center=sample(spec.x);
      const before=sample(spec.x.sub(1).max(0));
      const after=sample(spec.x.add(1).min(last));
      const delta=after.sub(before);
      const perpendicular=vec2(delta.z.negate(),delta.x).div(vec2(delta.x,delta.z).length().max(1e-12));
      const u=spec.x.div(last.max(1));
      const offset=state.z.mul(spec.y.add(spec.z.mul(u.mul(.82).add(.18))));
      const material=new THREE.MeshBasicNodeMaterial(options);
      material.positionNode=center.add(vec3(perpendicular.x.mul(offset),float(0),perpendicular.y.mul(offset)));
      material.colorNode=varying(attribute('trailTint','vec3').mul(u.mul(u).mul(.95).add(.05)));
      return {material,backend:'TSL'};
    }
    const material=new THREE.MeshBasicMaterial(options);
    // Same equations as the TSL path and previous CPU extrusion. Dynamic
    // indexing happens in the vertex stage, where WebGL2 supports it.
    material.onBeforeCompile=shader=>{
      shader.uniforms.combatTrailSamples={value:samples};
      shader.uniforms.combatTrailParams={value:params};
      shader.vertexShader=`attribute vec3 trailSpec; attribute vec3 trailTint; uniform vec3 combatTrailSamples[${CAP}]; uniform vec3 combatTrailParams; varying vec3 vCombatTrailTint;\n`+
        shader.vertexShader.replace('#include <begin_vertex>',`
          float last = combatTrailParams.y - 1.0;
          int slot = int(mod(combatTrailParams.x + trailSpec.x, ${CAP}.0));
          int prior = int(mod(combatTrailParams.x + max(0.0, trailSpec.x-1.0), ${CAP}.0));
          int next = int(mod(combatTrailParams.x + min(last, trailSpec.x+1.0), ${CAP}.0));
          vec3 center = combatTrailSamples[slot];
          vec3 tangent = combatTrailSamples[next] - combatTrailSamples[prior];
          vec2 perp = vec2(-tangent.z,tangent.x) / max(length(tangent.xz),0.000000000001);
          float u = trailSpec.x / max(1.0,last);
          float offset = combatTrailParams.z * (trailSpec.y + trailSpec.z * (0.18 + 0.82*u));
          vec3 transformed = center + vec3(perp.x*offset,0.0,perp.y*offset);
          vCombatTrailTint = trailTint * (0.05 + 0.95*u*u);
        `);
      shader.fragmentShader='varying vec3 vCombatTrailTint;\n'+shader.fragmentShader.replace('#include <color_fragment>','#include <color_fragment>\n diffuseColor.rgb *= vCombatTrailTint;');
    };
    material.customProgramCacheKey=()=> 'hobunji-projectile-trail-v1';
    return {material,backend:'GLSL'};
  }
  function newBuffers(lanes) {
    const geometry=new THREE.BufferGeometry();
    const stride=lanes*2, vertices=CAP*stride;
    const spec=new Float32Array(vertices*3),tint=new Float32Array(vertices*3),indices=[];
    // Immutable topology and sample/lane coordinates. Only centerline uniforms
    // move per frame; tint is uploaded once when a pooled ribbon is acquired.
    for(let i=0;i<CAP;i++)for(let lane=0;lane<lanes;lane++) {
      const v=i*stride+lane*2,offset=(lane-(lanes-1)/2)*1.45;
      spec.set([i,offset,-1,i,offset,1],v*3);
      if(i<CAP-1)indices.push(v,v+1,v+stride,v+1,v+stride+1,v+stride);
    }
    geometry.setAttribute('position',new THREE.BufferAttribute(new Float32Array(vertices*3),3)); // Required Mesh position stream; shader provides the real position.
    geometry.setAttribute('trailSpec',new THREE.BufferAttribute(spec,3));
    geometry.setAttribute('trailTint',new THREE.BufferAttribute(tint,3));
    geometry.setIndex(indices);
    const samples=Array.from({length:CAP},()=>new THREE.Vector3()),params=new THREE.Vector3(0,0,0);
    const {material,backend}=makeMaterial(samples,params);
    stats.created++;
    return {geometry,material,backend,samples,params,lanes};
  }
  function create(scene, colorEntries, width, renderOrder, x,y,z){
    if(!scene || !colorEntries.length)return null;
    const lanes=colorEntries.length;
    const i=pool.findIndex(b=>b.lanes===lanes);
    const buffer=i<0?newBuffers(lanes):pool.splice(i,1)[0];
    if(i>=0)stats.reused++;
    const {geometry,material,samples,params}=buffer;
    const tint=geometry.getAttribute('trailTint');
    const color=new THREE.Color();
    for(let lane=0;lane<lanes;lane++){
      color.set(colorEntries[lane].color);
      for(let j=0;j<CAP;j++){
        const v=(j*lanes+lane)*2;
        tint.setXYZ(v,color.r,color.g,color.b);tint.setXYZ(v+1,color.r,color.g,color.b);
      }
    }
    tint.needsUpdate=true;
    params.set(0,1,width);samples[0].set(x,y,z);
    geometry.setDrawRange(0,0);
    const mesh=new THREE.Mesh(geometry,material);
    mesh.name='projectileCometTrail:batched';mesh.frustumCulled=false;
    mesh.userData.noOutline=true;mesh.userData.hobunjiRenderProxy=true;
    mesh.raycast=()=>{};mesh.renderOrder=renderOrder;
    scene.add(mesh);
    return {mesh,buffer};
  }
  function update(batch,x,y,z){
    if(!batch?.buffer)return false; // A released handle must never mutate buffers reused by another projectile.
    const {buffer}=batch,{params,samples,geometry,lanes}=buffer;
    const start=params.x,count=params.y,prior=samples[(start+count-1)%CAP];
    if(Math.hypot(x-prior.x,z-prior.z)<=.01 && Math.abs(y-prior.y)<=.01)return false;
    const slot=(start+count)%CAP;
    samples[slot].set(x,y,z);stats.samplesWritten++;
    if(count===CAP)params.x=(start+1)%CAP;else params.y=count+1;
    geometry.setDrawRange(0,(params.y-1)*lanes*6);
    // Old CPU loop wrote position AND color to two vertices per lane/sample.
    stats.vertexWritesAvoided+=params.y*lanes*4;
    return true;
  }
  function release(batch){
    if(!batch?.buffer)return;
    const {buffer,mesh}=batch;
    mesh.parent?.remove(mesh);mesh.visible=false;
    buffer.geometry.setDrawRange(0,0);
    batch.buffer=null; // Idempotent; no pooled buffer can be returned twice.
    if(pool.length<POOL_LIMIT)pool.push(buffer);
    else{buffer.geometry.dispose();buffer.material.dispose();stats.overflowDisposals++;}
  }
  window.CombatProjectileTrails=Object.freeze({create,update,release,debugSnapshot:()=>({...stats,pooled:pool.length})});
})();
