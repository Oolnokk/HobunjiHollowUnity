// Independently spawned mini-cliff Puzzle Cave entrances, using the same plateau route,
// authored furniture, music bridge, world transitions and dynamic collision
// contracts as the rest of Hobunji Hollow.
(function(root,factory){
  const api=factory(root);
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.PuzzleCaveEntrances=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(root){
  'use strict';
  const areas=new Map(); // Area -> mounted portal records; used for scene cleanup and per-frame transition admission.
  const glyphTextures=new Map(); // Shared immutable Scratchbone textures reused by every exterior music score; portal teardown disposes materials, not their shared maps.
  const glyphImages=new Map(); // The original loaded numeral images are reused to paint a blurred, padded glow rather than enlarging the carving.
  const glyphHalos=new Map(); // One stationary soft-halo texture per note reused by every cliff score.
  let pillarTexture=null; // Shared carved-smooth texture for a supported pillar when an actual wall has no usable vertical face.
  const SCORE_STEP_X=.23,SCORE_STEP_Y=.27; // Scratchbone layout spacing, reused for wall plaques and narrower standing pillars.
  const SCORE_WALL_COLUMNS=6,SCORE_PILLAR_COLUMNS=2; // A free-standing pillar is deliberately narrower than a genuine wall.
  const SCORE_NOTE_OVERLAY_ORDER=1202; // OutlineRenderPerformance reserves CanvasTexture planes at renderOrder>=1200 for its final, post-shell overlay; note ink/glows reuse that pass only while their plate is active.
  let deps=null; // WildlifeSpawn's existing game adapter, used for authoritative player, layouts and scene transitions.
  let lastArea=null; // Tracks the immediately previous area so returning from a cave can restore its actual elevated balcony support.
  const portalTag='puzzle-cave-cliff-door'; // Consistent debugging and collider identity for each generated entrance.
  const MAX_PLATE_RADIUS=.46; // One-tile maximum; narrower caps may need a smaller but fully supported slab.
  const DOOR_WALL_CLEARANCE=.22; // The normal-size authored door sits slightly in front of mini-cliff rock, never buried in its surface.
  const hash=value=>{let h=2166136261>>>0;for(const c of String(value)){h^=c.charCodeAt(0);h=Math.imul(h,16777619)>>>0;}return h>>>0;};
  const clamp=(n,lo,hi)=>Math.max(lo,Math.min(hi,n));
  const distance=(a,b)=>Math.hypot(Number(a?.x)-Number(b?.x),Number(a?.z)-Number(b?.z));
  const safeArea=area=>String(area||'');
  const sceneGroupName=area=>portalTag+'-'+area;

  function init(injectedDeps={}){deps=injectedDeps;} // Reuses the game-injected player and tile size instead of a second set of globals.
  function eligibleShelf(shelf){
    return !!shelf?.base?.footprint?.length && Array.isArray(shelf.footprint) && shelf.footprint.length>=2 &&
      Number.isFinite(shelf.y) && shelf.y>0 && Number(shelf.width)>=1.7 &&
      Number(shelf.depth)>=1 && shelf.tangent && shelf.normal;
  }
  function plan(network,sites=[]){
    const shelves=(network?.balconies||[]).filter(eligibleShelf); // Only genuine walkable elevated mini-cliffs; never synthetic ground-level doors.
    const taken=new Set(),out=[];
    const available=(sites||[]).filter(p=>p?.contents==='puzzle_cave').slice()
      .sort((a,b)=>String(a.mapId).localeCompare(String(b.mapId)));
    for(const site of available){
      const anchor=site.mouthAnchor||{x:0,y:0};
      const source={x:Number(anchor.x)+.5,z:Number(anchor.y)+.5};
      const candidates=shelves.filter(s=>!taken.has(s.id) && (!site.shelfId || site.shelfId===s.id)).sort((a,b)=>{
        const d=distance(source,a)-distance(source,b);
        return d || String(a.id).localeCompare(String(b.id));
      });
      for(const shelf of candidates){
        const normal=shelf.normal,tangent=shelf.tangent;
        const nearBack={x:shelf.x-normal.x*(shelf.depth*.5-.18),z:shelf.z-normal.z*(shelf.depth*.5-.18)};
        const supports=(x,z)=>root.CliffRouteNetwork?.shelfContains?.(shelf,x,z,-.13)!==false;
        const entryTiles=shelf.footprint
          .filter(t=>supports(t.c+.5,t.r+.5))
          .sort((a,b)=>distance(nearBack,{x:a.c+.5,z:a.r+.5})-distance(nearBack,{x:b.c+.5,z:b.r+.5}));
        if(!entryTiles.length)continue; // A transition tile must actually lie inside the walkable cap outline.
        const entry=entryTiles[0]; // The actual raised tile is authoritative for the world transition, never lower ground.
        const door={x:nearBack.x+normal.x*DOOR_WALL_CLEARANCE,z:nearBack.z+normal.z*DOOR_WALL_CLEARANCE,y:shelf.y}; // Offset toward the open balcony, preserving the same support and collider coordinates.
        const preferred={x:shelf.x+normal.x*Math.min(.68,shelf.depth*.36),
          z:shelf.z+normal.z*Math.min(.68,shelf.depth*.36)};
        const samples=[]; // Valid footfall points and exact rim clearance on the irregular mini-cliff cap.
        const addSamples=offsets=>{
          for(const tile of shelf.footprint)for(const dx of offsets)for(const dz of offsets){
            const x=tile.c+.5+dx,z=tile.r+.5+dz;
            if(!supports(x,z)||Math.hypot(x-(entry.c+.5),z-(entry.r+.5))<=.65
              ||Math.hypot(x-door.x,z-door.z)<=.58)continue; // Keep the plate separate from the transition.
            const clearance=root.CliffRouteNetwork?.shelfClearanceAt?.(shelf,x,z) ?? MAX_PLATE_RADIUS+.02;
            const radius=Math.min(MAX_PLATE_RADIUS,clearance-.02); // Small physical margin prevents stone from hanging over the cap.
            if(radius>0)samples.push({x,z,radius});
          }
        };
        addSamples([0,-.28,.28]); // Preserve the existing center preference where the full-size slab fits.
        if(!samples.some(p=>p.radius===MAX_PLATE_RADIUS))addSamples([0,-.14,.14,-.28,.28,-.42,.42]);
        if(!samples.length)continue; // Never mount a slab without a supported center.
        samples.sort((a,b)=>b.radius-a.radius||distance(a,preferred)-distance(b,preferred));
        const plate={...samples[0],y:shelf.y}; // Retain the entrance, shrinking only if no full-radius location fits.
        taken.add(shelf.id);
        const kind=root.CaveSiteSystem?.exteriorPuzzleKind?.(site)
          || (hash(site.signature+':outdoor-song')%2===0?'timedMelody':'cavePressurePlate'); // Share exterior choice with the cavern generator.
        const melody=kind==='timedMelody';
        out.push({mapId:site.mapId,denId:site.denId,site,shelf,door,plate,entry,
          tangent,normal,requiresSong:melody,difficulty:1+(hash(site.signature+':outdoor-difficulty')%5)});
        break;
      }
    }
    return out;
  }
  function stateFor(portal){
    return root.CaveSiteSystem?.exteriorPuzzleState?.(portal.mapId)||{solved:false,tier:1};
  }
  function transitionPool(area){
    const layout=deps?.zoneLayouts?.get?.(area),scene=deps?.zoneScenes?.get?.(area);
    return [...new Set([...(layout?.transitions||[]),...(scene?.transitions||[])])]; // Cached scene can own a DIFFERENT transition object from its layout.
  }
  function ensureIndependentTransitions(area,portal) {
    if(portal.site?.source !== 'independent_cliff')return; // Ordinary cave anchors are never involved in these player-only gates.
    const layout=deps?.zoneLayouts?.get?.(area),info=deps?.zoneScenes?.get?.(area);
    const pools=[layout?.transitions,info?.transitions].filter(Array.isArray); // Scene transitions can be copied later than the layout during construction.
    for(const pool of new Set(pools)){
      if(pool.some(t=>t?.targetMapId===portal.mapId))continue;
      const transition={id:'den_'+portal.denId+'_enter',label:'Small Stone Door',
        col:portal.entry.c,row:portal.entry.r,area,target:'puzzle_cave_locked',
        targetMapId:portal.mapId,targetSpotId:'den_exit',puzzleCaveOnly:true}; // Both cached and fresh entry use the generated cavern's named walkable entrance. // No animal-den footprint, faction/aggro marker, or hostile-interaction target.
      pool.push(transition);
      portal.ownedTransitions.push({pool,transition}); // Exact references removed on scene retirement.
    }
  }
  function applyTransitions(area,portal,enabled){
    for(const t of transitionPool(area)){
      if(t?.targetMapId!==portal.mapId && t?.id!=='den_'+portal.denId+'_enter')continue;
      if(!t.__puzzleCaveOriginal)t.__puzzleCaveOriginal={col:t.col,row:t.row,target:t.target}; // Original position restored when cliff geometry regenerates without a suitable balcony.
      t.col=portal.entry.c;t.row=portal.entry.r;
      t.target=enabled?'building':'puzzle_cave_locked'; // The existing checkTransitionSpots only accepts recognized target types.
      t.puzzleCaveCliffY=portal.shelf.y;
      t.puzzleCaveCliffId=portal.shelf.id;
    }
  }
  function restoreTransitions(area,portal){
    for(const t of transitionPool(area)){
      if(t?.targetMapId!==portal.mapId && t?.id!=='den_'+portal.denId+'_enter')continue;
      const o=t.__puzzleCaveOriginal;
      if(o){t.col=o.col;t.row=o.row;t.target=o.target;delete t.__puzzleCaveOriginal;}
      delete t.puzzleCaveCliffY;delete t.puzzleCaveCliffId;
    }
  }
  function concealDenFacade(portal){
    const scene=deps?.zoneScenes?.get?.(portal.area)?.scene||areas.get(portal.area)?.scene;
    // A den without a facade mesh never reports hidden, so update() calls this
    // every frame; getObjectByName walks the whole zone scene. Reuse the group
    // while it is still attached to this scene, and retry the scene-wide search
    // for a missing group at most every 0.75 s (the late-mesh check cadence).
    let group=portal.denFacadeGroup;
    if(!group||portal.denFacadeScene!==scene||!isAttachedTo(group,scene)){
      group=null;
      const now=root.performance?.now?.() ?? Date.now();
      if(portal.denFacadeScene!==scene||!(now-(portal.denFacadeSearchAt||-Infinity)<750)){
        portal.denFacadeSearchAt=now;
        group=scene?.getObjectByName?.('animalDenEntrances')||null;
      }
      portal.denFacadeGroup=group;portal.denFacadeScene=scene;
    }
    let hidden=false;
    for(const mesh of group?.children||[])if(String(mesh.userData?.denId)===String(portal.denId)){
      if(!portal.hiddenDenMeshes.has(mesh))portal.hiddenDenMeshes.set(mesh,mesh.visible); // Preserve each authored facade's original visibility for scene retirement.
      mesh.visible=false;hidden=true; // Never leave the legacy cave facade overlapping the cliff-mounted entrance.
    }
    portal.facadeHidden=hidden;
    return hidden;
  }
  function isAttachedTo(object,scene){
    for(let node=object;node;node=node.parent)if(node===scene)return true;
    return false;
  }
  function syncTransitionRing(portal,allowed){
    const scene=deps?.zoneScenes?.get?.(portal.area)?.scene;
    if(!scene)return;
    if(!portal.ring){
      portal.ring=(scene.children||[]).find(mesh=>mesh.userData?.mapEditorRef?.kind==='spot' &&
        mesh.userData.mapEditorRef.id==='den_'+portal.denId+'_enter')||null;
    }
    if(!portal.ring)return;
    if(!portal.ringRelocated){
      portal.originalRingPosition={x:portal.ring.position.x,y:portal.ring.position.y,z:portal.ring.position.z}; // Preserve the actual cached scene marker for zone rebuilds.
      portal.ring.position.set(portal.entry.c+.5,portal.shelf.y+.02,portal.entry.r+.5);
      portal.ringRelocated=true; // The old ground-level den's marker follows the elevated route exactly once.
    }
    portal.ring.visible=allowed; // A locked gate cannot display a misleading golden "enter" ring.
  }
  function hasPortal(area,denId){
    return !!areas.get(safeArea(area))?.portals?.some(r=>String(r.denId)===String(denId));
  }
  function isGateLocked(portal){return portal.spent||!portal.solved;} // The single-step plate also locks its stone door until completed.
  function frameToShelf(model,portal){
    model.position.set(portal.door.x,portal.door.y,portal.door.z);
    model.rotation.y=Math.atan2(portal.normal.x,portal.normal.z);
    model.scale.setScalar(1); // Authored cliffDoor already matches woodenDoor's 1x1 tile dimensions; wilderness tiles must not be scaled a second time.
    model.userData.puzzleCaveCliffDoor=true;
  }
  function scoreSurfaceKind(mesh,face){
    if(!mesh?.isMesh)return null;
    const type=mesh.userData?.melodyScoreSurface; // Authored vertical fixtures opt in explicitly; never infer a wall from a snowy floor's mesh name.
    if(type==='cliffWall')return type; // Only an explicitly authored exterior cliff, never cave rock or an unrelated wall.
    if(face?.materialIndex!==1)return null; // Procedural cliff rock uses material 1; snow/grass terrain caps use material 0.
    if(mesh.userData?.cliffGenerated===true)return 'cliffWall';
    if(mesh.userData?.hobunjiGroundSurface===true&&
      (/_plateau_mesa_/.test(String(mesh.name||''))||mesh.userData.plateauMesaRenderBatchMapId))
      return 'cliffWall';
    return null;
  }
  function scoreLayout(count,columns){
    const cols=Math.min(columns,count),rows=Math.ceil(count/cols);
    return {columns:cols,rows,width:cols*SCORE_STEP_X+.12,height:rows*SCORE_STEP_Y+.16};
  }
  function findVerticalScoreFace(portal,scene,layout){
    const THREE=root.THREE;
    if(!THREE?.Raycaster||!THREE?.Vector3||!scene?.traverse)return null;
    const surfaces=[]; // Whitelisted EXTERIOR cliff rock only; exclude cavern walls, snow caps, doors and arbitrary furniture.
    scene.traverse(mesh=>{
      if(!mesh?.isMesh||!mesh.geometry||!mesh.visible)return;
      for(let parent=mesh.parent;parent;parent=parent.parent)if(!parent.visible)return;
      if(scoreSurfaceKind(mesh,{materialIndex:1})||scoreSurfaceKind(mesh,{materialIndex:0}))surfaces.push(mesh);
    });
    if(!surfaces.length)return null;
    scene.updateWorldMatrix?.(true,true);
    const from=new THREE.Vector3(portal.plate.x,portal.plate.y+1.4,portal.plate.z); // Player-eye rays guarantee the notes can be read from the active plate.
    const ray=new THREE.Raycaster(); // Built once during scene creation, not in the per-frame music clock.
    ray.far=6;
    const verticalFace=hit=>{
      if(!scoreSurfaceKind(hit?.object,hit?.face)||!hit.face?.normal)return null;
      const n=hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
      if(Math.abs(n.y)>.25)return null; // A steep rocky wall is fine; a horizontal snowy cap or slanted roof is not.
      const size=Math.hypot(n.x,n.z);
      if(size<.9)return null;
      n.x/=size;n.z/=size;n.y=0;
      if(n.x*(from.x-hit.point.x)+n.z*(from.z-hit.point.z)<.15)return null;
      return n;
    };
    for(let i=0;i<16;i++){
      const angle=(i+1)*Math.PI/8; // Search every compass sector for an actual player-facing exposed cliff face.
      ray.set(from,new THREE.Vector3(Math.sin(angle),0,Math.cos(angle)));
      ray.far=6;
      for(const hit of ray.intersectObjects(surfaces,false)){
        const normal=verticalFace(hit);
        if(!normal||hit.point.y-layout.height/2<portal.shelf.y+.12||
          Math.hypot(hit.point.x-portal.door.x,hit.point.z-portal.door.z)<.72)continue; // Keep the entire plaque above the walkable shelf and away from its active door.
        const yaw=Math.atan2(normal.x,normal.z);
        let fits=true;
        for(const horizontal of [-layout.width/2,layout.width/2])for(const vertical of [-layout.height/2,layout.height/2]){
          const edge=new THREE.Vector3(hit.point.x+Math.cos(yaw)*horizontal,hit.point.y+vertical,
            hit.point.z-Math.sin(yaw)*horizontal);
          const direction=edge.clone().sub(from);
          const length=direction.length();
          if(length<.01){fits=false;break;}
          ray.set(from,direction.normalize());
          ray.far=length+.20;
          const edgeHit=ray.intersectObjects(surfaces,false).find(candidate=>
            candidate.object===hit.object && verticalFace(candidate) &&
            candidate.point.distanceTo(edge)<.16); // All four corners must actually meet the same wall, never air or snow.
          if(!edgeHit){fits=false;break;}
        }
        if(fits)return {kind:scoreSurfaceKind(hit.object,hit.face),x:hit.point.x+normal.x*.045,
          y:hit.point.y,z:hit.point.z+normal.z*.045,yaw,surface:hit.object.name||'authored-wall'};
      }
    }
    return null;
  }
  function supportedScorePillarPair(portal,layout){
    const shelf=portal.shelf,t=portal.tangent,n=portal.normal;
    const supports=(x,z)=>root.CliffRouteNetwork?.shelfContains?.(shelf,x,z,-.05)!==false;
    const footprint=.19; // Each post's capped plinth has a small square footing on the real mini-cliff shelf.
    const clear=p=>Math.hypot(p.x-portal.plate.x,p.z-portal.plate.z)>.37
      &&Math.hypot(p.x-(portal.entry.c+.5),p.z-(portal.entry.r+.5))>.27
      &&Math.hypot(p.x-portal.door.x,p.z-portal.door.z)>.49;
    const grounded=p=>[-1,1].every(side=>[-1,1].every(front=>
      supports(p.x+t.x*footprint*side+n.x*footprint*front,
        p.z+t.z*footprint*side+n.z*footprint*front)));
    const points=(forward,offset)=>[-1,1].map(side=>({
      x:portal.door.x+t.x*side*offset+n.x*forward,
      z:portal.door.z+t.z*side*offset+n.z*forward,
    })); // Always mirror around the door's actual axis rather than choosing unrelated rock faces.
    for(const forward of [.30,.46,.17,.62,.76])for(const offset of [.70,.62,.54,.78,.48]){
      const posts=points(forward,offset);
      if(posts.every(p=>grounded(p)&&clear(p)))return {
        kind:'pillarPair',x:(posts[0].x+posts[1].x)/2,z:(posts[0].z+posts[1].z)/2,
        y:shelf.y+(layout.height+.18)/2+.015,posts,grounded:true,surface:'symmetrical-supported-porch',
      };
    }
    // Extremely narrow irregular shelves may not accommodate two independent ground pads.
    // Anchor the pair to the existing door jamb instead; never fall back to an unpredictable cliff texture.
    const posts=points(.13,.72);
    return {kind:'pillarPair',x:(posts[0].x+posts[1].x)/2,z:(posts[0].z+posts[1].z)/2,
      y:shelf.y+(layout.height+.18)/2+.015,posts,grounded:false,surface:'symmetrical-door-jamb'};
  }
    function litGlyphTexture(THREE,number){
    let texture=glyphTextures.get(number);
    if(texture)return texture;
    const url='assets/hud/scratchbone'+number+'.png'; // The authored Scratchbone images contain BLACK RGB ink; tinting that ink alone can never produce a luminous glyph.
    if(root.document?.createElement&&THREE.CanvasTexture){
      const canvas=root.document.createElement('canvas');canvas.width=canvas.height=1;
      texture=root.HobunjiSpritePngSurface?.makeCanvasTexture?.(THREE,canvas,'outdoor-scratchbone-'+number)
        ||new THREE.CanvasTexture(canvas); // A single reusable white-alpha mask per note preserves the source silhouette.
      if(THREE.SRGBColorSpace)texture.colorSpace=THREE.SRGBColorSpace;
      new THREE.TextureLoader().load(url,source=>{
        const image=source?.image;
        if(!image?.width||!image?.height)return;
        canvas.width=image.width;canvas.height=image.height;
        const ctx=canvas.getContext('2d');
        if(!ctx)return;
        ctx.clearRect(0,0,canvas.width,canvas.height);
        ctx.drawImage(image,0,0);
        ctx.globalCompositeOperation='source-in';
        ctx.fillStyle='#ffffff';
        ctx.fillRect(0,0,canvas.width,canvas.height); // Recolor only opaque/translucent pixels, retaining the PNG's alpha antialiasing.
        ctx.globalCompositeOperation='source-over';
        texture.needsUpdate=true;
        glyphImages.set(number,image);
        glyphHalos.get(number)?.paint(image); // The same PNG load also fills the diffused light texture.
        source.dispose?.(); // The original black texture is only an image carrier; its GPU allocation is unnecessary.
      },undefined,error=>root.__farmLog?.('[puzzle-cave] Scratchbone glow texture failed: '+error,'warn'));
    }else{
      texture=new THREE.TextureLoader().load(url); // Minimal non-DOM test/render adapter fallback.
      if(THREE.SRGBColorSpace)texture.colorSpace=THREE.SRGBColorSpace;
    }
    glyphTextures.set(number,texture);
    return texture;
  }
  function softGlyphTexture(THREE,number){
    const source=litGlyphTexture(THREE,number);
    if(!root.document?.createElement||!THREE.CanvasTexture)return source;
    if(glyphHalos.has(number))return glyphHalos.get(number).texture;
    const canvas=root.document.createElement('canvas');
    canvas.width=canvas.height=128;
    const texture=root.HobunjiSpritePngSurface?.makeCanvasTexture?.(THREE,canvas,'outdoor-scratchbone-halo-'+number)
      ||new THREE.CanvasTexture(canvas);
    if(THREE.SRGBColorSpace)texture.colorSpace=THREE.SRGBColorSpace;
    const paint=image=>{
      const ctx=canvas.getContext?.('2d');
      if(!ctx||!image?.width||!image?.height)return;
      ctx.clearRect(0,0,128,128);
      ctx.filter='blur(7px)';
      ctx.drawImage(image,32,32,64,64); // Extra transparency creates a penumbra without scaling any carved numeral.
      ctx.filter='none';
      texture.needsUpdate=true;
    };
    glyphHalos.set(number,{texture,paint});
    if(glyphImages.has(number))paint(glyphImages.get(number));
    return texture;
  }
  function scratchboneMaterial(THREE,texture,options,name){
    const shared=root.RuinMelodyGlyphDecal?.makeInkMaterial;
    if(typeof shared==='function')return shared(texture,options,name);
    const material=new THREE.MeshBasicMaterial({map:texture,...options});
    material.onBeforeCompile=shader=>{
      shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`
        #ifdef USE_MAP
          diffuseColor.a *= texture2D(map, vUv).a;
        #endif
      `); // Standalone fallback mirrors the Witch-bomb's alpha-only additive engravings.
    };
    root.HobunjiNodePorts?.mapAlphaOnly(material); // WebGPURenderer twin.
    return material;
  }
  function makeGlyphs(portal,rootGroup){
    const THREE=root.THREE;
    if(!portal.song||!THREE?.TextureLoader)return;
    const count=portal.song.notes.length;
    const cliff=findVerticalScoreFace(portal,rootGroup.parent,scoreLayout(count,SCORE_WALL_COLUMNS)); // Stable exterior rock faces are now valid; never trace arbitrary cavern walls.
    const layout=scoreLayout(count,cliff?SCORE_WALL_COLUMNS:SCORE_PILLAR_COLUMNS);
    const mount=cliff||supportedScorePillarPair(portal,layout); // Purpose-built matching pillars remain the safe fallback.
    if(!mount)return;
    const yaw=cliff?cliff.yaw:Math.atan2(portal.plate.x-mount.x,portal.plate.z-mount.z);
    let localPosts=null; // Only paired scores need mirrored post coordinates; cliff scores use a single flat vertical layout.
    if(!cliff){
      if(!mount.grounded)root.__farmLog?.('[puzzle-cave] pair anchored to the doorway on narrow shelf '+portal.mapId,'warn');
      localPosts=mount.posts.map(p=>({
        x:(p.x-mount.x)*Math.cos(yaw)-(p.z-mount.z)*Math.sin(yaw),
        z:(p.x-mount.x)*Math.sin(yaw)+(p.z-mount.z)*Math.cos(yaw),
      }));
      const stoneRoot=new THREE.Group();
      stoneRoot.name='puzzle-cave-score-pillar-pair';
      stoneRoot.position.set(mount.x,mount.y,mount.z);
      stoneRoot.rotation.y=yaw;
      rootGroup.add(stoneRoot);portal.scoreStone=stoneRoot;
      if(!pillarTexture){
        pillarTexture=new THREE.TextureLoader().load('assets/textures/carved_smooth.png');
        if(THREE.SRGBColorSpace)pillarTexture.colorSpace=THREE.SRGBColorSpace;
      }
      const postHeight=layout.height+.18;
      for(const [index,p] of localPosts.entries()){
        const material=new THREE.MeshBasicMaterial({map:pillarTexture,color:0x7a746b});
        const post=new THREE.Mesh(new THREE.BoxGeometry(.34,postHeight,.30),material);
        post.name='puzzle-cave-score-pillar-'+index;
        post.position.set(p.x,0,p.z-.10);
        stoneRoot.add(post);
        for(const [name,height,width,depth] of [['cap',.085,.45,.40],['plinth',.075,.46,.41]]){
          const trim=new THREE.Mesh(new THREE.BoxGeometry(width,height,depth),
            new THREE.MeshBasicMaterial({map:pillarTexture,color:0x918779}));
          trim.name='puzzle-cave-score-pillar-'+name+'-'+index;
          trim.position.set(p.x,name==='cap'?postHeight/2-height/2:-postHeight/2+height/2,p.z-.10);
          stoneRoot.add(trim);
        }
      }
    }
    const board=new THREE.Group();
    board.name='puzzle-cave-exterior-score';
    board.userData.scoreOcclusion='post-composite-notes'; // Only its three glyph planes enter the existing final overlay; the supporting stone retains real terrain depth.
    board.position.set(mount.x,mount.y,mount.z);
    board.rotation.y=yaw;
    for(let index=0;index<count;index++){
      const note=portal.song.notes[index],glyphNumber=note.index+1;
      const texture=litGlyphTexture(THREE,glyphNumber); // Original glyph mask remains perfectly fixed in size.
      const haloTexture=softGlyphTexture(THREE,glyphNumber); // Blurred emission softens the glow without enlarging the Scratchbone carving.
      const column=index%layout.columns,row=Math.floor(index/layout.columns);
      const x=cliff?(column-(layout.columns-1)/2)*SCORE_STEP_X:localPosts[column].x;
      const y=(layout.rows-1)/2*SCORE_STEP_Y-row*SCORE_STEP_Y;
      const z=cliff?0:localPosts[column].z; // Cliff glyphs stay above one validated rock face; paired glyphs track their matching pillar.
      const outer=new THREE.Mesh(new THREE.PlaneGeometry(.61,.72),
        scratchboneMaterial(THREE,haloTexture,{color:0xeaf5ff,transparent:true,opacity:.045,
          blending:THREE.AdditiveBlending,depthTest:false,depthWrite:false,side:THREE.DoubleSide},'exterior-score-outer-'+index));
      outer.name='puzzle-cave-outdoor-glyph-outer-glow-'+index;
      outer.userData.puzzleCaveScoreOverlay=true; // Final-pass character-depth mask protects the player's and NPCs' silhouettes.
      outer.position.set(x,y,z+.065);
      outer.frustumCulled=false;
      outer.renderOrder=SCORE_NOTE_OVERLAY_ORDER; // CanvasTexture + depthTest=false make this halo eligible for the existing post-composite overlay instead of only Three's base-pass sorting.
      // The wide static halo gains/loses opacity under the song clock; no scaling or sine pulsing.
      board.add(outer);portal.glyphOuterGlows.push(outer);
      const glow=new THREE.Mesh(new THREE.PlaneGeometry(.37,.46),
        scratchboneMaterial(THREE,haloTexture,{color:0xeaf5ff,transparent:true,opacity:.11,
          blending:THREE.AdditiveBlending,depthTest:false,depthWrite:false,side:THREE.DoubleSide},'exterior-score-halo-'+index));
      glow.name='puzzle-cave-outdoor-glyph-glow-'+index;
      glow.userData.puzzleCaveScoreOverlay=true; // Same actor-masked overlay as the note's authored ink.
      glow.position.set(x,y,z+.073);
      glow.frustumCulled=false;glow.renderOrder=SCORE_NOTE_OVERLAY_ORDER+1;
      // Brightness and hue lerp on each authored song update, independent of frame rate.
      board.add(glow);portal.glyphGlows.push(glow);
      const material=scratchboneMaterial(THREE,texture,{color:0xeaf5ff,transparent:true,depthTest:false,depthWrite:false,side:THREE.DoubleSide},'exterior-score-ink-'+index);
      const mesh=new THREE.Mesh(new THREE.PlaneGeometry(.20,.24),material);
      mesh.name='puzzle-cave-outdoor-glyph-'+index;
      mesh.userData.puzzleCaveScoreOverlay=true; // Draws through cliffs, but not through closer characters.
      mesh.position.set(x,y,z+.086);
      mesh.renderOrder=SCORE_NOTE_OVERLAY_ORDER+2; // Ink draws after both halos, including after the outline composite; its parent board still gates visibility to the plate.
      mesh.frustumCulled=false;
      mesh.userData.noOutline=true; // The flat authored PNG supplies its own contour; never add a 3D outline shell.
      board.add(mesh);portal.glyphs.push(mesh); // Original note order is preserved across the two physical posts.
    }
    rootGroup.add(board);
    portal.scoreBoard=board;
    portal.scoreSurface=mount;
    portal.releaseMelodyCamera=root.MelodyCameraFraming?.register?.({
      area:portal.area,plate:portal.plate,glyphs:portal.glyphs,
      isActive:()=>!portal.disposed&&!portal.solved&&portal.lastDown&&!!portal.scoreBoard?.visible,
    }); // Preserve the newest discovery-gated camera framing alongside post-composite note masks.
    board.visible=false; // Plate-gated light and ink; fallback pillars remain visible, while an exterior cliff needs no added masonry.
    refreshScoreGlow(portal);
  }
    function createPresentation(portal,scene){
    const THREE=root.THREE;
    if(!THREE?.Group||!scene?.add)return;
    const group=new THREE.Group();
    group.name=portalTag+'-'+portal.denId;
    scene.add(group);portal.visualRoot=group;
    // The plate belongs on the registered cap, not at terrain height underneath.
    {
      const radius=portal.plate.radius; // The exact same radius drives the mesh, support, artwork and trigger.
      const plate=new THREE.Mesh(new THREE.CylinderGeometry(radius,radius,.09,24),
        root.ProceduralFurniture?.makePartMaterial?.({
          materialTexture:'carved_smooth.png',materialLighting:'unlit',materialFillMode:'never',color:'#7a746b',
        })||new THREE.MeshBasicMaterial({color:0x7a746b})); // PNG stone even if the Tankan artwork loader is unavailable.
      plate.name='puzzle-cave-exterior-plate';
      plate.position.set(portal.plate.x,portal.plate.y+.035,portal.plate.z);
      group.add(plate);portal.plateMesh=plate;
      const surfaces=root.DynamicSurfaces; // The slab adds support above its existing cliff shelf.
      const support=surfaces?.pressurePlateSurface?.(plate,{
        id:portalTag+':plate:'+portal.area+':'+portal.denId,
        scope:portalTag+':'+portal.area,plateArea:portal.area,
        shelfId:portal.shelf.id, // The live slab and its structural cap share the cliff landing owner.
      });
      if(support){surfaces.registerSurface(support);portal.plateSurfaceId=support.id;}
      portal.plateArt=root.PuzzleCavePlateArt?.decorate?.(THREE,plate,{
        radius,thickness:.09,
        toward:{x:portal.door.x-portal.plate.x,z:portal.door.z-portal.plate.z}
      })||null; // Furniture Author carved_smooth stone plus hao'uun in the shared Tankan font.
      portal.plateSignal=root.FurniturePatternSurfaces?.attachStoneSignal?.(plate,{
        width:.11*radius/MAX_PLATE_RADIUS,height:.11*radius/MAX_PLATE_RADIUS,idleColor:'#a3dcc2',activeColor:'#ffe18a',
      }); // Small edge rune reports completion without covering the Tankan inscription or recoloring stone.
      if(portal.plateSignal)portal.plateSignal.glyph.position.x=.31*radius/MAX_PLATE_RADIUS; // Center of the glyph sits safely within the circular plate's outer rim.
      if(portal.solved)portal.plateSignal?.setActive(true); // Persisted music and simple-plate completions light their rune upon re-entry.
    }
    const furniture=root.AuthoredFurniture;
    Promise.resolve(furniture?.load?.('cliffDoor')).then(data=>{
      if(!data||portal.disposed||portal.spent||portal.visualRoot!==group||!furniture?.buildGroup)return;
      const model=furniture.buildGroup({...data,puzzle:null}); // Locked doors cannot be toggled by ordinary furniture interactions.
      frameToShelf(model,portal);
      group.add(model);portal.doorModel=model;
      portal.slab=model.userData?.meshById?.get?.('cliff_door_slab')||null;
      portal.slabMotion=data.puzzle?.motion?.parts?.cliff_door_slab||null;
      makeGlyphs(portal,group);
      moveSlab(portal);
    }).catch(e=>root.__farmLog?.('[puzzle-cave] cliff door failed: '+e.message,'warn'));
  }
  function collapsePortal(portal){
    if(portal.spent)return;
    portal.spent=true;portal.solved=true;portal.rise=1;
    portal.releaseMelodyCamera?.();
    if(portal.noteHandler)root.removeEventListener?.('hobunji-kurraya-puzzle-note',portal.noteHandler);
    portal.noteHandler=null;portal.session=null;
    if(portal.plateMesh)portal.plateMesh.visible=false;
    if(portal.plateSurfaceId){root.DynamicSurfaces?.remove?.(portal.plateSurfaceId);portal.plateSurfaceId=null;}
    if(portal.blockerId){root.DynamicSurfaces?.remove?.(portal.blockerId);portal.blockerId=null;} // Spent gates do not retain collision callbacks.
    if(portal.scoreBoard)portal.scoreBoard.visible=false;
    if(portal.doorModel)portal.doorModel.visible=false;
    applyTransitions(portal.area,portal,false);syncTransitionRing(portal,false);
    const furniture=root.AuthoredFurniture,group=portal.visualRoot;
    Promise.resolve(furniture?.load?.('ruinEntranceDoorRubble')).then(data=>{
      if(!data||portal.disposed||portal.visualRoot!==group||!group||!furniture?.buildGroup)return;
      const model=furniture.buildGroup({...data,puzzle:null}); // Reuse authored rubble at the scale of the small stone door.
      frameToShelf(model,portal);model.scale.setScalar(.34);
      group.add(model);portal.doorModel=model;
    }).catch(e=>root.__farmLog?.('[puzzle-cave] collapsed door art: '+e.message,'warn'));
  }
  function moveSlab(portal){
    if(portal.slab&&portal.slabMotion){
      const t=clamp(portal.rise,0,1),ease=t*t*(3-2*t);
      const off=portal.slabMotion.off,on=portal.slabMotion.on;
      portal.slab.position.y=off.y+(on.y-off.y)*ease;
      portal.slab.scale.z=off.sz+(on.sz-off.sz)*ease;
    }
    if(portal.scoreBoard)portal.scoreBoard.visible=!!portal.lastDown&&!portal.solved&&portal.rise<.95; // A surface-bound inscription never travels with the door slab.
  }
  function refreshScoreGlow(portal,dt=0){
    const snap=portal.progress;
    if(!snap)return;
    const animate=root.PuzzleCaveMelody?.advanceGlyphGlow; // Shared fixed-geometry transitions for the indoor and outdoor timed scores.
    for(let i=0;i<portal.glyphs.length;i++){
      const glyph=portal.glyphs[i];
      const current=i===snap.activeIndex,accepted=i<snap.progress;
      const rejected=portal.flashRemaining>0&&i===portal.flashGlyphIndex;
      if(typeof animate==='function')animate(glyph,{
        current,accepted,rejected,dt,
        halo:portal.glyphGlows[i]?.material,outer:portal.glyphOuterGlows[i]?.material,
      });
      else glyph.material?.color?.setHex?.(rejected?0xff6666:accepted?0x80ffbb:current?0xffec64:0xeaf5ff);
    }
  }
  function attachMusic(portal){
    if(!portal.requiresSong||!root.PuzzleCaveMelody?.generate||!root.PuzzleCaveMelody?.createSession)return;
    const song=root.PuzzleCaveMelody.generate(portal.site.signature+':outdoor',{difficulty:portal.difficulty});
    portal.song=song;
    portal.session=root.PuzzleCaveMelody.createSession(song,{
      lookaheadMs:root.AudioSystem?.metronomeLookaheadMs||0, // Uses the performance transport's 90 ms lookahead when the game's Web Audio adapter is installed.
      clockMs:root.AudioSystem?.metronomeLookaheadMs?()=>root.performance?.now?.()??Date.now():null, // Audio and score glyphs share the same monotonic clock.
      onStop:()=>{root.RuinInteractionAudio?.metronomeStop?.();root.MusicMinigame?.clearPuzzleBeatClock?.();}, // Retire the metronome and its flute release clock together.
      onBeat:beat=>{if(beat.absoluteBeat===0)root.MusicMinigame?.setPuzzleBeatClock?.(song.bpm,beat.whenMs);root.RuinInteractionAudio?.metronomeTick?.(beat);}, // The plate's first downbeat establishes both clocks.
       onNote:note=>root.RuinInteractionAudio?.melodyPercussionTick?.(note), // The same note transport drives the high stonebeat percussion; no note pitches are demonstrated.
      onSolved:()=>{
        portal.solved=true;portal.openWait=.95; // Solving never closes or commandeers the player's manually equipped instrument.
        root.CaveSiteSystem?.markExteriorPuzzleSolved?.(portal.mapId,song.rewardTier);
        portal.plateSignal?.setActive(true); // Only the illuminated PNG rune changes color, never the stone plate.
      },
      onChanged:snap=>{
        if(snap.mistakes>(portal.progress?.mistakes||0)){
          portal.flashRemaining=.4;
          portal.flashGlyphIndex=snap.activeIndex>=0?snap.activeIndex:Math.min(portal.song.notes.length-1,portal.progress?.progress||0);
        } // Even during the silent measure, an attempted note visibly fails instead of appearing to do nothing.
        portal.progress=snap;
        refreshScoreGlow(portal);
      }
    });
    if(typeof portal.session?.step!=='function'||typeof portal.session?.note!=='function')
      throw new Error('Exterior melody session did not provide working note and clock handlers.'); // A nominally installed but nonfunctional composer must release the gate to its simple plate.
    portal.noteHandler=e=>{
      if(portal.disposed||portal.solved||deps?.getCurrentArea?.()!==portal.area
        ||e?.detail?.area!==portal.area)return;
      portal.session.note(e.detail.noteIndex,e.detail.pressedAtMs);
    };
    root.addEventListener?.('hobunji-kurraya-puzzle-note',portal.noteHandler);
  }
  function addPhysicalGate(portal){
    const DS=root.DynamicSurfaces;
    if(!DS?.registerBlocker)return;
    const x=portal.door.x,z=portal.door.z,t=portal.tangent;
    const half=.34; // Half of the authored wooden/cliff door's ~0.62-tile slab, plus a small movement margin; no ledge-wide invisible wall.
    const x1=x-t.x*half,x2=x+t.x*half,z1=z-t.z*half,z2=z+t.z*half;
    portal.blockerId=portalTag+':'+portal.area+':'+portal.denId;
    DS.registerBlocker({
      id:portal.blockerId,scope:portalTag+':'+portal.area,
      bounds:{minX:Math.min(x1,x2)-.08,maxX:Math.max(x1,x2)+.08,
        minZ:Math.min(z1,z2)-.08,maxZ:Math.max(z1,z2)+.08},
      enabled:()=>!portal.disposed&&deps?.getCurrentArea?.()===portal.area&&portal.rise<.98, // The global movement blocker query is sometimes unscoped: never obstruct a different area.
      blocksAt:(_x,_z,_height,_record,_radius,opts)=>{
        const y=Number(opts?.worldY??opts?.floorY??opts?.y);
        return !Number.isFinite(y)||Math.abs(y-portal.door.y)<1.1; // Stacked elevations keep lower ground free when the movement query supplies Y.
      },
    });
  }
  function destroyPortal(portal){
    portal.disposed=true;
    portal.releaseMelodyCamera?.(); // Avoid retaining notes and camera registrations after portal teardown.
    if(portal.noteHandler)root.removeEventListener?.('hobunji-kurraya-puzzle-note',portal.noteHandler);
    portal.plateArt?.dispose?.(); // No ownership of the player instrument session; only the cave's own decal is retired.
    if(portal.blockerId)root.DynamicSurfaces?.remove?.(portal.blockerId);
    if(portal.plateSurfaceId)root.DynamicSurfaces?.remove?.(portal.plateSurfaceId);
    portal.visualRoot?.parent?.remove?.(portal.visualRoot);
    portal.visualRoot?.traverse?.(child=>{
      if(!child.isMesh)return;
      child.geometry?.dispose?.();
      for(const mat of Array.isArray(child.material)?child.material:[child.material])mat?.dispose?.();
    });
  }
  function clear(area){
    const key=safeArea(area),state=areas.get(key);
    if(!state)return;
    for(const portal of state.portals){
      const den=deps?.zoneLayouts?.get?.(key)?.dens?.find(d=>String(d.id)===String(portal.denId));
      if(den&&portal.originalDenMouth)den.mouthAnchor={...portal.originalDenMouth}; // Do not leave a changed den exit after terrain relocation or scene eviction.
      restoreTransitions(key,portal);
      for(const owned of portal.ownedTransitions || []){
        const index=owned.pool.indexOf(owned.transition); // Release only our own transition, not another cave's copied spot.
        if(index>=0)owned.pool.splice(index,1);
      }
      if(portal.ring){
        if(portal.originalRingPosition)portal.ring.position.set(portal.originalRingPosition.x,portal.originalRingPosition.y,portal.originalRingPosition.z);
        portal.ring.visible=true;portal.ringRelocated=false;
      } // Restore both the visual marker and its location when cliff geometry is retired.
      for(const [mesh,visible] of portal.hiddenDenMeshes)mesh.visible=visible; // The legacy entrance becomes visible again if a future cliff reroll has no usable portal.
      portal.hiddenDenMeshes.clear();
      if(portal.shelf?.puzzleCavePortal===portal.mapId)delete portal.shelf.puzzleCavePortal; // A retired portal must not permanently reserve a reward-bearing ledge.
      destroyPortal(portal);
    }
    areas.delete(key);
  }
  function mount(area,network,scene,sites=null){
    const key=safeArea(area);
    if(!key||!network||!scene)return [];
    const old=areas.get(key);
    if(old?.network===network&&old.scene===scene)return old.portals;
    if(old)clear(key);
    const profiles=sites||root.CaveSiteSystem?.registerOutdoorPuzzleSites?.(key,network?.balconies||[],network?.grid||null)||root.CaveSiteSystem?.sitesForZone?.(key)||[]; // Independent roll, not the ordinary cave/animal-den pool.
    const musicReady=typeof root.PuzzleCaveMelody?.generate==='function'&&typeof root.PuzzleCaveMelody?.createSession==='function'; // Missing music runtime falls back to the one-step plate instead of silently auto-opening.
    const portals=plan(network,profiles).map(p=>({
      ...p,requiresSong:p.requiresSong&&musicReady,area:key,disposed:false,solved:false,justSolved:false,
      lastDown:false,openWait:0,
      rise:0,progress:null,glyphs:[],glyphGlows:[],glyphOuterGlows:[],flashRemaining:0,flashGlyphIndex:-1,scoreSurface:null,visualRoot:null,
      blockerId:null,ownedTransitions:[],hiddenDenMeshes:new Map(),facadeCheckElapsed:0, // Captured visibility and slow recheck for asynchronously added den entrance meshes.
    }));
    const state={area:key,network,scene,portals};
    areas.set(key,state);
    for(const portal of portals){
      ensureIndependentTransitions(key,portal); // Creates dedicated transitions in both layout and loaded scene without generating a den.
      const saved=stateFor(portal);portal.solved=!!saved.solved||!!saved.spent;portal.rise=portal.solved?1:0;
      if(portal.requiresSong&&!portal.solved) portal.difficulty = root.CaveSiteSystem?.puzzleDifficultyFor?.(portal.site, 'exterior', hash(portal.site.signature+':outdoor-difficulty') / 4294967296) ?? portal.difficulty;
      if(portal.requiresSong&&!portal.solved){
        try{attachMusic(portal);}
        catch(error){
          if(portal.noteHandler)root.removeEventListener?.('hobunji-kurraya-puzzle-note',portal.noteHandler);
          portal.noteHandler=null;portal.session=null;portal.song=null; // A partial failed composer must not keep a stale score or listen for notes.
          portal.requiresSong=false; // A malformed score cannot permanently lock the gate: use its visible one-step plate.
          root.__farmLog?.('[puzzle-cave] exterior music unavailable; using pressure plate: '+error.message,'warn');
        }
      }
      portal.shelf.puzzleCavePortal=portal.mapId; // Reserve this cap before the shared reward renderer instantiates its ore/chest.
      const den=deps?.zoneLayouts?.get?.(key)?.dens?.find(d=>String(d.id)===String(portal.denId));
      if(den){
        portal.originalDenMouth=den.mouthAnchor?{...den.mouthAnchor}:null; // The den's X/Z seed and persistent cave signature stay unchanged.
        den.mouthAnchor={x:portal.entry.c,y:portal.entry.r}; // The existing interior exit now points to the true cliff doorway rather than a vanished ground-level facade.
      }
      addPhysicalGate(portal);
      createPresentation(portal,scene);
      if(saved.spent)collapsePortal(portal);
      concealDenFacade(portal); // Existing den facade is hidden; late-arriving meshes are checked on the runtime clock.
      applyTransitions(key,portal,false); // Default closed until player reaches the actual elevated entry tile.
    }
    return portals;
  }
  function playerOnPlate(portal,player,px,pz){
    return !!player&&player.onCliffBalcony===portal.shelf.id&&!player.climbing
      &&Math.hypot(px-portal.plate.x,pz-portal.plate.z)<=portal.plate.radius; // Shared live plate boundary for the rhythm and attacker-readiness signals.
  }
  function update(dt,activeArea=null){
    const area=safeArea(activeArea||deps?.getCurrentArea?.());
    const state=areas.get(area);
    const previousArea=lastArea;
    const wasInside=previousArea!==area?state?.portals.find(p=>p.mapId===previousArea):null; // Only area transitions need a return-portal search.
    // Preserve the observed source area for renewal eligibility. // Only an observed area change from outside this wilderness zone can renew a completed shelf.
    lastArea=area;
    if(!state)return;
    if(previousArea&&previousArea!==area&&!wasInside&&root.CaveSiteSystem?.profileForMapId?.(previousArea)?.zoneId!==area&&
      root.ZonePlateauMesa?.rebuildZoneMesaMeshes&&root.CaveSiteSystem?.renewCompletedOutdoorPuzzles?.(area)){
      if (!root.ZonePlateauMesa.refreshCliffPuzzleRewards?.(area)) root.ZonePlateauMesa.rebuildZoneMesaMeshes(area); // No terrain regeneration on ordinary renewal.
      return;
    }
    const player=deps?.player,tile=Number(deps?.TILE)||64;
    if(wasInside&&player&&!player.climbing){
      player.x=(wasInside.entry.c+.5)*tile;player.y=(wasInside.entry.r+.5)*tile;
      player.onCliffBalcony=wasInside.shelf.id;
      player._cliffBalconyY=wasInside.shelf.y; // Restore the shelf beneath the returned player before sampling its plate.
      player.climbSurfaceY=wasInside.shelf.y; // Same exact elevation owner as the existing cliff climbing movement system.
    }
    if(previousArea!==area){
      for(const portal of state.portals)if(!portal.spent&&stateFor(portal).spent)collapsePortal(portal); // Covers death/teleport out of a completed cave followed by return to a cached zone.
    }
    const px=Number(player?.x)/tile,pz=Number(player?.y)/tile;
    for(const portal of state.portals){
      if(portal.disposed)continue;
      if(portal.spent)continue; // Collapsed gates do not run puzzle, plate, movement or proximity updates.
      ensureIndependentTransitions(area,portal); // Late scene copies still get their own player-only portal.
      const onShelf=player?.onCliffBalcony===portal.shelf.id && !player?.climbing;
      const down=playerOnPlate(portal,player,px,pz); // Live geometry also drives readying attacks, so no one-frame protected-activity lag.
      root.RuinInteractionAudio?.watchPlate?.(portal.plateMesh,down); // Both kinds use the same physical stone plate and entry sound.
      if(portal.session){
        portal.session.step(dt,down); // The active plate alone advances the rhythm; the player decides when to equip and play.
        refreshScoreGlow(portal,dt); // Smooth white-to-yellow color, brightness and halo-radius fades even between note events.
        if(portal.flashRemaining>0){
          portal.flashRemaining=Math.max(0,portal.flashRemaining-Math.max(0,Number(dt)||0));
          if(portal.flashRemaining===0)refreshScoreGlow(portal); // Clear the error without waiting for another beat or another played note.
        }
        if(portal.scoreBoard)portal.scoreBoard.visible=!!down&&!portal.solved&&portal.rise<.95;
      }else if(!portal.requiresSong&&down&&!portal.lastDown&&!portal.solved){
        portal.solved=true;portal.openWait=.95; // One footstep latches the gate; walking away never closes it.
        root.CaveSiteSystem?.markExteriorPuzzleSolved?.(portal.mapId,1); // Same per-cave world-save key as the musical exterior gate.
        portal.plateSignal?.setActive(true);
      }
      portal.lastDown=!!down;
      if(portal.solved&&portal.rise<1){
        portal.rise=Math.min(1,portal.rise+Math.max(0,Number(dt)||0)/.95);
        root.RuinInteractionAudio?.watchMovement?.(portal.slab||portal.doorModel,portal.rise,{size:3.5}); // A large stone slab opens only once per solved melody.
        moveSlab(portal);
      }
      portal.openWait=Math.max(0,portal.openWait-Math.max(0,Number(dt)||0));
      const nearDoor=onShelf&&Math.hypot(px-(portal.entry.c+.5),pz-(portal.entry.r+.5))<.73;
      const enabled=portal.solved&&portal.rise>=.98&&portal.openWait<=0&&nearDoor&&(!portal.requiresSong||!down);
      applyTransitions(area,portal,enabled); // World-transition owner sees a real locked target until the slab has physically risen.
      syncTransitionRing(portal,enabled);
      portal.facadeCheckElapsed+=Math.max(0,Number(dt)||0);
      if(portal.facadeCheckElapsed>=.75||!portal.facadeHidden){
        portal.facadeCheckElapsed=0;concealDenFacade(portal); // Catch late den-facade meshes without scanning every game frame.
      }
    }
  }
  function takeSolved(mapId,tier){ // Co-op: another player played the stone song or stood on the plate.
    for(const state of areas.values())for(const portal of state.portals){
      if(portal.mapId!==mapId||portal.disposed||portal.spent||portal.solved)continue;
      portal.solved=true;portal.openWait=.95;portal.plateSignal?.setActive(true);
    }
    return root.CaveSiteSystem?.markExteriorPuzzleSolved?.(mapId,tier)===true;
  }
  function forgetCave(mapId){
    for(const [area,state] of areas){
      if(!state.portals.some(p=>p.mapId===mapId))continue;
      clear(area); // Relocation requires rebuilding from a new network/anchor, never keeping a stale portal.
    }
  }
  function senseTargets(scene){
    if(!scene)return [];
    const roots=[]; // Mounted authored cliffDoor models, excluding plates, glyphs, and disposed portals.
    for(const state of areas.values()){
      if(state.scene!==scene)continue;
      for(const portal of state.portals)if(!portal.disposed && portal.doorModel?.parent===portal.visualRoot && portal.visualRoot?.parent===scene)
        roots.push(portal.doorModel);
    }
    return roots;
  }
  function* activeScoreMeshes(area,scene){
    const state=areas.get(area); // Only attached scores from the currently rendered area can be presented.
    if(state?.scene!==scene)return;
    for(const portal of state.portals){
      if(portal.disposed||!portal.scoreBoard?.visible||!portal.visualRoot?.visible||portal.visualRoot.parent!==scene)continue;
      yield* portal.glyphs;
      yield* portal.glyphGlows;
      yield* portal.glyphOuterGlows;
    }
  }
  function debugSnapshot(){
    return {areas:[...areas.values()].map(state=>({area:state.area,count:state.portals.length,
      portals:state.portals.map(p=>({mapId:p.mapId,shelfId:p.shelf.id,door:p.door,
        plate:p.plate,entry:p.entry,locked:isGateLocked(p),solved:p.solved,spent:!!p.spent,
        challengeKind:p.requiresSong?'timedMelody':'cavePressurePlate', // In-game dev diagnostics distinguish the explicit fallback from a missing score.
        progress:p.progress,rewardTier:p.song?.rewardTier||null,modelReady:!!p.doorModel,
        scoreSurface:p.scoreSurface?.kind||null,scoreVisible:!!p.scoreBoard?.visible,
        scoreOcclusion:p.scoreBoard?.userData?.scoreOcclusion||null,
        scoreOverlayReady:p.glyphs.length>0&&p.glyphs.every(g=>g.userData?.puzzleCaveScoreOverlay===true&&g.renderOrder>=1200&&g.material?.map?.isCanvasTexture&&g.material?.depthTest===false&&g.material?.depthWrite===false), // Mobile diagnostics prove final-pass eligibility without a dev console.
        activeGlyph:p.progress?.activeIndex??-1,flashRemaining:p.flashRemaining,flashGlyphIndex:p.flashGlyphIndex,scoreBpm:p.song?.bpm||null,
        scorePosition:p.scoreSurface&&{x:p.scoreSurface.x,y:p.scoreSurface.y,z:p.scoreSurface.z}}))}))};
  }
  function isPlayerSolvingMelody() {
    const area=safeArea(deps?.getCurrentArea?.()); // Same live area as the player, never a hidden/unloaded challenge.
    const player=deps?.player,tile=Number(deps?.TILE)||64;
    if(!player||!Number.isFinite(Number(player.x))||!Number.isFinite(Number(player.y)))return false;
    const px=Number(player.x)/tile,pz=Number(player.y)/tile; // Shared tile-space coordinates, evaluated when AI needs to know before the puzzle tick.
    return (areas.get(area)?.portals||[]).some(portal=>portal.requiresSong&&!!portal.session
      &&!portal.disposed&&!portal.solved&&playerOnPlate(portal,player,px,pz)); // No stale lastDown bit can permit a one-frame surprise grab.
  }
  return Object.freeze({init,plan,mount,update,clear,forgetCave,takeSolved,hasPortal,senseTargets,activeScoreMeshes,
    isPlayerSolvingMelody,debugSnapshot});
});
