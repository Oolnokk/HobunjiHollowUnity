// Independent player offhand art; the existing hand solver owns its pose.
(function(root) {
  'use strict';
  let mounted = null; // At most one cached player offhand mesh.
  const stats = { builds:0, releases:0, mode:null, key:null }; // Mobile diagnostics.
  function clear() {
    if (!mounted) return;
    const visual=mounted.visual, plane=visual.userData?.toolPlane;
    visual.parent?.remove(visual);
    if (!plane?.userData?.sharedToolGeometry) plane?.geometry?.dispose?.();
    for (const m of Array.isArray(plane?.material)?plane.material:[plane?.material]) m?.dispose?.();
    // Texture ownership remains with CharacterHeldTools.
    mounted=null; stats.releases++; stats.mode=stats.key=null;
  }
  function releaseForParent(parent) { if (mounted?.visual?.parent===parent) clear(); }
  function prepare(record,state) {
    const def=root.Combat?.deps?.getWeaponDefinition?.(state.key);
    const dims=(def?._imgW||0)+':'+(def?._imgH||0);
    if (mounted && (mounted.rig!==record.rig||mounted.key!==state.key||mounted.dims!==dims)) clear();
    if (mounted) return mounted;
    const visual=root.CharacterHeldTools?.makeToolPlaneMesh?.(state.key);
    if (!visual) return null;
    const T=record.THREE;
    visual.name='player-shield-'+state.key;
    visual.userData.hobunjiShieldItem=true; // Defensive glow targets this item alone.
    mounted={visual,rig:record.rig,key:state.key,dims,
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
    if(visual.parent!==parent)parent.add(visual);
    parent.updateWorldMatrix(true,false);parent.getWorldScale(scale);
    const sx=Math.max(.0001,Math.abs(scale.x)),sy=Math.max(.0001,Math.abs(scale.y)),sz=Math.max(.0001,Math.abs(scale.z));
    if(handStyle){
      // Cancel canonical XZ sprite basis to sit on the actual hand's local XY surface.
      visual.rotation.set(Math.PI/2,0,0);visual.scale.set(1/sx,1/sy,1/sz);
      visual.position.set(0,0,.045/sz);
    }else{
      const grips=root.HobunjiHandToolGrips;
      const authored=grips?.authoredPrimaryGripForTool?.(state.key,'melee');
      const offset=grips?.dualWieldOffhandGripOffsetForTool?.(state.key);
      const size=grips?.heldItemPlacementForTool?.(state.key,'melee',identity)?.scale||1;
      const p=authored?.position||{},r=authored?.rotationDeg||{},rad=Math.PI/180;
      gripP.set((p.x||0)+(offset?.x||0),(p.y||0)+(offset?.y||0),(p.z||0)+(offset?.z||0)).multiplyScalar(size);
      gripQ.setFromEuler(euler.set((r.pitch||0)*rad,(r.yaw||0)*rad,(r.roll||0)*rad,'YXZ'));
      parent.getWorldQuaternion(parentQ);
      if(raw?.position&&raw?.quaternion){pos.copy(raw.position);q.copy(raw.quaternion);}
      else {parent.getWorldPosition(pos);q.copy(parentQ);}
      q.multiply(gripQ.invert()).normalize();pos.sub(gripP.applyQuaternion(q));
      visual.position.copy(pos);parent.worldToLocal(visual.position);
      visual.quaternion.copy(parentQ.invert()).multiply(q).normalize();
      visual.scale.set(size/sx,size/sy,size/sz);
    }
    visual.visible=true;visual.updateMatrixWorld(true);stats.mode=state.profile.animation;return visual;
  }
  function glowSources(){
    const visual=mounted?.visual,plane=visual?.userData?.toolPlane;
    return visual?.parent&&visual.visible!==false&&plane?.isMesh?[plane]:[];
  }
  root.HobunjiShieldVisuals=Object.freeze({sync,clear,releaseForParent,glowSources,
    debugSnapshot:()=>({...stats,parent:mounted?.visual?.parent?.name||null,visible:!!mounted?.visual?.parent})});
})(window);
