// Lab-only prototype: auto-weight the authored parrot GLB, with a rigid grip,
// two independently posed wing bones, and an optional camera-independent cloth contour.
// The original mesh, runtime pose, materials and saved animation remain untouched.
(function(global){
  'use strict';
  const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
  const smooth=v=>{v=clamp(v,0,1);return v*v*(3-2*v);};
  // Weights from longitudinal distance along the authored palm-to-cap axis.
  // Grip stays rigid; overlap around the midpoint makes the elbow bend smoothly.
  function weightsAt(t,rigid=false){
    if(rigid||t<=.12)return [1,0,0];
    const palm=1-smooth((t-.12)/.16),upper=smooth((t-.39)/.22);
    return [palm,(1-palm)*(1-upper),(1-palm)*upper];
  }
  // The sleeve's arm-bone edge is near the authored palm→cap line; drooping
  // feather tips are farther from it, independent of the animated pose or mirror.
  // Normalize by local wing width, with a global floor so narrow cuffs/caps
  // do not accidentally classify their entire cross section as loose feathers.
  function usedVertices(position,index){
    if(!index)return Array.from({length:position.count},(_,i)=>i);
    return [...new Set(Array.from(index.array))]; // GLTF primitives may share the entire POSITION accessor.
  }
  function isSleevePrimitive(position,axis,origin,used){
    const length=Math.hypot(axis.x,axis.y,axis.z);
    if(length<1e-8)return false;
    // Classify by the actual indexed geometry reaching toward the proximal cap.
    // Material names are not reliable: the shipped parrot sleeve is in slot 1.
    let far=0;
    for(const i of used){
      const t=((position.getX(i)-origin.x)*axis.x+(position.getY(i)-origin.y)*axis.y+(position.getZ(i)-origin.z)*axis.z)/(length*length);
      if(t>.65)far++;
    }
    return far>0;
  }
  function sleeveDistances(position,axis,used=usedVertices(position),origin={x:0,y:0,z:0}){
    const length=Math.hypot(axis.x,axis.y,axis.z);
    const values=new Float32Array(position.count); // Cached rest-space attribute; no per-frame vertex work.
    if(length<1e-8)return values;
    const dx=axis.x/length,dy=axis.y/length,dz=axis.z/length;
    const bins=new Float32Array(16),vertexBins=new Uint8Array(position.count);
    let max=0;
    for(const i of used){
      const x=position.getX(i)-origin.x,y=position.getY(i)-origin.y,z=position.getZ(i)-origin.z;
      const along=x*dx+y*dy+z*dz;
      const radius=Math.hypot(x-dx*along,y-dy*along,z-dz*along);
      const bin=clamp(Math.floor(along/length*bins.length),0,bins.length-1);
      values[i]=radius;vertexBins[i]=bin;bins[bin]=Math.max(bins[bin],radius);max=Math.max(max,radius);
    }
    for(const i of used){
      const b=vertexBins[i];
      const width=Math.max(max*.35,bins[b],bins[Math.max(0,b-1)],bins[Math.min(bins.length-1,b+1)],1e-8);
      values[i]=clamp(values[i]/width,0,1);
    }
    return values;
  }
  function sleeveWeight(distance,coverage=.7){
    return 1-smooth((distance-coverage*.25)/Math.max(.001,coverage*.75));
  }
  // Lowest occupied pixel per horizontal column. Encode y from bottom (0..255);
  // alpha distinguishes a missing column from a mask reaching the bottom.
  function lowerContour(images,width=256,cutoff=.35){
    const data=new Uint8Array(width*4);
    for(const im of images){
      if(!im?.pixels||!im.width||!im.height)continue;
      for(let x=0;x<width;x++){
        const u=(x+.5)/width;
        const ix=clamp(Math.floor((u*(im.repeatX??1)+(im.offsetX??0))*im.width),0,im.width-1);
        for(let y=im.height-1;y>=0;y--){
          if(im.pixels[(y*im.width+ix)*4+3]<cutoff*255)continue;
          const edge=Math.round(255*(1-(y+1)/im.height)),i=x*4;
          if(!data[i+3]||edge<data[i]){data[i]=edge;data[i+3]=255;}
          break;
        }
      }
    }
    return data;
  }
  // A midpoint elbow in the plane of the existing solver's elbow pole.
  // Preserve total authored reach when possible; permit stretch on long poses.
  function solveElbow(THREE,start,end,pole,restLength,out){
    const delta=new THREE.Vector3().subVectors(end,start),d=delta.length();
    if(d<1e-6){out.copy(start).addScaledVector(new THREE.Vector3(0,0,1),restLength*.5);return out;}
    delta.multiplyScalar(1/d);
    const perp=new THREE.Vector3().subVectors(pole,start);
    perp.addScaledVector(delta,-perp.dot(delta));
    if(perp.lengthSq()<1e-8){perp.set(0,0,-1).addScaledVector(delta,delta.z);}
    if(perp.lengthSq()<1e-8){perp.set(1,0,0).addScaledVector(delta,-delta.x);}
    return out.copy(start).lerp(end,.5).addScaledVector(perp.normalize(),.5*Math.sqrt(Math.max(0,restLength*restLength-d*d)));
  }
  // One decision for the visible portrait face, not one decision per hand or vertex.
  function visibleFace(cameraZ){return cameraZ>1e-7?'front':cameraZ< -1e-7?'back':null;}
  function faceSign(face,sharedPlane){return face==='back'&&sharedPlane?-1:1;}
  function flattenBothSides(face){return face==='back';} // Rear view tucks both wing surfaces; front view keeps the rear feathers volumetric.
  const vertexMarker='#include <skinning_vertex>'; // Apply after bone skinning, in portrait-plane local space.
  function patchFlattenShader(shader,uniforms){
    if(!shader.vertexShader.includes(vertexMarker))return false;
    Object.assign(shader.uniforms,uniforms);
    shader.vertexShader='attribute float hobunjiSleeveDistance;\nuniform float hobunjiSleeveCoverage;\nuniform sampler2D hobunjiClothContour;\nuniform mat4 hobunjiWingToPlane;\nuniform mat4 hobunjiPlaneToWing;\nuniform vec2 hobunjiPortraitSize;\nuniform float hobunjiFlattenEnabled;\nuniform float hobunjiFlattenFeather;\nuniform float hobunjiFlattenSide;\nuniform float hobunjiFlattenBothSides;\nuniform float hobunjiFlattenClearance;\n'+
      shader.vertexShader.replace(vertexMarker,vertexMarker+'\n'+
      'if (hobunjiFlattenEnabled > 0.5) {\n'+
      '  vec3 q = (hobunjiWingToPlane * vec4(transformed, 1.0)).xyz;\n'+
      '  float u = q.x / hobunjiPortraitSize.x + 0.5;\n'+
      '  if (u >= 0.0 && u <= 1.0 && (hobunjiFlattenBothSides > 0.5 || q.z * hobunjiFlattenSide > 0.0)) {\n'+
      '    vec4 edge = texture2D(hobunjiClothContour, vec2(u, 0.5));\n'+
      '    float hem = (edge.r - 0.5) * hobunjiPortraitSize.y;\n'+
      '    float sleeve = 1.0 - smoothstep(hobunjiSleeveCoverage * 0.25, hobunjiSleeveCoverage, hobunjiSleeveDistance);\n'+
      '    float w = sleeve * edge.a * smoothstep(hem, hem + hobunjiFlattenFeather, q.y);\n'+
      '    q.z = mix(q.z, -hobunjiFlattenSide * hobunjiFlattenClearance, w);\n'+
      '    transformed = (hobunjiPlaneToWing * vec4(q, 1.0)).xyz;\n'+
      '  }\n}\n');
    return true;
  }
  function create(THREE){
    const sides=new Map(); // One cached auto-rig per installed hand visual.
    const hidden=[]; // Restore source visibility after every experimental draw.
    const active=[]; // Temporarily attached proxy groups, absent during normal rig scans.
    const up=new THREE.Vector3(0,1,0),tmp=new THREE.Vector3(),start=new THREE.Vector3(),end=new THREE.Vector3(),pole=new THREE.Vector3(),elbow=new THREE.Vector3();
    const inverse=new THREE.Matrix4(),relative=new THREE.Matrix4(),planeInverse=new THREE.Matrix4();
    const contourWidth=256; // One cached row for each authored portrait face.
    const contours={front:{texture:null,key:[],ready:false},back:{texture:null,key:[],ready:false}};
    const cameraLocal=new THREE.Vector3(); // One visibility decision in the front portrait frame.
    let owner=null;
    function releaseSide(rec){
      rec.group.removeFromParent();
      for(const part of rec.parts){part.mesh.geometry.dispose();for(const m of [].concat(part.mesh.material))m.dispose();part.mesh.skeleton?.dispose?.();}
    }
    function clear(){
      finish();for(const rec of sides.values())releaseSide(rec);sides.clear();
      for(const rec of Object.values(contours)){rec.texture?.dispose();rec.texture=null;rec.ready=false;rec.key=[];}
    }
    function buildSide(socket,visual){
      const clone=visual.children[0],cap=visual.userData.wristLandmark;
      if(!clone||!cap)return null;
      socket.updateWorldMatrix(true,true);
      inverse.copy(socket.matrixWorld).invert();
      const origin=new THREE.Vector3().applyMatrix4(clone.matrixWorld).applyMatrix4(inverse); // The GLB palm origin includes live calibration translation.
      const axis=new THREE.Vector3(cap.x,cap.y,cap.z).applyMatrix4(clone.matrixWorld).applyMatrix4(inverse).sub(origin);
      if(axis.lengthSq()<1e-8)return null;
      const group=new THREE.Group();group.name='LabArticulatedWing'; // Detached until prepare succeeds.
      const rec={socket,visual,group,origin,axis,parts:[],length:axis.length()};
      const direction=axis.clone().normalize(),restQ=new THREE.Quaternion().setFromUnitVectors(up,direction);
      visual.traverse(src=>{
        if(!src.isMesh||!src.geometry?.attributes?.position||src.isSkinnedMesh)return;
        // Bake the authored model mirror, scale and calibration into grip-local coordinates once.
        relative.multiplyMatrices(inverse,src.matrixWorld);
        const geometry=src.geometry.clone();geometry.applyMatrix4(relative);
        const position=geometry.attributes.position,indices=new Uint16Array(position.count*4),weights=new Float32Array(position.count*4);
        const used=usedVertices(position,geometry.index);
        const wing=isSleevePrimitive(position,axis,origin,used);
        for(let i=0;i<position.count;i++){
          tmp.fromBufferAttribute(position,i).sub(origin);
          const w=weightsAt(tmp.dot(direction)/rec.length,!wing);
          indices.set([0,1,2,0],i*4);weights.set([w[0],w[1],w[2],0],i*4);
        }
        geometry.setAttribute('skinIndex',new THREE.BufferAttribute(indices,4));
        geometry.setAttribute('skinWeight',new THREE.BufferAttribute(weights,4));
        if(wing)geometry.setAttribute('hobunjiSleeveDistance',new THREE.BufferAttribute(sleeveDistances(position,axis,used,origin),1));
        const uniforms={hobunjiClothContour:{value:null},hobunjiWingToPlane:{value:new THREE.Matrix4()},hobunjiPlaneToWing:{value:new THREE.Matrix4()},hobunjiPortraitSize:{value:new THREE.Vector2(1,1)},hobunjiFlattenEnabled:{value:0},hobunjiFlattenFeather:{value:.035},hobunjiFlattenSide:{value:1},hobunjiFlattenBothSides:{value:0},hobunjiFlattenClearance:{value:.006},hobunjiSleeveCoverage:{value:.7}};
        let shaderReady=true,shaderHookCalled=false;
        const materials=[].concat(src.material||[]).map(m=>{
          const out=m.clone();out.skinning=true;
          if(wing){
            // Own shader variant on this proxy only; original material is not patched.
            const before=out.onBeforeCompile,cache=out.customProgramCacheKey;
            out.onBeforeCompile=function(shader,renderer){before?.call(this,shader,renderer);shaderHookCalled=true;if(!patchFlattenShader(shader,uniforms)){shaderReady=false;uniforms.hobunjiFlattenEnabled.value=0;}};
            out.customProgramCacheKey=function(){return (cache?.call(this)||'')+'|lab-wing-contour-v6';};
          }
          return out;
        });
        if(!materials.length){geometry.dispose();return;}
        const mesh=new THREE.SkinnedMesh(geometry,Array.isArray(src.material)?materials:materials[0]);
        mesh.name='LabSkinnedWing';mesh.frustumCulled=false;mesh.renderOrder=src.renderOrder;
        const bones=[new THREE.Bone(),new THREE.Bone(),new THREE.Bone()];
        // Independent bone transforms (linear blend skinning); their endpoints meet at the elbow.
        bones[0].name='grip';bones[1].name='forewing';bones[2].name='upperwing';
        bones[0].position.copy(origin);bones[1].position.copy(axis).multiplyScalar(.12).add(origin);bones[2].position.copy(axis).multiplyScalar(.5).add(origin);
        for(const bone of bones){bone.quaternion.copy(restQ);mesh.add(bone);}
        mesh.updateMatrixWorld(true);
        mesh.bind(new THREE.Skeleton(bones),new THREE.Matrix4()); // Bind in detached grip-local space.
        group.add(mesh);
        rec.parts.push({src,mesh,bones,uniforms,wing,used,shaderReady:()=>shaderReady,shaderHookCalled:()=>shaderHookCalled,restQ});
      });
      if(!rec.parts.some(p=>p.wing)){releaseSide(rec);return null;}
      return rec;
    }
    function updateContour(face,entries,plane){
      const rec=contours[face];
      const reverse=plane.geometry?.userData?.portraitReverseU===true||plane.userData?.hobunjiPortraitReverseU===true;
      const textures=[...new Set(entries.map(e=>e.face.texture))];
      const key=[reverse,...textures.flatMap(t=>[t,t.repeat.x,t.offset.x,t.version])];
      if(key.length===rec.key.length&&key.every((v,i)=>v===rec.key[i]))return rec;
      rec.key=key;rec.ready=false;
      const images=[];
      for(const t of textures){
        const im=t.image;if(!im?.width||!im?.height||!im.getContext)continue;
        try{images.push({width:im.width,height:im.height,pixels:im.getContext('2d',{willReadFrequently:true}).getImageData(0,0,im.width,im.height).data,
          repeatX:t.repeat.x*(reverse?-1:1),offsetX:t.offset.x+(reverse?t.repeat.x:0)});}catch{}
      }
      const data=lowerContour(images,contourWidth);
      rec.ready=data.some((v,i)=>i%4===3&&v>0);
      if(!rec.texture)rec.texture=new THREE.DataTexture(data,contourWidth,1,THREE.RGBAFormat,THREE.UnsignedByteType);
      else rec.texture.image.data=data;
      rec.texture.minFilter=rec.texture.magFilter=THREE.NearestFilter;rec.texture.generateMipmaps=false;rec.texture.needsUpdate=true;
      return rec;
    }
    function setBone(bone,from,to,restLength,restQ){
      bone.position.copy(from);tmp.subVectors(to,from);
      const length=tmp.length();
      if(length>1e-7)bone.quaternion.setFromUnitVectors(up,tmp.multiplyScalar(1/length));
      else bone.quaternion.copy(restQ);
      bone.scale.set(1,Math.max(.001,length/restLength),1);
    }
    function prepare(root,rig,scene,{articulate,flatten,feather=.035,coverage=.7,camera}){
      finish();
      if(owner!==root){clear();owner=root;}
      if(rig?.handModelKey!=='parrot')return {active:false,reason:'Select a Kenkari or Rakako’an GLB'};
      const prior=global.HobunjiCameraRelativeHandGeometry?.inspectWingVertices?.(rig);
      if(prior&&(prior.left.changed||prior.right.changed))return {active:false,reason:'Restoring original wing vertices first'};
      const portraitMeshes=global.PNGPlaneAvatar?.portraitFaceMeshes?.(root)||[];
      const frontPlane=root.userData?.neckRig?.skinnedPlane||portraitMeshes.find(m=>/front_plane/.test(m.name||''))||portraitMeshes[0];
      if(!frontPlane)return {active:false,reason:'Portrait plane unavailable'};
      scene.updateMatrixWorld(true);planeInverse.copy(frontPlane.matrixWorld).invert();
      let face=null,plane=frontPlane,contour=null,sideSign=1;
      if(flatten&&camera){
        camera.updateWorldMatrix(true,false);
        if(camera.isOrthographicCamera)cameraLocal.set(0,0,1).transformDirection(camera.matrixWorld).transformDirection(planeInverse);
        else cameraLocal.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(planeInverse).normalize();
        face=visibleFace(cameraLocal.z);
        if(face){
          const draws=global.HobunjiOverwearHandOcclusion?.previewFaces(root,scene)||[];
          // The existing bake tags each mask texture front/back; do not union their silhouettes.
          const selected=draws.filter(e=>e.face.texture.userData?.hobunjiPortraitFlip?.face===face);
          plane=selected[0]?.mesh||frontPlane;
          sideSign=faceSign(face,plane===frontPlane);
          planeInverse.copy(plane.matrixWorld).invert();
          contour=updateContour(face,selected,plane);
        }
      }
      const width=Number(root.userData.portraitModelWidth)||1,height=Number(root.userData.portraitModelHeight)||1;
      const cloth=contour?.ready===true;
      const ready=[];
      for(const side of ['left','right']){
        const socket=rig.group?.getObjectByName(side+'_hand_socket'),visual=socket?.getObjectByName(side+'_hand_visual');
        if(!visual?.userData?.wristLandmark)return {active:false,reason:'Waiting for both authored wing GLBs'};
        let rec=sides.get(side);
        if(rec?.visual!==visual){if(rec)releaseSide(rec);sides.delete(side);rec=buildSide(socket,visual);if(rec)sides.set(side,rec);}
        if(!rec)return {active:false,reason:'GLB auto-weighting unavailable'};
        socket.updateWorldMatrix(true,false);
        start.copy(rec.axis).multiplyScalar(.12).add(rec.origin);
        if(articulate){
          if(!rig.copySolvedShoulderForPreview?.(side,end))return {active:false,reason:'Waiting for live anatomical solve'};
          rig.parent.localToWorld(end);socket.worldToLocal(end);
          if(rig.elbowPositionLocal?.(side,pole)){rig.parent.localToWorld(pole);socket.worldToLocal(pole);}
          else pole.copy(rec.axis);
          solveElbow(THREE,start,end,pole,rec.length*.88,elbow);
        }else{end.copy(rec.axis).add(rec.origin);elbow.copy(rec.axis).multiplyScalar(.5).add(rec.origin);}
        for(const part of rec.parts){
          const {bones,restQ,uniforms:u}=part;
          setBone(bones[1],start,elbow,rec.length*.38,restQ);
          setBone(bones[2],elbow,end,rec.length*.5,restQ);
          u.hobunjiWingToPlane.value.multiplyMatrices(planeInverse,socket.matrixWorld);
          u.hobunjiPlaneToWing.value.copy(u.hobunjiWingToPlane.value).invert();
          u.hobunjiPortraitSize.value.set(width,height);u.hobunjiFlattenFeather.value=Math.max(.001,feather);
          u.hobunjiSleeveCoverage.value=clamp(coverage,.05,1);
          u.hobunjiFlattenSide.value=sideSign;
          u.hobunjiFlattenBothSides.value=flattenBothSides(face)?1:0;
          u.hobunjiClothContour.value=contour?.texture||null;u.hobunjiFlattenEnabled.value=cloth&&part.wing&&part.shaderReady()?1:0;
        }
        ready.push(rec);
      }
      // Nothing is hidden until both sides have a valid solve.
      for(const rec of ready){
        rec.socket.add(rec.group);active.push(rec.group);
        for(const part of rec.parts){part.mesh.visible=part.src.visible;hidden.push([part.src,part.src.visible]);part.src.visible=false;}
      }
      return {active:true,reason:(articulate?'Two-bone skinning':'Rigid authored shape')+(flatten?(cloth?' + '+face+' contour → '+(flattenBothSides(face)?'both arm-bone edges tucked; droop preserved':'foreground arm-bone edge only; rear feathers preserved'):' · '+(face||'edge-on')+': no ready clothing contour'):''),calls:0};
    }
    function finish(){
      for(const [mesh,visible] of hidden)mesh.visible=visible;hidden.length=0;
      for(const group of active)group.removeFromParent();active.length=0;
    }
    // Read the actual drawn proxy's skin matrices and the same contour/weights
    // the shader consumes. Only called on the lab's throttled diagnostics tick.
    function inspect(){
      const result={left:null,right:null};
      for(const [side,rec] of sides){
        if(!active.includes(rec.group))continue;
        const report={vertices:0,skinned:0,flattened:0,protectedTips:0,shaderHooks:0,unsupported:0};
        for(const part of rec.parts){
          if(!part.wing||!part.mesh.visible)continue;
          const {mesh,uniforms:u}=part,p=mesh.geometry.attributes.position,d=mesh.geometry.attributes.hobunjiSleeveDistance;
          const original=new THREE.Vector3(),posed=new THREE.Vector3(); // Reused across the diagnostic scan only.
          const data=u.hobunjiClothContour.value?.image?.data;
          if(part.shaderHookCalled())report.shaderHooks++;
          if(!part.shaderReady())report.unsupported++;
          for(const i of part.used){
            report.vertices++;original.fromBufferAttribute(p,i);posed.copy(original);
            mesh.applyBoneTransform(i,posed);
            if(posed.distanceToSquared(original)>1e-10)report.skinned++;
            const sleeve=sleeveWeight(d.getX(i),u.hobunjiSleeveCoverage.value);
            if(sleeve===0)report.protectedTips++;
            if(!data||u.hobunjiFlattenEnabled.value<.5||sleeve===0)continue;
            posed.applyMatrix4(u.hobunjiWingToPlane.value);
            const x=posed.x/u.hobunjiPortraitSize.value.x+.5;
            if(x<0||x>1||(!u.hobunjiFlattenBothSides.value&&posed.z*u.hobunjiFlattenSide.value<=0))continue;
            const j=clamp(Math.floor(x*contourWidth),0,contourWidth-1)*4;
            const hem=(data[j]/255-.5)*u.hobunjiPortraitSize.value.y;
            const w=sleeve*data[j+3]/255*smooth((posed.y-hem)/u.hobunjiFlattenFeather.value);
            if(w*Math.abs(posed.z+u.hobunjiFlattenSide.value*u.hobunjiFlattenClearance.value)>1e-6)report.flattened++;
          }
        }
        result[side]=report;
      }
      return result;
    }
    return {prepare,finish,inspect,dispose:clear};
  }
  global.HobunjiArticulatedWingPreview={create,weightsAt,lowerContour,solveElbow,patchFlattenShader,visibleFace,faceSign,flattenBothSides,sleeveDistances,sleeveWeight,usedVertices,isSleevePrimitive};
})(typeof window==='undefined'?globalThis:window);
