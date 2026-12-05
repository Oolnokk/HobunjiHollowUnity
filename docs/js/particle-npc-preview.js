// Isolated full NPC reference, built from the same portrait, hands, feet and garment modules as makeNpcWalker.
// The authoring page supplies a docs-root <base>; nested rig asset requests therefore stay on the tested commit.
(function(global){
  'use strict';
  const scripts=[
  "js/GLTFLoader.js",
  "config/attachment-rig-profiles.js?v=20261129grehlrGripRestore1",
  "config/character-rig-scale-defaults.js?v=20261201bakedLimbs1",
  "js/character-rig-scale.js?v=20261202rigScale2",
  "js/portrait-breathing.js?v=20261028a",
  "js/character-spine.js?v=20261202rigSpine1",
  "js/hat-overflow-plane.js?v=20261124hatOverflow3",
  "js/png-plane-avatar.js?v=20261202rigAnimalPose2",
  "js/species-pose-scaling.js?v=20261115shoulders3",
  "js/character-dimensions.js?v=20261126neckAudit2",
  "js/transform-dump-utils.js?v=20261017h3ce7f8d",
  "js/rig-transform-dump.js?v=20261029rigdump1",
  "config/portrait-mouth-points.js?v=20261029a",
  "js/furniture-light-registry.js?v=20261119h1454e19",
  "js/weapon-layer-effects.js?v=20261128h2e1628d",
  "config/weapon-sprite-assemblies.js?v=20261127mirrorFlail2",
  "js/weapon-sprite-assemblies.js?v=20261130flailRestPitch2",
  "js/motif-store.js?v=20261026templepatterns1",
  "js/pattern-library.js?v=20261026hPlayerDefaults5",
  "js/repo-pattern-library.js?v=20261111h873ccf1",
  "js/pattern-authoring.js?v=20261124patternNestAudit5",
  "js/furniture-pattern-surfaces.js?v=20261128hd05951c",
  "config/natural-surface-materials.js?v=20261027h1fb8ced",
  "js/natural-surface-materials.js?v=20261027h1fb8ced",
  "js/faceted-rocks.js?v=20261120h4dacd76",
  "js/npc-movement-head-target.js?v=20261202rigGaze1",
  "js/leg-bones.js?v=20261028a",
  "js/actor-body-sink.js?v=20261117hRigSink2",
  "js/procedural-leg-animation.js?v=20261127rootRigAudit19",
  "js/procedural-feet-outline-parity.js?v=20261127screenMaskParity1",
  "js/png-plane-outline-occluder.js?v=20261126weaponDepthParity1",
  "js/emissive-light-orbs.js?v=20261128kanthicAudit5",
  "js/sprite-recolor.js?v=20261204h9b4821f",
  "js/procedural-mask-patterns.js?v=20261029maskpat1",
  "js/clothing-weaving-system.js?v=20261203hachutukaraAudit1",
  "js/npc-wardrobe.js?v=20261119hwardrobeRefusal3",
  "config/pants-rigs.js?v=20261028a",
  "js/pants-rig-core.js?v=20261127localPoseAudit2",
  "js/pants-garment-renderer.js?v=20261127localPoseAudit2",
  "js/perp-rotation.js?v=20261129perchedAudit1",
  "js/creature-texture-cache.js?v=20261105h5c6c35c",
  "js/creature-genetics.js?v=20261202rigCombatGrowth1",
  "js/creature-genetics-render.js?v=20261202h23765bf",
  "config/modular-weapons.js?v=20261127spikedSweep1",
  "js/modular-weapons.js?v=20261130flailRestAngle1",
  "js/rig-transform-layers.js?v=20261202rigGaze1",
  "js/held-action-animations.js?v=20261204previewPose1"
];
  let ready=null,npcs=null; // Shared per-page bootstrap and NPC catalogue, loaded only if a full reference is requested.
  function loadScript(path){return new Promise((resolve,reject)=>{const script=document.createElement('script');script.src=new URL(path,document.baseURI).href;script.onload=resolve;script.onerror=()=>reject(new Error('NPC renderer dependency failed: '+path));document.head.append(script);});}
  async function prepare(){
    if(!ready)ready=(async()=>{
      const config=global.SCRATCHBONES_CONFIG?.game?.assets?.portrait;if(config)config.configBase=new URL('config/',document.baseURI).href;
      global.__HobunjiHandBootstrapDocsBase=document.baseURI;
      for(const path of scripts)await loadScript(path);
      await Promise.all([global.HobunjiHandRuntimeReady,global.HobunjiSpeciesPoseScale?.ready,global.HobunjiCharacterDimensions?.ready]);
      if(!global.PNGPlaneAvatar||!global.ProceduralLegAnimation||!global.ProceduralHandFrameDriver)throw new Error('Shared NPC renderer did not initialize.');
      await global.NpcAvatarPreview.ensurePortraitCosmetics({assetBase:new URL('assets/',document.baseURI).href,configBase:new URL('config/',document.baseURI).href});
    })();
    return ready;
  }
  async function catalogue(){
    if(!npcs)npcs=fetch(new URL('config/npcs/hobunji-starter-npc-database.json',document.baseURI)).then(r=>{if(!r.ok)throw new Error('NPC catalogue unavailable');return r.json();}).then(j=>j.npcs.filter(n=>n.appearance?.speciesId&&n.appearance?.gender&&!n.animalKind));
    return npcs;
  }
  async function build(record,parent){
    await prepare();
    const T=global.THREE,profile=global.NpcAvatarPreview.buildProfileFromNpcExport(record);
    if(!profile)throw new Error('Could not build the authored NPC profile.');
    const cfg=global.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar||{},width=cfg.worldModelWidth??.9,size=cfg.previewPortraitCanvasSize??200;
    const bake=async opts=>{const canvas=document.createElement('canvas');canvas.width=canvas.height=size;await global.NpcAvatarPreview.renderProfileToCanvas(canvas,profile,{forceEyesOpen:true,...opts});return canvas;};
    const front=await bake({}),head=await bake({onlyHeadSprite:true}),back=await bake({portraitView:'behind'});
    const root=new T.Group();root.name='particle_npc_reference';root.userData.hobunjiCharacterRigScaleRoot=true;
    let avatar=null,legs=null,disposed=false;
    function dispose(){if(disposed)return;disposed=true;legs?.dispose?.();if(avatar)global.PNGPlaneAvatar.disposeAvatarModel(avatar);root.parent?.remove(root);}
    try{
      avatar=global.PNGPlaneAvatar.buildSinglePlaneAvatarModel(T,front,{backCanvas:back,headCanvas:head,profile,npcRecord:record,modelWidth:width,modelHeight:width,anchorZ:0,alphaTest:cfg.worldAlphaTest??.01,neckRig:true,meshBudget:'npc',manualPreviewPose:true});
      const height=avatar.userData.portraitModelHeight||width,groundLift=avatar.userData.avatarGroundLift;
      avatar.position.set(0,Number.isFinite(groundLift)?groundLift:height/2,0);
      avatar.userData.proceduralHandParent=root;root.add(avatar);parent.add(root);
      const {speciesId,gender}=record.appearance;
      legs=global.ProceduralLegAnimation.attach(T,root,{speciesId,gender,bodyColors:profile.bodyColors||record.appearance.bodyColors,modelWidth:avatar.userData.portraitModelWidth||width,modelHeight:height,handAttachY:avatar.userData.handAttachY,name:record.id||'preview-npc',isLivePlayer:false,profile,portraitSize:size,spine:global.HobunjiCharacterSpine?.resolve({profile,npcRecord:record,appearance:record.appearance}),portraitRig:avatar.userData.neckRig});
      if(!legs)throw new Error('Shared procedural feet were unavailable for this NPC.');
      const garment=global.PantsGarmentRenderer?.garmentForCosmetics(record.equippedCosmetics);
      if(garment){const pants=global.PantsGarmentRenderer.attachToLegs(T,legs,{avatarGroup:avatar,speciesId,gender,name:record.id||'preview-npc',garmentId:garment,meshBudget:'npc',appearance:global.PantsGarmentRenderer.appearanceFromBodyColors(profile.bodyColors),overlayMask:global.PantsGarmentRenderer.buildOverlayMask(front,profile,{forceEyesOpen:true})});await pants?.readyPromise;}
      legs.update(1/60,0,false);root.updateMatrixWorld(true);
      // The shared hand frame driver attaches asynchronously after the avatar is parented.
      for(let attempt=0;attempt<120&&!avatar.userData.proceduralHandRig;attempt++)await new Promise(resolve=>requestAnimationFrame(resolve));
      if(!avatar.userData.proceduralHandRig)throw new Error('Shared procedural hands did not attach to '+record.name);
      const handRig=avatar.userData.proceduralHandRig; // This isolated rig uses the same free-hand solver on the particle timeline.
      if(!handRig.samplePreviewPose?.(0,0))throw new Error('Manual preview hand pose unavailable.');
      root.updateMatrixWorld(true);
      const anatomy=global.ParticleAnatomy.create(root,{avatar,legs});
      return {root,avatar,legs,anatomy,record,update(dt,speed=0,time=0){if(disposed)return;legs.update(dt,Math.abs(speed),false);handRig.samplePreviewPose(time,speed);root.updateMatrixWorld(true);},dispose}; // One hand solve per preview step, before markers and particles.
    }catch(e){dispose();throw e;}
  }
  global.ParticleNpcPreview=Object.freeze({catalogue,build});
})(window);
