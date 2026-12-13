// Independent player offhand art; the existing hand solver owns its pose.
(function(root) {
  'use strict';
  let mounted = null; // One cached player or editor offhand mesh.
  let previewRequest = null; // Deduplicates async preview loads and invalidates stale completions.
  const stats = { builds:0, releases:0, mode:null, key:null }; // Mobile diagnostics.
  function clear() {
    previewRequest=null;
    if (!mounted) return;
    const visual=mounted.visual, plane=visual.userData?.toolPlane;
    visual.parent?.remove(visual);
    if(mounted.preview)mounted.dispose(visual);
    else {
      if (!plane?.userData?.sharedToolGeometry) plane?.geometry?.dispose?.();
      for (const m of Array.isArray(plane?.material)?plane.material:[plane?.material]) m?.dispose?.();
    }
    // Texture ownership remains with CharacterHeldTools.
    mounted=null; stats.releases++; stats.mode=stats.key=null;
  }
  function releaseForParent(parent) { if (mounted?.visual?.parent===parent) clear(); }
  function prepare(record,state) {
    const def=root.Combat?.deps?.getWeaponDefinition?.(state.key);
    const dims=(def?._imgW||0)+':'+(def?._imgH||0);
    if(mounted&&(mounted.rig!==record.rig||mounted.key!==state.key||mounted.dims!==dims||mounted.preview!==!!state.preview))clear();
    if(mounted)return mounted;
    if(state.preview){
      if(previewRequest?.rig===record.rig&&previewRequest.key===state.key)return null;
      const context=root.HobunjiAttackEditorToolContext;
      if(!context?.buildOffhandVisual)return null;
      const request={rig:record.rig,key:state.key};previewRequest=request;
      context.buildOffhandVisual(state.key).then(visual=>{
        if(!visual)return;
        if(previewRequest!==request){context.disposeOffhandVisual(visual);return;}
        install(record,state,dims,visual,context.disposeOffhandVisual);
      }).catch(error=>{if(previewRequest===request)console.warn('Offhand preview failed',error);});
      return null;
    }
    const visual=root.CharacterHeldTools?.makeToolPlaneMesh?.(state.key);
    if(!visual)return null;
    return install(record,state,dims,visual);
  }
  function install(record,state,dims,visual,dispose){
    const T=record.THREE;
    visual.name='player-shield-'+state.key;
    visual.userData.hobunjiShieldItem=true; // Defensive glow targets this item alone.
    mounted={visual,rig:record.rig,key:state.key,dims,preview:!!state.preview,dispose,
      pos:new T.Vector3(),q:new T.Quaternion(),gripQ:new T.Quaternion(),gripP:new T.Vector3(),
      scale:new T.Vector3(),parentQ:new T.Quaternion(),euler:new T.Euler()};
    stats.builds++;stats.key=state.key;return mounted;
  }
  function sync(record,state,raw,identity) {
    if (!state||!record?.rig) {clear();return null;}
    const handStyle=state.profile.animation==='hand'; // Hand-parented shield or authored offhand weapon.
    const parent=handStyle?record.rig.handVisual?.('left'):record.rig.handSocket?.('left');
    if(!parent){clear();return null;}
    const entry=prepare(record,state);
    if(!entry)return null;
    const {visual,pos,q,gripQ,gripP,scale,parentQ,euler}=entry;
    const attachment=root.HobunjiHandToolGrips?.offhandAttachmentForTool?.(state.key); // Same shape profile in game and editor.
    const rad=Math.PI/180;
    if(visual.parent!==parent)parent.add(visual);
    parent.updateWorldMatrix(true,false);parent.getWorldScale(scale);
    const sx=Math.max(.0001,Math.abs(scale.x)),sy=Math.max(.0001,Math.abs(scale.y)),sz=Math.max(.0001,Math.abs(scale.z));
    if(handStyle){
      // Cancel canonical XZ sprite basis to sit on the actual hand's local XY surface.
      const size=attachment?.scale??1;
      visual.rotation.set((attachment?.pitch??90)*rad,(attachment?.yaw??0)*rad,(attachment?.roll??0)*rad,'YXZ');
      visual.scale.set(size/sx,size/sy,size/sz);
      visual.position.set((attachment?.x??0)/sx,(attachment?.y??0)/sy,(attachment?.z??.045)/sz);
    }else{
      const grips=root.HobunjiHandToolGrips;
      const authored=grips?.authoredPrimaryGripForTool?.(state.key,'melee');
      const offset=grips?.dualWieldOffhandGripOffsetForTool?.(state.key);
      const size=(grips?.heldItemPlacementForTool?.(state.key,'melee',identity)?.scale||1)*(attachment?.scale??1);
      const p=authored?.position||{},r=authored?.rotationDeg||{};
      gripP.set((p.x||0)+(offset?.x||0),(p.y||0)+(offset?.y||0),(p.z||0)+(offset?.z||0)).multiplyScalar(size);
      gripQ.setFromEuler(euler.set((r.pitch||0)*rad,(r.yaw||0)*rad,(r.roll||0)*rad,'YXZ'));
      parent.getWorldQuaternion(parentQ);
      if(raw?.position&&raw?.quaternion){pos.copy(raw.position);q.copy(raw.quaternion);}
      else {parent.getWorldPosition(pos);q.copy(parentQ);}
      q.multiply(gripQ.invert()).normalize();pos.sub(gripP.applyQuaternion(q));
      visual.position.copy(pos);parent.worldToLocal(visual.position);
      visual.quaternion.copy(parentQ.invert()).multiply(q).normalize();
      if(attachment){
        visual.position.x+=attachment.x/sx;visual.position.y+=attachment.y/sy;visual.position.z+=attachment.z/sz;
        gripQ.setFromEuler(euler.set(attachment.pitch*rad,attachment.yaw*rad,attachment.roll*rad,'YXZ'));
        visual.quaternion.premultiply(gripQ).normalize();
      }
      visual.scale.set(size/sx,size/sy,size/sz);
    }
    visual.visible=true;visual.updateMatrixWorld(true);stats.mode=state.profile.animation;return visual;
  }
  function glowSources(){
    const visual=mounted?.visual,plane=visual?.userData?.toolPlane;
    return visual?.parent&&visual.visible!==false&&plane?.isMesh?[plane]:[];
  }
  root.HobunjiShieldVisuals=Object.freeze({sync,clear,releaseForParent,glowSources,
    debugSnapshot:()=>({...stats,parent:mounted?.visual?.parent?.name||null,visible:!!mounted?.visual?.parent,pending:!!previewRequest&&!mounted,preview:!!mounted?.preview})});
})(window);
