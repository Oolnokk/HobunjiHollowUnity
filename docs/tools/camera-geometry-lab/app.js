// Camera Geometry Lab page: builds one game character rig (portrait plane, neck rig, procedural feet and hands, species
// rig scale) with the game's own runtime modules, and hands it to camera-geometry-lab.js. Separate from the clothing fitter.
(async function(){
  'use strict';
  const STORE='hobunji_camera_geometry_lab_v1'; // Page choices only; experiment values are exported as JSON by the lab panel.
  const docs=new URL('../../',location.href); // Every runtime module and asset resolves from the same docs root as the game.
  const $=id=>document.getElementById(id);
  const E={species:$('species'),gender:$('gender'),overwear:$('overwear'),pauldron:$('pauldron'),torso:$('torso'),status:$('status'),host:$('threeHost')};
  const status=text=>{if(E.status.textContent!==text)E.status.textContent=text;};
  const saved=(()=>{try{return JSON.parse(localStorage.getItem(STORE)||'{}')||{};}catch{return {};}})();
  const NONE={id:'none',label:'None',tintSlot:null,layers:[]};

  const THREE=window.THREE;
  const required=['THREE','NpcAvatarPreview','PNGPlaneAvatar','ProceduralHandAttachments','HobunjiCameraGeometryLab','HobunjiOverwearInflation','HobunjiGeometryStancePreview','SharedAttackPose','HobunjiSpeciesPoseScale','HobunjiHandToolGrips']; // Report missing scripts before constructing the scene.
  const missing=required.filter(name=>!window[name]);
  if(missing.length){status('Runtime failed to load: '+missing.join(', ')+'. Reload the page.');return;}
  status('Starting WebGL renderer…');

  // --- Scene. The orbit state object is the contract camera-geometry-lab.js reads: group, camera, rotX/rotY, drag,
  // avatarModel and rigRoot. ---
  const three={rotX:0,rotY:0,zoom:3,drag:null,group:null,camera:null,avatarModel:null,rigRoot:null,feet:null};
  const inflationApi=window.HobunjiOverwearInflation; // Lab-only garment split and live comparison settings.
  // "Game" source: the lab's module steps aside and js/portrait-inflation.js (enabled by ?portraitInflation=1, read at load,
  // because traces and tessellation are decided when the portrait is built) inflates the portrait exactly as in game.
  const gameMode=['1','simple'].includes(new URLSearchParams(location.search).get('portraitInflation')); // 'simple': only overwear and pauldrons inflate.
  const params=new URLSearchParams(location.search);
  if(gameMode)$('labInflateSource').value='game';else if(['uniform','sprite'].includes(params.get('labSource')))$('labInflateSource').value=params.get('labSource'); // Back from game mode: the source you left.
  const inflationInputs=['labInflateFront','labInflateRear','labInflateFalloff','labInflateShelf','labInflatePlateau','labInflateSeam','labUniformScale','labUniformSeam','labUniformFalloff']; // Slider ids, wired once.
  const inflationValues={enabled:true,front:.1,rear:.1,falloff:40,quilt:true,seam:.2,uniform:true,uniformScale:3,uniformSeam:1,uniformFalloff:3,portraitVisible:true}; // Reused by the draw loop; no per-frame settings allocations.
  function inflationSettings(){
    inflationValues.enabled=gameMode?$('labGameTwoPlanes').checked:$('labInflateOverwear').checked; // Game mode: the game's module draws; two planes split the garment pieces off.
    inflationValues.front=Number($('labInflateFront').value)/100;
    inflationValues.rear=Number($('labInflateRear').value)/100;
    inflationValues.falloff=Number($('labInflateFalloff').value);
    inflationValues.shelf=Number($('labInflateShelf').value);
    inflationValues.plateau=Number($('labInflatePlateau').value)/100;
    inflationValues.quilt=$('labInflateQuilt').checked;
    inflationValues.seam=Number($('labInflateSeam').value)/100;
    inflationValues.uniform=$('labInflateSource').value==='uniform';
    inflationValues.uniformScale=Number($('labUniformScale').value)/100;
    inflationValues.uniformSeam=Number($('labUniformSeam').value)/100;
    inflationValues.uniformFalloff=Number($('labUniformFalloff').value)/100;
    inflationValues.portraitVisible=$('labPortrait').checked;
    return inflationValues;
  }
  function updateInflation(){
    const settings=inflationSettings();
    three.inflation?.update(settings);
    const snap=three.inflation?.snapshot();
    const message=gameMode?(settings.enabled?(snap?.active?`Game module, two planes: overwear, pauldrons, masks, beards and side hair on the inflating plane (peak ${snap.peak.map(x=>(x*100).toFixed(1)+'%').join(' / ')}), the rest stays flat.`:'Game module, two planes: no overwear or pauldrons to raise.'):'Game module (js/portrait-inflation.js) is drawing the portrait.'):!snap?'No fitted garment available.':!settings.enabled?'Original composite (experiment off).':
      !snap.active?'No visible overwear pixels.':`Front / rear: ${snap.opaquePixels.join(' / ')} pixels · peak extra depth ${snap.peak.map(x=>(x*100).toFixed(1)+'%').join(' / ')} · ${snap.triangles} triangles.`+(settings.quilt?` Seams: ${snap.seamPixels.join(' / ')} px; ${snap.bridgedEdges} mesh edges bridge a seam${snap.bridgedEdges?' — raise mesh density.':'.'}`:'')+(snap.pants?` Pants: ${snap.pants.cells} cells, peak depth ${(snap.pants.peak*100).toFixed(1)}%.`:'');
    if($('labInflateStatus').textContent!==message)$('labInflateStatus').textContent=message;
  }
  let listTick=0,listedSprites=0,refreshSpriteList=()=>{};
  const scene=new THREE.Scene();scene.background=new THREE.Color(0x05080b);
  scene.add(new THREE.HemisphereLight(0xffffff,0x24303b,1.2));
  const sun=new THREE.DirectionalLight(0xffffff,1.1);sun.position.set(2.5,4,3);scene.add(sun);
  const camera=new THREE.PerspectiveCamera(38,1,.01,100);camera.position.set(0,.55,three.zoom);
  const renderer=new THREE.WebGLRenderer({antialias:true,stencil:true,preserveDrawingBuffer:true}); // Stencil as in game (renderer-backend.js): the overwear wing mask needs it.
  renderer.setPixelRatio(Math.min(2,devicePixelRatio||1));E.host.appendChild(renderer.domElement);
  const group=new THREE.Group();group.name='CameraGeometryLabViewRoot';scene.add(group);
  scene.add(new THREE.GridHelper(4,16,0x4b6175,0x263440));
  three.group=group;three.camera=camera;
  function resize(){const w=Math.max(1,E.host.clientWidth),h=Math.max(1,E.host.clientHeight);renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();}
  new ResizeObserver(resize).observe(E.host);resize();
  const canvas=renderer.domElement;
  canvas.addEventListener('pointerdown',e=>{three.drag={x:e.clientX,y:e.clientY,rotX:three.rotX,rotY:three.rotY};canvas.setPointerCapture(e.pointerId);e.preventDefault();});
  canvas.addEventListener('pointermove',e=>{
    if(!three.drag)return;
    three.rotY=three.drag.rotY+(e.clientX-three.drag.x)*.008;
    three.rotX=Math.max(-1,Math.min(1,three.drag.rotX+(e.clientY-three.drag.y)*.008));e.preventDefault();
  });
  const endDrag=e=>{three.drag=null;if(e?.pointerId!=null&&canvas.hasPointerCapture?.(e.pointerId))canvas.releasePointerCapture(e.pointerId);};
  canvas.addEventListener('pointerup',endDrag);canvas.addEventListener('pointercancel',endDrag);
  canvas.addEventListener('wheel',e=>{three.zoom=Math.max(1.1,Math.min(8,three.zoom+Math.sign(e.deltaY)*.2));frame(false);e.preventDefault();},{passive:false});
  const stancePreview=window.HobunjiGeometryStancePreview.create({THREE,docs,stanceSelect:$('labStance'),toolSelect:$('labStanceTool'),status:$('labStanceStatus'),hideWeapon:$('labHideWeapon'),
    cycleSelect:$('labCycle'),cycleSeconds:$('labCycleSeconds'),cycleReadout:$('labCycleStatus')}); // Own the weapon, never write socket poses directly.
  void stancePreview.init();
  $('labCycleSeconds').addEventListener('input',()=>{$('labCycleSecondsOut').textContent=$('labCycleSeconds').value;});
  const lab=window.HobunjiCameraGeometryLab.mount({THREE,three,host:$('cameraGeometryLab'),renderer,scene}); // The lab owns group rotation (with the game's facing deadzone).
  for(const id of inflationInputs){
    $(id).addEventListener('input',()=>{
      $(id+'Out').textContent=$(id).value+(id==='labInflateFalloff'||id==='labInflateShelf'?' px':'%');
      updateInflation();
    });
  }
  const density=$('labInflateDensity'); // Existing portrait mesh budget, shared by the original and inflated comparison.
  function updateDensity(){
    window.PNGPlaneAvatar.meshBudget.setPortraitDensityPercent(Number(density.value));
    $('labInflateDensityOut').textContent=density.value+'%';
    if(three.inflation)updateInflation();
  }
  density.addEventListener('input',updateDensity);
  updateDensity();
  $('labInflateOverwear').addEventListener('change',updateInflation);
  $('labInflateQuilt').addEventListener('change',updateInflation);
  // --- Per-sprite quilt settings. Pick a sprite (list or click on the map); its three sliders are multipliers
  // applied to every cell that originates from that sprite, front and rear. ---
  let picked=null,built=null; // picked=sprite key; built={whole,overwear} slice sets for the current outfit.
  const regionSliders=[['labRegionScale','scale'],['labRegionSeam','seam'],['labRegionFalloff','falloff']];
  function drawRegionPickers(){
    ['labRegionFront','labRegionRear'].forEach((id,side)=>{
      const canvas=$(id),inf=three.inflation;
      if(!inf){canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height);return;}
      const [w,h]=inf.regionSize(side);canvas.width=w;canvas.height=h;
      canvas.getContext('2d').putImageData(new ImageData(inf.regionPixels(side,picked),w,h),0,0);
    });
  }
  function fillSpriteList(){
    const list=$('labSpriteList');list.textContent='';
    const sprites=three.inflation?.sprites()||[];listedSprites=sprites.length;
    for(const sprite of sprites){
      const option=document.createElement('option');option.value=sprite.key;option.title=sprite.key;
      option.textContent=`${sprite.name} · ${sprite.cells} cell${sprite.cells===1?'':'s'}${sprite.mode==='flat'?' · flat':''}`;
      option.selected=sprite.key===picked;list.appendChild(option);
    }
  }
  function syncRegionControls(){
    const inf=three.inflation,live=!!(inf&&picked);
    const info=live?inf.getSprite(picked):{scale:1,seam:1,falloff:1,cells:0};
    const perSprite=live&&!inflationValues.uniform; // The uniform source ignores a sprite's mode and multipliers (additive still applies).
    for(const [id,key] of regionSliders){$(id).disabled=!perSprite;$(id).value=Math.round(info[key]*100);$(id+'Out').textContent=$(id).value+'%';}
    $('labSpriteAdd').disabled=!live;$('labSpriteAdd').value=Math.round(info.add*1000)/10;$('labSpriteAddOut').textContent=$('labSpriteAdd').value+'%';
    $('labRegionReset').disabled=!live;
    $('labSpriteMode').disabled=!perSprite;if(live)$('labSpriteMode').value=info.mode;
    $('labUniformPanel').style.opacity=inflationValues.uniform?'1':'.45';
    $('labRegionReadout').textContent=live?`${inf.spriteName(picked)} · ${info.cells} cells`:'No sprite selected.';
  }
  refreshSpriteList=()=>{fillSpriteList();syncRegionControls();};
  const spriteValues=()=>{const values={mode:$('labSpriteMode').value,add:Number($('labSpriteAdd').value)/100};for(const [sid,key] of regionSliders)values[key]=Number($(sid).value)/100;return values;};
  $('labSpriteAdd').addEventListener('input',()=>{
    if(!picked||!three.inflation)return;
    three.inflation.setSprite(picked,spriteValues());syncRegionControls();updateInflation();
  });
  $('labInflateSource').addEventListener('change',()=>{
    const wantGame=$('labInflateSource').value==='game';
    if(wantGame!==gameMode){const url=new URL(location.href);if(wantGame)url.searchParams.set('portraitInflation','1');else{url.searchParams.set('portraitInflation','0');url.searchParams.set('labSource',$('labInflateSource').value);}location.href=url.href;return;}
    updateInflation();syncRegionControls();
  });
  const gameInflation=window.HobunjiPortraitInflation,gamePanel=$('labGamePanel'),onCharacter=[]; // onCharacter: run after each rebuild (species may have changed).
  gamePanel.hidden=!gameMode;
  if(gameMode){
    for(const id of ['labUniformPanel','labRegionPanel'])$(id).style.display='none';
    for(const id of [...inflationInputs,'labInflateQuilt','labInflateOverwear','labInflatePauldrons'])$(id).disabled=!['labInflateShelf','labInflatePlateau'].includes(id);
    const G0=gameInflation.getParams();$('labInflateShelf').value=G0.shelf;$('labInflatePlateau').value=Math.round(G0.plateau*100);
    $('labInflateShelfOut').textContent=G0.shelf+' px';$('labInflatePlateauOut').textContent=Math.round(G0.plateau*100)+'%';
    for(const id of ['labInflateShelf','labInflatePlateau'])$(id).addEventListener('input',()=>gameInflation.setParams({shelf:Number($('labInflateShelf').value),plateau:Number($('labInflatePlateau').value)/100})); // Live: the game module re-bakes.
    // Two planes: overwear, pauldrons, masks, beards and side hair on their own inflating plane (shaped by the game module's defaults and item data), the rest
    // flat. Stacking only makes sense over a flat body, so it runs the simple mode.
    const twoPlanes=$('labGameTwoPlanes');twoPlanes.checked=params.get('labTwoPlanes')==='1';
    const syncTwoPlanes=()=>{if(twoPlanes.checked){gameInflation.setParams({mode:'simple'});$('labGameInflationMode').value='simple';}$('labGameInflationMode').disabled=twoPlanes.checked;};
    twoPlanes.addEventListener('change',()=>{const url=new URL(location.href);if(twoPlanes.checked)url.searchParams.set('labTwoPlanes','1');else url.searchParams.delete('labTwoPlanes');history.replaceState(null,'',url.href);syncTwoPlanes();updateInflation();});
    $('labGameInflationMode').value=gameInflation.mode?.()||'full';syncTwoPlanes();
    $('labGameInflationMode').addEventListener('change',()=>{ // Live re-bake; the URL keeps the choice for a reload.
      const mode=$('labGameInflationMode').value;gameInflation.setParams({mode});
      const url=new URL(location.href);url.searchParams.set('portraitInflation',mode==='simple'?'simple':'1');history.replaceState(null,'',url.href);
    });
    const shading={shade:gameInflation.getParams().shade,rim:gameInflation.getParams().rim};
    $('labGameShade').addEventListener('change',()=>gameInflation.setParams($('labGameShade').checked?shading:{shade:0,rim:0}));
    $('labGameShadeDark').value=Math.round(gameInflation.getParams().shadeDark*100);$('labGameShadeDarkOut').textContent=$('labGameShadeDark').value+'%';
    $('labGameShadeDark').addEventListener('input',()=>{$('labGameShadeDarkOut').textContent=$('labGameShadeDark').value+'%';gameInflation.setParams({shadeDark:Number($('labGameShadeDark').value)/100});});
    const pct=x=>(Math.round(x*1000)/10)+'%',name=key=>key?decodeURIComponent(String(key).split('?')[0].split('/').pop()).replace(/\.png$/i,''):'(untraced)';
    const readout=()=>{ // Every inflated material on the lab character, with the settings the game resolves per sprite.
      const P=gameInflation.getParams(),lines=[`front ${pct(P.front)} · rear ${pct(P.rear)} · seam ${pct(P.seam)} · edge falloff ${P.falloff} px · quilt ${P.quilt?'on':'off'} · clothing shelf ${P.shelf>=40?'off':P.shelf+' px to '+pct(P.plateau)}`,
        `body x${P.scale} height · x${P.seamLevel} seam level · x${P.falloffScale} falloff · shade ${P.shade} · rim ${P.rim} · hair ${P.hairInherit?'inherits, blend '+P.hairBlend+' px':'own surface'} · even ${P.smooth} px, keep >${(P.smoothKeep*100).toFixed(1)}% · animals ${P.cardShelf>=40?'x'+P.cardScale+' height x'+P.cardFalloff+' falloff':'shelf '+P.cardShelf+' px to '+pct(P.cardDepth)}`];
      const seen=new Set();
      three.group?.traverse(o=>{for(const m of [].concat(o.material||[])){
        const st=gameInflation.stateOf(m);if(!st||seen.has(m)||/^lab_inflated/.test(m.name||''))continue; // Skip the lab module's hidden clones.seen.add(m);
        let peak=0;if(st.depth)for(const d of st.depth)peak=Math.max(peak,Math.abs(d));
        lines.push('',`${m.name||o.name||'material'} · ${st.card?'card':st.early?'pants garment':st.side?'rear face':'front face'} · peak ${pct(peak/(st.height||1))} of height`);
        const keys=st.keys&&st.keys.length?st.keys:[st.defaultKey||null];
        keys.forEach((k,i)=>{const kind=st.kinds?.[i]||st.defaultKind||'flat',role=st.roles?.[i]||null,e=gameInflation.effective(k,kind,role,st.side,st.species);
          lines.push(`  ${name(k)} · ${gameInflation.isExpression(k||'')?'projects (expression)':kind==='flat'?'body':'clothing'}${role?' · '+role:''} · ${e.scale===0?'flat':'x'+(Math.round(e.scale*100)/100)} height · x${Math.round(e.seam*100)/100} seam · x${Math.round(e.falloff*100)/100} falloff · +${pct(e.add)}`);});
      }});
      const text=lines.length>2?lines.join('\n'):lines.join('\n')+'\n\nWaiting for the portrait bake…';
      if($('labGameReadout').textContent!==text)$('labGameReadout').textContent=text;
    };
    setInterval(()=>{readout();if(three.inflation)updateInflation();},1000); // The two-plane status reads the bake once it has drawn.
    // --- Hair inheritance (shared) and per-piece settings, written straight into the game module. ---
    const G1=gameInflation.getParams();$('labGameHairInherit').checked=G1.hairInherit!==false;$('labGameHairBlend').value=G1.hairBlend;$('labGameHairBlendOut').textContent=G1.hairBlend+' px';$('labGameSmooth').value=G1.smooth;$('labGameSmoothOut').textContent=G1.smooth+' px';$('labGameSmoothKeep').value=G1.smoothKeep;$('labGameSmoothKeepOut').textContent=(G1.smoothKeep*100).toFixed(1)+'%';
    for(const [id,key] of [['labGameSideHairAdd','sideHairAdd'],['labGameBeardAdd','beardAdd'],['labGameHeadAdd','headAdd']]){
      $(id).value=Math.round(G1[key]*1000)/10;$(id+'Out').textContent=$(id).value+'%';
      $(id).addEventListener('input',()=>{$(id+'Out').textContent=$(id).value+'%';gameInflation.setParams({[key]:Number($(id).value)/100});syncPiece();if(key==='headAdd')syncBody();});
    }
    // --- Body pieces of the species shown: written into the game module live; the snippet is the species-file data. ---
    const BODY=[['labGameBodyHead','head'],['labGameBodyTorso','torso'],['labGameBodyArmL','armL'],['labGameBodyArmR','armR']],bodyFile=new Map();
    const bodyOf=()=>Object.fromEntries(BODY.map(([id,role])=>[role,Math.round(Number($(id).value)*10)/1000]));
    const bodySnippet=()=>{$('labGameBodySnippet').textContent=`config/species/${E.species.value}.json\n"inflation": { "body": ${JSON.stringify(bodyOf()).replace(/,/g,', ')} }`;};
    function syncBody(){
      const sp=E.species.value;if(!sp)return;
      if(!bodyFile.has(sp))bodyFile.set(sp,gameInflation.getSpeciesBodyOffsets(sp)); // What the species file set (null: none), for Reset.
      for(const [id,role] of BODY){$(id).value=Math.round(gameInflation.bodyOffset(sp,role)*1000)/10;$(id+'Out').textContent=$(id).value+'%';}
      bodySnippet();
    }
    for(const [id] of BODY)$(id).addEventListener('input',()=>{$(id+'Out').textContent=$(id).value+'%';const sp=E.species.value;if(!bodyFile.has(sp))bodyFile.set(sp,gameInflation.getSpeciesBodyOffsets(sp));gameInflation.setSpeciesBodyOffsets(sp,bodyOf());bodySnippet();});
    $('labGameBodyReset').addEventListener('click',()=>{const sp=E.species.value;gameInflation.setSpeciesBodyOffsets(sp,bodyFile.get(sp)||null);syncBody();});
    onCharacter.push(syncBody);
    $('labGameHairInherit').addEventListener('change',()=>gameInflation.setParams({hairInherit:$('labGameHairInherit').checked}));
    $('labGameHairBlend').addEventListener('input',()=>{$('labGameHairBlendOut').textContent=$('labGameHairBlend').value+' px';gameInflation.setParams({hairBlend:Number($('labGameHairBlend').value)});});
    $('labGameSmooth').addEventListener('input',()=>{$('labGameSmoothOut').textContent=$('labGameSmooth').value+' px';gameInflation.setParams({smooth:Number($('labGameSmooth').value)});});
    $('labGameSmoothKeep').addEventListener('input',()=>{$('labGameSmoothKeepOut').textContent=(Number($('labGameSmoothKeep').value)*100).toFixed(1)+'%';gameInflation.setParams({smoothKeep:Number($('labGameSmoothKeep').value)});});
    const pieceSel=$('labGameSprite'),original=new Map();let pieceList='',gPicked=null;
    const pieces=()=>{ // Every traced piece on the lab character (front and rear faces, pants), by file name.
      const map=new Map();
      three.group?.traverse(o=>{for(const m of [].concat(o.material||[])){
        const st=gameInflation.stateOf(m);if(!st||/^lab_inflated/.test(m.name||''))continue;
        const keys=st.keys&&st.keys.length?st.keys:[st.defaultKey||null];
        keys.forEach((k,i)=>{const n=name(k);if(!k||/^\(/.test(n)||gameInflation.isExpression(k)||map.has(n))return;map.set(n,{key:k,kind:st.kinds?.[i]||st.defaultKind||'flat',role:st.roles?.[i]||null,species:st.species||null});});
      }});
      return map;
    };
    const pct1=x=>Math.round(x*1000)/10;
    const gSliders=[['labGameScale','scale',100,'%'],['labGameSeam','seam',100,'%'],['labGameFalloff','falloff',100,'%'],['labGameAdd','add',100,'%'],['labGameShelf','shelf',1,' px'],['labGamePlateau','plateau',100,'%'],['labGameBlend','blend',1,' px']];
    const showOut=()=>{for(const [id,,,unit] of gSliders)$(id+'Out').textContent=$(id).value+unit;};
    function specFromUi(){
      const s={mode:$('labGameMode').value,scale:Number($('labGameScale').value)/100,seam:Number($('labGameSeam').value)/100,falloff:Number($('labGameFalloff').value)/100,add:Number($('labGameAdd').value)/100};
      if($('labGameOwnShelf').checked)s.shelf=Number($('labGameShelf').value);
      if($('labGameOwnPlateau').checked)s.plateau=Number($('labGamePlateau').value)/100;
      if($('labGameOwnBlend').checked)s.blend=Number($('labGameBlend').value);
      const side=gPicked&&gameInflation.getSpriteInflation(gPicked)?.addSide;if(side)s.addSide=side; // Kept from the item data (one half only).
      return s;
    }
    function snippet(s){ // Only what differs from the defaults, as item data.
      const o={};if(s.mode==='flat')o.mode='flat';
      for(const k of ['scale','seam','falloff'])if(Math.abs(s[k]-1)>1e-6)o[k]=Math.round(s[k]*100)/100;
      if(s.add>0)o.add=Math.round(s.add*1000)/1000;
      if(s.addSide)o.addSide=s.addSide;
      for(const k of ['shelf','plateau','blend'])if(s[k]!=null)o[k]=Math.round(s[k]*100)/100;
      return '"inflation": '+JSON.stringify(o);
    }
    function syncPiece(){
      const p=gPicked&&pieces().get(gPicked),live=!!p;
      for(const id of ['labGameMode','labGameAdd','labGameOwnShelf','labGameOwnPlateau','labGameOwnBlend','labGameReset'])$(id).disabled=!live;
      for(const id of ['labGameScale','labGameSeam','labGameFalloff'])$(id).disabled=!live||p.kind!=='inflate'; // Body sprites inflate as one.
      if(!live){$('labGameSnippet').textContent='Pick a piece.';return;}
      const ov=gameInflation.getSpriteInflation(p.key)||{},e={...gameInflation.effective(p.key,p.kind,p.role,0,p.species),...(ov.add!=null?{add:ov.add}:{})},sh=gameInflation.shapeFor(p.key,p.kind,p.role);
      $('labGameMode').value=ov.mode||'inflate';
      $('labGameScale').value=Math.round((ov.scale??1)*100);$('labGameSeam').value=Math.round((ov.seam??1)*100);$('labGameFalloff').value=Math.round((ov.falloff??1)*100);
      $('labGameAdd').value=pct1(e.add);
      $('labGameOwnShelf').checked=ov.shelf!=null;$('labGameShelf').value=sh.shelf;$('labGameShelf').disabled=ov.shelf==null;
      $('labGameOwnPlateau').checked=ov.plateau!=null;$('labGamePlateau').value=Math.round(sh.plateau*100);$('labGamePlateau').disabled=ov.plateau==null;
      $('labGameOwnBlend').checked=ov.blend!=null;$('labGameBlend').value=sh.blend;$('labGameBlend').disabled=ov.blend==null;
      showOut();$('labGameSnippet').textContent=snippet(specFromUi());
    }
    function applyPiece(){
      const p=gPicked&&pieces().get(gPicked);if(!p)return;
      if(!original.has(gPicked))original.set(gPicked,gameInflation.getSpriteInflation(p.key)); // For Reset: the item data it came with.
      for(const [id,key] of [['labGameShelf','Shelf'],['labGamePlateau','Plateau'],['labGameBlend','Blend']])$(id).disabled=!$('labGameOwn'+key).checked;
      const s=specFromUi();gameInflation.setSpriteInflation(gPicked,s);showOut();$('labGameSnippet').textContent=snippet(s);
    }
    pieceSel.addEventListener('change',()=>{gPicked=pieceSel.value||null;syncPiece();});
    // --- Item-data diff: each changed piece written as layer-level `inflation` into the cosmetic JSON it came from. ---
    const DEF={mode:'inflate',scale:1,seam:1,falloff:1,add:0};
    const fmt=v=>typeof v==='string'?JSON.stringify(v):String(Math.round(v*1000)/1000);
    function layerSpec(json,full){ // Only what differs from what the item (or its slot standard) already gives.
      const base={...DEF,...(json.inflation&&typeof json.inflation==='object'?json.inflation:{add:gameInflation.standardAdd(json.slot)})},o={};
      for(const k of Object.keys(DEF))if(full[k]!=null&&(typeof full[k]==='string'?full[k]!==base[k]:Math.abs(full[k]-base[k])>1e-6))o[k]=full[k];
      for(const k of ['shelf','plateau','blend'])if(full[k]!=null)o[k]=full[k];
      return o;
    }
    function editJson(text,sprite,full){ // Text edit (keeps the file's own formatting): one "inflation" line per layer using the sprite.
      let json;try{json=JSON.parse(text);}catch{return null;}
      const spec=layerSpec(json,full),line=Object.keys(spec).length?'"inflation": { '+Object.entries(spec).map(([k,v])=>`"${k}": ${fmt(v)}`).join(', ')+' },':null;
      const L=text.split('\n'),ind=s=>s.match(/^\s*/)[0].length,done=new Set();
      const urlRe=new RegExp('"url":\\s*"[^"]*/'+sprite.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\.png[?"]');
      for(let i=L.length-1;i>=0;i--){
        if(!urlRe.test(L[i]))continue;
        let img=i;while(img>0&&!/^\s*"(image|behindImage)":\s*\{\s*$/.test(L[img]))img--; // The image object holding the url.
        const at=ind(L[img]);let s=img;while(s>0&&ind(L[s-1])>=at)s--; // First line of the layer's body.
        if(done.has(s))continue;done.add(s);
        let e=img;while(e<L.length-1&&ind(L[e+1])>=at)e++;
        let existing=-1;for(let k=s;k<=e;k++)if(ind(L[k])===at&&/^\s*"inflation":/.test(L[k])){existing=k;break;}
        const pad=' '.repeat(at);
        if(existing>=0){if(line)L[existing]=pad+line;else L.splice(existing,1);}
        else if(line)L.splice(img,0,pad+line);
      }
      return L.join('\n');
    }
    function lineDiff(a,b,path){ // Unified diff, 3 lines of context.
      const A=a.split('\n'),B=b.split('\n'),n=A.length,m=B.length,T=Array.from({length:n+1},()=>new Uint32Array(m+1));
      for(let i=n-1;i>=0;i--)for(let j=m-1;j>=0;j--)T[i][j]=A[i]===B[j]?T[i+1][j+1]+1:Math.max(T[i+1][j],T[i][j+1]);
      const ops=[];let i=0,j=0;
      while(i<n||j<m){if(i<n&&j<m&&A[i]===B[j]){ops.push([' ',A[i],i,j]);i++;j++;}else if(j<m&&(i>=n||T[i][j+1]>=T[i+1][j])){ops.push(['+',B[j],i,j]);j++;}else{ops.push(['-',A[i],i,j]);i++;}}
      const out=[`--- a/docs/${path}`,`+++ b/docs/${path}`];
      for(let k=0;k<ops.length;){
        if(ops[k][0]===' '){k++;continue;}
        let s=Math.max(0,k-3),e=k;while(e<ops.length){if(ops[e][0]!==' '){e++;continue;}let r=e;while(r<ops.length&&ops[r][0]===' ')r++;if(r-e>6||r===ops.length){e=Math.min(r,e+3);break;}e=r;}
        const h=ops.slice(s,e),a0=h.find(o=>o[0]!=='+'),b0=h.find(o=>o[0]!=='-');
        out.push(`@@ -${(a0?a0[2]:ops[s][2])+1},${h.filter(o=>o[0]!=='+').length} +${(b0?b0[3]:ops[s][3])+1},${h.filter(o=>o[0]!=='-').length} @@`);
        for(const o of h)out.push(o[0]+o[1]);
        k=e;
      }
      return out.join('\n');
    }
    $('labGameDiffBuild').addEventListener('click',async()=>{
      const out=[],files=new Map(),skipped=[],map=pieces();
      for(const n of original.keys()){
        const p=map.get(n),full=gameInflation.getSpriteInflation(p?p.key:n);if(!full)continue;
        const sources=gameInflation.spriteSources(n);
        if(!sources.length){skipped.push(n);continue;}
        for(const url of sources){const f=files.get(url)||[];f.push([n,full]);files.set(url,f);}
      }
      for(const [url,edits] of files){
        try{
          const before=await (await fetch(url,{cache:'no-store'})).text();let after=before;
          for(const [n,full] of edits)after=editJson(after,n,full)??after;
          const path=new URL(url,location.href).pathname.replace(/^.*?\/docs\//,'').replace(/^\//,'');
          if(after!==before)out.push(lineDiff(before,after,path));
        }catch(error){out.push('# '+url+': '+error.message);}
      }
      if(skipped.length)out.push('# Not from a cosmetic file (body sprites / pants), set these in code: '+skipped.join(', '));
      $('labGameDiff').textContent=out.join('\n\n')||'No changes against the files.';
    });
    for(const [id] of gSliders)$(id).addEventListener('input',applyPiece);
    for(const id of ['labGameMode','labGameOwnShelf','labGameOwnPlateau','labGameOwnBlend'])$(id).addEventListener('change',applyPiece);
    $('labGameReset').addEventListener('click',()=>{if(!gPicked)return;gameInflation.setSpriteInflation(gPicked,original.has(gPicked)?original.get(gPicked):null);original.delete(gPicked);syncPiece();});
    setInterval(()=>{ // Refresh the list when the outfit changes.
      const map=pieces(),sig=[...map.keys()].join('|');if(sig===pieceList)return;pieceList=sig;pieceSel.textContent='';
      for(const [n,p] of map){const o=document.createElement('option');o.value=n;o.textContent=`${n} · ${p.kind==='inflate'?'clothing':'body / appearance'}${p.role?' · '+p.role:''}`;o.selected=n===gPicked;pieceSel.appendChild(o);}
      if(gPicked&&!map.has(gPicked))gPicked=null;syncPiece();
    },1000);
  }
  $('labSpriteMode').addEventListener('change',()=>{
    if(!picked||!three.inflation)return;
    three.inflation.setSprite(picked,spriteValues());fillSpriteList();drawRegionPickers();syncRegionControls();updateInflation();
  });
  function pickSprite(key){picked=key||null;fillSpriteList();drawRegionPickers();syncRegionControls();}
  $('labSpriteList').addEventListener('change',()=>pickSprite($('labSpriteList').value));
  ['labRegionFront','labRegionRear'].forEach((id,side)=>$(id).addEventListener('click',event=>{
    const inf=three.inflation;if(!inf)return;
    const rect=event.currentTarget.getBoundingClientRect(),[w,h]=inf.regionSize(side);
    pickSprite(inf.spriteIdAt(side,(event.clientX-rect.left)/rect.width*w,(event.clientY-rect.top)/rect.height*h));
  }));
  for(const [id] of regionSliders)$(id).addEventListener('input',()=>{
    if(!picked||!three.inflation)return;
    three.inflation.setSprite(picked,spriteValues());syncRegionControls();updateInflation();
  });
  $('labRegionReset').addEventListener('click',()=>{if(picked)three.inflation?.setSprite(picked,null);syncRegionControls();updateInflation();});
  $('labRegionResetAll').addEventListener('click',()=>{three.inflation?.resetSprites();syncRegionControls();updateInflation();});
  function attachInflation(){ // Whole assembled portrait or overwear only; the other surface is restored by dispose().
    three.inflation?.dispose();three.inflation=null;picked=null;
    if(built&&three.avatarModel){
      try{three.inflation=inflationApi.attach(THREE,three.avatarModel,gameMode||$('labInflateScope').value!=='whole'?built.overwear:built.whole,{gameDepth:gameMode});if(three.pants&&!gameMode&&!($('labInflateScope').value==='overwear'&&$('labInflatePauldrons').checked))three.inflation.attachPants(three.pants);}
      catch(error){$('labInflateStatus').textContent='Inflation unavailable: '+error.message;}
    }
    fillSpriteList();drawRegionPickers();syncRegionControls();updateInflation();
  }
  $('labInflateScope').addEventListener('change',attachInflation);
  $('labInflateKeepStencil').addEventListener('change',()=>{three.inflationKeepStencil=$('labInflateKeepStencil').checked;});
  $('labPortrait').addEventListener('change',updateInflation);
  lab.stancePreview=stancePreview; // Live diagnostic access for browser smoke.
  window.HobunjiGeometryLabDebug={get inflation(){return three.inflation;},get scene(){return scene;},get view(){return three;},get renderer(){return renderer;}}; // Diagnostic: surface queries for hand/pet merging experiments.
  window.SharedAttackPose.setCameraProvider?.(()=>camera); // The game's camera hook: shoulder view offsets read the view from it.
  const shoulderAuthor=window.HobunjiShoulderOffsetAuthor?.mount({THREE,three,host:$('shoulderViewOffsetAuthor'),renderer,scene,camera});
  lab.shoulderAuthor=shoulderAuthor;
  const shrinkwrapAuthor=window.HobunjiShrinkwrapAuthor?.mount({THREE,three,host:$('shrinkwrapAuthor'),renderer,scene,camera,views:shoulderAuthor}); // Shares the offsets panel's view pick and lock.
  lab.shrinkwrapAuthor=shrinkwrapAuthor;
  // The game's frame order: facing, then the pre-render checkpoint (the hand driver's one pose solve, which its render-time
  // sentinel then reuses instead of re-solving), then lab experiments on that solved pose, then the draw.
  const scheduler=window.RuntimeFrameScheduler;
  const draw=()=>{
    // The lab's “Portrait color + depth” switch hides all portrait surfaces,
    // including the experimental garment. Slider changes alone rebuild depth.
    inflationValues.portraitVisible=$('labPortrait').checked;
    three.pants?.update?.(); // The lab does not tick the leg handle every frame; keep the garment skinned to the live legs.
    three.inflation?.update(inflationValues);
    if(three.inflation&&++listTick%30===0&&three.inflation.sprites().length!==listedSprites)refreshSpriteList(); // Pants join the list once their art is ready.
    shoulderAuthor?.beforeDraw(performance.now());shrinkwrapAuthor?.beforeDraw(performance.now());renderer.render(scene,camera);},checkpoint=()=>{stancePreview.update();scheduler?.checkpoint?.('pre-render');};
  if(scheduler?.setFrameDriver)scheduler.setFrameDriver(frame=>lab.render(frame.timestamp,draw,checkpoint));
  else (function loop(now){requestAnimationFrame(loop);lab.render(now,draw,checkpoint);})(performance.now());

  // --- Runtime data: the game's cosmetics catalog and species list. ---
  status('Loading portrait configuration…');
  let cosmetics,speciesIndex;
  try{
    [cosmetics,speciesIndex]=await Promise.all([
      window.NpcAvatarPreview.ensurePortraitCosmetics({assetBase:new URL('assets/',docs).href,configBase:new URL('config/',docs).href}),
      fetch(new URL('config/species/index.json',docs)).then(r=>{if(!r.ok)throw Error('species index HTTP '+r.status);return r.json();}),
    ]);
  }catch(error){status('Could not load game data: '+(error?.message||error));return;}
  if(document.readyState==='loading')await new Promise(resolve=>addEventListener('DOMContentLoaded',resolve,{once:true})); // The rig bootstrap applies the authored snapshot (portrait placement/scale, limbs) then.
  status('Loading authored rig profiles…');
  await Promise.all([window.HobunjiLatestAuthoredRigReady,window.HobunjiSpeciesPoseScale?.ready,window.HobunjiCharacterDimensions?.ready]);
  const optionCache=cosmetics.optionCache;
  const pauldrons=[...new Set(optionCache.values())].filter(o=>o?.slot==='pauldron');
  const garmentName=o=>o.id==='none'?'None':(o.label||o.id)+(o.label&&o.label!==o.id?' ('+o.id+')':''); // Species variants share labels; the id tells them apart.
  function fill(select,options,wanted,name=garmentName){
    select.innerHTML='';
    for(const o of options){const opt=document.createElement('option');opt.value=o.id;opt.textContent=name(o);select.append(opt);}
    if([...select.options].some(o=>o.value===wanted))select.value=wanted;
  }
  fill(E.species,(speciesIndex.entries||[]).map(e=>({id:e.speciesId,label:e.label})),saved.species||'kenkari',o=>o.label||o.id);
  if(saved.gender)E.gender.value=saved.gender;
  fill(E.overwear,cosmetics.armPortraitOptions||[NONE],saved.overwear??'rough_cloth_poncho');
  fill(E.pauldron,[NONE,...pauldrons],saved.pauldron||'none');
  fill(E.torso,cosmetics.torsoPortraitOptions||[NONE],saved.torso||'none');
  // Every appearance and headwear slot. 'default' keeps what the species roll gives; headwear starts off (none).
  const SLOT_DEFAULT={hat:'none',hood:'none',mask:'none'};
  const hairLists={hairSide:cosmetics.hairSideOptions||[],hairSideL:cosmetics.hairSideLOptions||[],facialHair:cosmetics.facialHairOptions||[],
    hairFront:cosmetics.hairFrontOptions||[],hairBack:cosmetics.hairBackOptions||[],eyes:cosmetics.eyesOptions||[],upperFace:cosmetics.upperFaceOptions||[],
    hat:cosmetics.hatOptions||[],hood:cosmetics.hoodOptions||[],mask:cosmetics.maskOptions||[]};
  for(const [slot,list] of Object.entries(hairLists)){
    const options=[{id:'default',label:'Species default'},...(list.some(o=>o.id==='none')?[]:[NONE]),...list.filter(o=>o.id!=='default')];
    fill($(slot),options,saved[slot]||SLOT_DEFAULT[slot]||'default',o=>o.id==='default'?o.label:garmentName(o));
  }

  // --- Character build: the same steps the game's portrait characters take, with one chosen outfit. ---
  function seededRandom(text){let h=2166136261;for(const c of text)h=Math.imul(h^c.charCodeAt(0),16777619);return()=>{h=Math.imul(h^(h>>>15),2246822507);h=Math.imul(h^(h>>>13),3266489909);return((h^=h>>>16)>>>0)/4294967296;};}
  async function buildProfile(speciesId,gender){
    const npc={name:'Camera geometry lab',appearance:{speciesId,gender,randomSeed:`camera-geometry-lab:${speciesId}:${gender}`},equippedCosmetics:[],appliedDyes:{}};
    const profile=window.NpcAvatarPreview.buildProfileFromNpcExport(npc);
    if(!profile)throw Error(`No portrait profile for ${speciesId} ${gender}`);
    profile.armCosmetic=optionCache.get(E.overwear.value)||NONE;
    profile.pauldron=optionCache.get(E.pauldron.value)||NONE;
    profile.torsoCosmetic=optionCache.get(E.torso.value)||NONE;
    for(const [slot,list] of Object.entries(hairLists)){const id=$(slot).value;if(id!=='default')profile[slot]=list.find(o=>o.id===id)||optionCache.get(id)||NONE;}
    window.ensurePortraitClothingPaletteColors?.(profile,seededRandom(npc.appearance.randomSeed)); // Fills tint colours a newly chosen garment needs.
    return {npc,profile};
  }
  function dispose(){
    stancePreview.unbind();
    three.inflation?.dispose();three.inflation=null;three.pants=null;built=null;picked=null;
    try{three.feet?.dispose?.();}catch{}
    if(three.avatarModel)try{window.PNGPlaneAvatar.disposeAvatarModel?.(three.avatarModel);}catch{}
    three.rigRoot?.traverse?.(o=>{o.geometry?.dispose?.();for(const m of [].concat(o.material||[])){m?.map?.dispose?.();m?.dispose?.();}});
    three.stanceFrame?.removeFromParent();three.stanceFrame=null;
    three.rigRoot=three.avatarModel=three.feet=null;
  }
  let framed=null;
  function frame(refit){
    if(!three.rigRoot)return;
    if(refit||!framed){
      const box=new THREE.Box3().setFromObject(three.avatarModel||three.rigRoot);if(box.isEmpty())return;box.expandByPoint(new THREE.Vector3(box.min.x,0,box.min.z)); // Portrait down to the floor; the whole rig includes invisible helpers below ground.
      const center=box.getCenter(new THREE.Vector3()),size=box.getSize(new THREE.Vector3());
      const fov=THREE.MathUtils.degToRad(camera.fov),hFov=2*Math.atan(Math.tan(fov/2)*Math.max(.1,camera.aspect));
      three.zoom=Math.max(1.25,(size.y/2+.18)/Math.tan(fov/2),(size.x/2+.18)/Math.tan(hFov/2))+size.z/2;
      framed={x:center.x,y:center.y,z:center.z};
    }
    camera.position.set(framed.x,framed.y,framed.z+three.zoom);camera.lookAt(framed.x,framed.y,framed.z);camera.updateMatrixWorld(true);
  }
  let generation=0;
  async function rebuild(){
    const id=++generation,speciesId=E.species.value,gender=E.gender.value;
    localStorage.setItem(STORE,JSON.stringify({species:speciesId,gender,overwear:E.overwear.value,pauldron:E.pauldron.value,torso:E.torso.value,...Object.fromEntries(Object.keys(hairLists).map(slot=>[slot,$(slot).value]))}));
    status(`Rendering ${speciesId} ${gender} portrait…`);
    try{
      const {npc,profile}=await buildProfile(speciesId,gender);
      const size=Number(window.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar?.previewPortraitCanvasSize)||200;
      const make=()=>Object.assign(document.createElement('canvas'),{width:size,height:size});
      const front=make(),back=make(),head=make();
      const withPauldrons=gameMode||$('labInflatePauldrons').checked; // Overwear, pauldrons, masks, beards and side hair on the inflating plane; with scope "Overwear only" everything else (pants too) stays fully flat.
      const slices=[inflationApi.makeSlices(make,withPauldrons),inflationApi.makeSlices(make,withPauldrons)]; // Exact per-side drawing boundaries from the shared compositor.
      const traces=[inflationApi.makeTrace(size,size),inflationApi.makeTrace(size,size)]; // Which sprite owns every composite pixel.
      await window.NpcAvatarPreview.renderProfileToCanvas(front,profile,{seatId:'camera-geometry-lab',forceEyesOpen:true,overwearSplit:slices[0],spriteTrace:traces[0]});
      await window.NpcAvatarPreview.renderProfileToCanvas(back,profile,{seatId:'camera-geometry-lab',portraitView:'behind',forceEyesOpen:true,overwearSplit:slices[1],spriteTrace:traces[1]});
      slices.forEach((slice,i)=>{slice.trace=traces[i];});
      await window.NpcAvatarPreview.renderProfileToCanvas(head,profile,{seatId:'camera-geometry-lab',onlyHeadSprite:true,forceEyesOpen:true});
      if(id!==generation)return;
      dispose();
      const rig=new THREE.Group();rig.name=`CameraGeometryLabRig_${speciesId}_${gender}`;
      const avatarCfg=window.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar||{};
      const baseWidth=Number(avatarCfg.worldModelWidth)>0?Number(avatarCfg.worldModelWidth):.9;
      const model=window.PNGPlaneAvatar.buildSinglePlaneAvatarModel(THREE,front,{
        backCanvas:back,headCanvas:head,neckRig:true,profile,appearance:npc.appearance,npcRecord:npc,
        modelWidth:baseWidth,modelHeight:baseWidth,name:'CameraGeometryLabPortrait',userData:{source:'camera-geometry-lab',nonInteractive:true},
      });
      model.userData.proceduralHandParent=rig;model.userData.rigAvatarProfile=profile;rig.add(model);
      const modelHeight=Number(model.userData.portraitModelHeight)||baseWidth,modelWidth=Number(model.userData.portraitModelWidth)||baseWidth;
      model.position.y=modelHeight/2;
      const feet=window.ProceduralLegAnimation?.attach?.(THREE,rig,{speciesId,gender,bodyColors:profile.bodyColors||npc.appearance.bodyColors,modelWidth,modelHeight,
        handAttachY:model.userData.handAttachY,name:'CameraGeometryLabFeet',profile,portraitSize:front.width})||null;
      feet?.update?.(0,0,false,null);
      const stanceFrame=new THREE.Group();stanceFrame.name='GeometryLabStanceFrame'; // Unscaled weapon/body-yaw parent, matching the attack editor.
      stanceFrame.add(rig);group.add(stanceFrame);three.stanceFrame=stanceFrame;three.rigRoot=rig;three.avatarModel=model;three.feet=feet;
      const scale=window.HobunjiCharacterRigScale?.scaleFor?.(speciesId,gender)||null;
      window.HobunjiCharacterRigScale?.applyToParent?.(rig,speciesId,gender,scale,0);
      three.pants=null;
      const garmentId=$('labPants').value,Pants=window.PantsGarmentRenderer; // Preview pants: a separate skinned garment that joins the quilt as the sprite 'pants'.
      if(feet&&garmentId&&Pants?.canWearPants?.(speciesId,gender,garmentId)){
        const colors=Pants.appearanceFromBodyColors(profile.bodyColors||npc.appearance.bodyColors);
        three.pants=Pants.attachToLegs(THREE,feet,{avatarGroup:model,speciesId,gender,name:'CameraGeometryLabPants',garmentId,
          imageUrl:new URL('../../'+(window.HOBUNJI_PANTS_RIGS?.garments?.[garmentId]?.image||'assets/cosmetics/clothes/legs/pants_basic.png'),location.href).href, // The tools page is two folders below the assets the garment names relatively.
          appearance:{...colors,primaryHex:colors.primaryHex||'#8a7355',secondaryHex:colors.secondaryHex||'#6e5a40',cut:null},
          overlayMask:Pants.buildOverlayMask(front,profile,{seatId:'camera-geometry-lab',forceEyesOpen:true})})||null;
      }
      stancePreview.bind(model,rig,stanceFrame,speciesId,gender);
      // Whole mode inflates the fully composited canvases themselves (nothing is carved out or left in the flat plane).
      built={overwear:slices,whole:[{ready:true,below:make(),garment:front,above:make(),trace:traces[0]},{ready:true,below:make(),garment:back,above:make(),trace:traces[1]}]};
      attachInflation();
      window.ProceduralHandFrameDriver?.syncNow?.();
      rig.updateMatrixWorld(true);frame(true);
      onCharacter.forEach(f=>{try{f();}catch(e){console.error(e);}});
      status(`${speciesId} ${gender} ready${model.userData.proceduralHandRig?'':' (hands loading…)'}.`);
      if(!model.userData.proceduralHandRig){
        const started=performance.now();
        (function waitHands(){if(id!==generation)return;if(model.userData.proceduralHandRig){status(`${speciesId} ${gender} ready.`);return;}if(performance.now()-started<20000)setTimeout(waitHands,250);else status(`${speciesId} ${gender}: hands did not load.`);})();
      }
    }catch(error){if(id===generation)status('Build failed: '+(error?.message||error));console.error(error);}
  }
  {const pantsSelect=$('labPants'),garments=Object.keys(window.HOBUNJI_PANTS_RIGS?.garments||{});
    for(const id of garments){const option=document.createElement('option');option.value=id;option.textContent=id.replace(/_/g,' ');pantsSelect.appendChild(option);}
    if(garments.includes('pants_basic'))pantsSelect.value='pants_basic';}
  for(const select of [E.species,E.gender,E.overwear,E.pauldron,E.torso,$('labPants'),$('labInflatePauldrons'),...Object.keys(hairLists).map($)])select.addEventListener('change',rebuild);
  rebuild();
})().catch(error=>{
  const status=document.getElementById('status');
  if(status)status.textContent='Runtime startup failed: '+(error?.message||String(error));
  console.error(error);
});
