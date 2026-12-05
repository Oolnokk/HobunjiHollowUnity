// Isolated viewport lighting. The game uses r128 linear output and a
// screen-space weather tint over its unlit authored PNGs; directional lights
// alone cannot darken a portrait. No world scheduler or render targets here.
(function(global){
  'use strict';
  function create(T,renderer){
    renderer.outputEncoding=T.LinearEncoding;
    renderer.toneMapping=T.NoToneMapping;
    const tintScene=new T.Scene(),tintCamera=new T.Camera(); // One screen-space quad; preserve the base depth buffer for spectral replay.
    const tintMaterial=new T.ShaderMaterial({
      uniforms:{tint:{value:new T.Vector4()}},
      vertexShader:'void main(){gl_Position=vec4(position.xy,0.0,1.0);}',
      fragmentShader:'uniform vec4 tint; void main(){gl_FragColor=vec4(tint.rgb*tint.a,tint.a);}',
      transparent:true,depthTest:false,depthWrite:false,toneMapped:false,
      blending:T.CustomBlending,blendEquation:T.AddEquation,
      blendSrc:T.OneFactor,blendDst:T.OneMinusSrcColorFactor
    });
    const tintMesh=new T.Mesh(new T.PlaneGeometry(2,2),tintMaterial);tintMesh.frustumCulled=false;tintScene.add(tintMesh);
    const spectralScene=new T.Scene(),proxies=new WeakMap(); // Borrow live geometry, skeleton and materials; no second character rig.
    let dark=false,passes=0,spectralCount=0,state=null;
    function setEnvironment(environment){
      dark=environment==='dark';
      state=global.WeatherFX.lightingStateFor(dark?22:12); // The actual game's noon/night tint, not a second palette.
      const {r,g,b,a}=state;
      tintMaterial.uniforms.tint.value.set(r/255,g/255,b/255,a);
      // Match WeatherFX.drawSkyTint: screen for clear daylight, multiply for night.
      tintMaterial.blendSrc=a<.09?T.OneFactor:T.DstColorFactor;
      tintMaterial.blendDst=a<.09?T.OneMinusSrcColorFactor:T.OneMinusSrcAlphaFactor;
    }
    function visibleIn(mesh,scene){
      for(let n=mesh;n;n=n.parent){if(!n.visible)return false;if(n===scene)return true;}
      return false;
    }
    function render(scene,camera){
      const oldClear=renderer.autoClear,oldReset=renderer.info.autoReset;
      renderer.info.autoReset=false;renderer.info.reset();passes=0;spectralCount=0;
      try{
        renderer.autoClear=true;renderer.render(scene,camera);passes++;
        if(!state||state.a<=0)return;
        renderer.autoClear=false;renderer.render(tintScene,tintCamera);passes++;
        if(!dark)return;
        global.ActorSurfaceEffects?.forEachSpectralMesh?.((mesh,material)=>{
          if(!material||!mesh.geometry||!visibleIn(mesh,scene)||!mesh.layers.test(camera.layers))return;
          let proxy=proxies.get(mesh);
          if(!proxy){proxy=mesh.isSkinnedMesh?new T.SkinnedMesh(mesh.geometry,material):new T.Mesh(mesh.geometry,material);proxy.matrixAutoUpdate=false;proxies.set(mesh,proxy);}
          proxy.geometry=mesh.geometry;proxy.material=material;proxy.frustumCulled=mesh.frustumCulled;
          proxy.layers.mask=mesh.layers.mask;proxy.renderOrder=(mesh.renderOrder||0)+1;
          proxy.morphTargetInfluences=mesh.morphTargetInfluences;proxy.morphTargetDictionary=mesh.morphTargetDictionary;
          if(mesh.isSkinnedMesh){proxy.skeleton=mesh.skeleton;proxy.bindMode=mesh.bindMode;proxy.bindMatrix.copy(mesh.bindMatrix);proxy.bindMatrixInverse.copy(mesh.bindMatrixInverse);}
          proxy.matrix.copy(mesh.matrixWorld);proxy.matrixWorldNeedsUpdate=true;spectralScene.add(proxy);spectralCount++;
        });
        if(spectralCount){renderer.render(spectralScene,camera);passes++;}
      }finally{while(spectralScene.children.length)spectralScene.remove(spectralScene.children[spectralScene.children.length-1]);renderer.autoClear=oldClear;renderer.info.autoReset=oldReset;}
    }
    return {setEnvironment,render,debugSnapshot:()=>({outputEncoding:renderer.outputEncoding,linearOutput:renderer.outputEncoding===T.LinearEncoding,toneMapping:renderer.toneMapping,tint:state?{...state}:null,dark,passes,spectralCount}),dispose(){tintMesh.geometry.dispose();tintMaterial.dispose();}};
  }
  global.ParticlePreviewLighting=Object.freeze({create});
})(window);
