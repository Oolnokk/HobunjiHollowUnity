// Frozen fully assembled NPC-based ancestor figures for the Tzizkhanash shrine furniture.
// The portrait compositor remains the source of species, clothing, age, hair and facial appearance.
(() => {
  'use strict';
  const LIMIT = 3; // Each one-tile shrine presents up to three scaled historical figures.
  const PLINTH_Y = .735; // Lowest point of festivalAncestors.json's carvings.
  const CELL_COUNT = 12; // Legacy Statue Pose Bake texture API only; live carvings use HobunjiStatueCarving.
  const fallback = Object.freeze([
    {id:'unnamed_ancestor_0',name:'Unrecorded ancestor',appearance:{speciesId:'mao-ao',gender:'male',randomSeed:'tzizkhanash-stone-0',cosmetics:{}}},
    {id:'unnamed_ancestor_1',name:'Unrecorded ancestor',appearance:{speciesId:'mao-ao',gender:'female',randomSeed:'tzizkhanash-stone-1',cosmetics:{}}},
    {id:'unnamed_ancestor_2',name:'Unrecorded ancestor',appearance:{speciesId:'mao-ao',gender:'male',randomSeed:'tzizkhanash-stone-2',cosmetics:{}}}
  ]); // Explicitly unnamed fallbacks avoid falsely attributing an invented appearance to an actual deceased NPC.
  const poses = Object.freeze([
    {x:-.29,z:0,scale:.23,tilt:-.10,head:.14,handRise:.13},
    {x:0,z:-.055,scale:.26,tilt:.04,head:-.08,handRise:.05},
    {x:.29,z:0,scale:.22,tilt:.12,head:-.12,handRise:.2}
  ]); // Stable authored statue poses: a greeting, a contemplative stance and a raised hand.
  const active = new Set(); // One entry per live shrine for cancellation and diagnostics.
  let lastError = '';
  function historicalRecords(record) {
    const authored = Array.isArray(record?.ancestorFigures) ? record.ancestorFigures.filter(r=>r?.appearance) : [];
    if (authored.length) return authored.slice(0,LIMIT); // Map-authored historical NPC exports take precedence without converting them to new living walkers.
    const departed = (window.FestivalSystem?.getNpcs?.() || []).filter(npc =>
      npc?.appearance && (npc.deceased || npc.dead || /deceased/i.test(npc.role || ''))); // Actual dead NPC exports preserve their original appearances when available.
    return departed.length ? departed.slice(0,LIMIT) : fallback;
  }
  // Compatibility for the independent frozen-GLB Statue Pose Bake editor only.
  function carvedCanvas(original,stone) {
    const width=original.width, height=original.height;
    const output=document.createElement('canvas'); output.width=width; output.height=height;
    const context=output.getContext('2d',{willReadFrequently:true});
    const originalPixels=original.getContext('2d',{willReadFrequently:true}).getImageData(0,0,width,height);
    const cellW=Math.ceil(width/CELL_COUNT), cellH=Math.ceil(height/CELL_COUNT);
    // Each calculated cell gets its own 0..1 stone texture UV field, rather than tiling by original texture pixels.
    for(let y=0;y<height;y+=cellH)for(let x=0;x<width;x+=cellW)
      context.drawImage(stone,x,y,Math.min(cellW,width-x),Math.min(cellH,height-y));
    const stonePixels=context.getImageData(0,0,width,height);
    const from=originalPixels.data,to=stonePixels.data;
    let painted=0;
    for(let i=0;i<from.length;i+=4) {
      const opaque=from[i+3]>8;
      const nonBlack=from[i]>18||from[i+1]>18||from[i+2]>18;
      if(!opaque) {to[i+3]=0;continue;}
      if(nonBlack) {
        to[i+3]=from[i+3]; // Black outlines remain black; all other visible portrait pixels use the stretched stone surface.
        painted++;
      } else { to[i]=from[i];to[i+1]=from[i+1];to[i+2]=from[i+2];to[i+3]=from[i+3]; }
    }
    context.putImageData(stonePixels,0,0);
    output.dataset && (output.dataset.ancestorStonePixels=String(painted));
    return output;
  }
  function poseFor(record,index) {
    const authored = record?.ancestorPose || record?.statuePose || {}; // Authored historical NPC exports may freeze any of the supported transforms.
    const defaultPose = poses[index] || poses[0];
    const clamp = (field,lower,upper) => {
      const value = Number(authored[field]);
      return Number.isFinite(value) ? Math.max(lower,Math.min(upper,value)) : defaultPose[field];
    };
    return {
      x:clamp('x',-.42,.42),z:clamp('z',-.42,.42),
      scale:clamp('scale',.09,.4),tilt:clamp('tilt',-.45,.45),
      head:clamp('head',-.5,.5),handRise:clamp('handRise',-.2,.4)
    }; // Bounded, serializable statue pose values never mutate the source NPC or turn into an animation loop.
  }
  async function buildFigure(THREE,record,pose,prepareProfile=null,options={}) {
    const carving=window.HobunjiStatueCarving;
    if(!carving?.create)throw Error('Shared statue carving runtime unavailable');
    const figure=await carving.create(record,{THREE,prepareProfile,weapons:options.weapons||[],
      stoneMode:options.stoneMode||null,isCanceled:options.isCanceled,armorPrepared:options.armorPrepared===true,weaponKey:options.weaponKey||null,
      pose:{headTiltDeg:(Number(pose.head)||0)*180/Math.PI,handRise:Number(pose.handRise)||0}});
    const model=figure.model;
    model.userData.ancestorSourceId=record.id||record.name||'unrecorded';
    model.userData.ancestorPose={...pose};
    model.scale.setScalar(pose.scale);
    model.rotation.z=pose.tilt;
    model.position.set(pose.x,.53-(model.userData.statueBodyCenterY||0)*pose.scale,pose.z);
    return figure;
  }
  async function createCarvedFigure(record,{id='carving',pose={x:0,z:0,scale:1,tilt:0,head:0,handRise:0},prepareProfile=null,weapons=[],stoneMode=null,isCanceled=null,armorPrepared=false,weaponKey=null}={}) {
    return buildFigure(window.THREE,record,pose,prepareProfile,{weapons,stoneMode,isCanceled,armorPrepared,weaponKey});
  }
  function disposeFigure(figure) {
    if(figure?.model)window.HobunjiStatueCarving?.disposeModel?.(figure.model);
  }

  async function decorate(group,record,legacy=null) {
    if(!group || group.userData?.festivalDisposed)return false;
    const entry={group,figures:[],ready:false,failed:false};
    active.add(entry);
    group.userData.ancestorFigureEntry=entry;
    try {
      if(group.userData.festivalDisposed){active.delete(entry);return false;}
      const records=historicalRecords(record);
      for(let i=0;i<Math.min(LIMIT,records.length)&&!group.userData.festivalDisposed;i++) {
        try {
          const figure=await buildFigure(window.THREE,records[i],poseFor(records[i],i),null,{isCanceled:()=>!!group.userData.festivalDisposed});
          if(group.userData.festivalDisposed) {
            disposeFigure(figure);
            break;
          }
          figure.model.position.y=PLINTH_Y; // Feet on the same base the authored carvings stand on; the dressing then seats that base on its table.
          group.add(figure.model);
          entry.figures.push(figure);
        } catch(error) {lastError=String(error?.message||error);}
      }
      entry.ready=entry.figures.length>0;
      entry.failed=!entry.ready;
      if(entry.ready && legacy) legacy.visible=false; // Only replace the old primitive carvings after a real NPC figure exists.
      return entry.ready;
    } catch(error) {
      lastError=String(error?.message||error);
      entry.failed=true;
      return false; // Keep the old authored carvings visible on portrait/texture loading failures.
    }
  }
  function dispose(root) {
    root?.traverse?.(node=>{
      const entry=node.userData?.ancestorFigureEntry;
      if(!entry)return;
      node.userData.festivalDisposed=true; // Prevent pending async bakes from attaching to a removed shrine.
      active.delete(entry);
      for(const figure of entry.figures) {
        disposeFigure(figure);
      }
      entry.figures.length=0;
      delete node.userData.ancestorFigureEntry;
    });
  }
  function diagnostics(){return {activeShrines:active.size,statues:[...active].reduce((n,e)=>n+e.figures.length,0),ready:[...active].filter(e=>e.ready).length,lastError,texture:'carved_smooth.png',carving:'shared-static-furniture'};}
  window.FestivalAncestorFigures={decorate,dispose,createCarvedFigure,disposeFigure,carvedCanvas,historicalRecords,poseFor,diagnostics};
  window.__tzizkhanashAncestorFiguresDebug=diagnostics; // Copyable mobile diagnostics; no console required.
})();
