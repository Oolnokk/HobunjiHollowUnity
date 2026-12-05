// Shared, seasonal tribal great-camp interiors, service actors and diplomacy.
(() => {
  'use strict';
  const TRIBES = Object.freeze({
    porakaneki: Object.freeze({ label:'Porakaneki', chief:'porakaneki_chief', ownKey:'porakanekiQuill', enemyKey:'omgurkuHorn', ownName:'Porakaneki quills', enemyName:'Omgurku horns', enemy:'Omgurku', wall:1.75 }),
    omgurku: Object.freeze({ label:'Omgurku', chief:'omgurku_chief', ownKey:'omgurkuHorn', enemyKey:'porakanekiQuill', ownName:'Omgurku horns', enemyName:'Porakaneki quills', enemy:'Porakaneki', wall:2.25 }),
  }); // Drives all room, roster, currency and dialogue decisions.
  const SLOTS = Object.freeze(['n','ne','e','se','s','sw','w','nw']); // Authored great-camp tent suffixes; south is the chief's long tent.
  const ROLES = Object.freeze(['chief','merchant','shaman','guard_left','guard_right']);
  const TRIBUTE = 15;
  const MAP_PREFIX = 'map_i_tribal_';
  const roleById = new Map(), maps = new Map(), targets = new Map(); // Stable O(1) roster/schedule lookup, independent of the seasonal exterior position.
  let deps = null, session = null;
  let autoPending = false, lastAutoAt = -Infinity, lastAutoArea = '', lastEvent = 'initialized'; // Coalesces asynchronous entry dialogue and supplies mobile diagnostics.
  const GUARD_LOADOUT = Object.freeze({ toolKey:'hatchet', sprite:'assets/toolsprites/axe_hatchet.png', stance:'heavy', mastery:3, xp:150, verdigris:.5, tribalGuard:true });

  function mapId(tribe, slot='s') { return MAP_PREFIX + tribe + '_' + slot; }
  function parseMap(area) {
    const m = /^map_i_tribal_(porakaneki|omgurku)_(n|ne|e|se|s|sw|w|nw)$/.exec(String(area || ''));
    return m ? { tribe:m[1], slot:m[2], long:m[2]==='s' } : null;
  }
  function isSafeRoom(area) { return typeof area==='string' && area.startsWith(MAP_PREFIX); }
  function npcId(tribe, role) { return role==='chief' ? TRIBES[tribe].chief : tribe+'_great_camp_'+role; }
  for (const tribe of Object.keys(TRIBES)) for (const role of ROLES) roleById.set(npcId(tribe,role),Object.freeze({tribe,role}));
  roleById.set('baruhi_chief',roleById.get('omgurku_chief')); // Legacy NPC database identity.
  function roleFor(value) { return roleById.get(typeof value==='string'?value:value?.rec?.id||value?.id)||null; }
  function isHostile(tribe) { return window.TribeCamps?.get?.(tribe)?.attackOnSight?.()===true; }
  function inLongRoom(tribe, area=deps?.getArea?.()) { return area===mapId(tribe); }
  function serviceAvailable(walker, wantedRole) {
    const who=roleFor(walker);
    return !!who && who.role===wantedRole && inLongRoom(who.tribe) && walker?.area===mapId(who.tribe) && !isHostile(who.tribe);
  }
  function allowsHeldTrade(walker, receivingTribe, trophyTribe) {
    return roleFor(walker)?.tribe===receivingTribe && serviceAvailable(walker,trophyTribe===receivingTribe?'shaman':'merchant');
  }
  function transitions(camp,tribe) {
    if (!camp || camp.kind!=='chief' || !TRIBES[tribe]) return [];
    return (camp.props||[]).flatMap(prop=>{
      const slot=prop.type==='tent'&&!prop.destroyed&&/(?:^|_)obj_tent_(n|ne|e|se|s|sw|w|nw)$/.exec(String(prop.id))?.[1];
      if(!slot)return [];
      const w=Number(prop.w)||2,h=Number(prop.h)||2,yaw=(Number(prop.rot)||0)*Math.PI/180;
      const dx=Math.round(Math.sin(yaw)),dz=Math.round(Math.cos(yaw)); // Matches HousePieceGen's rotated front flap.
      const col=dx>0?prop.x+w:dx<0?prop.x-1:Math.floor(prop.x+w/2),row=dz>0?prop.y+h:dz<0?prop.y-1:Math.floor(prop.y+h/2);
      return [{id:camp.id+'_entry_'+slot,area:camp.zoneId,col,row,target:'building',targetMapId:mapId(tribe,slot),label:slot==='s'?'Enter Chief’s Long Tent':'Enter Hunting Tent',tribalTent:true,tribe,prop}];
    });
  }
  function transitionAt(area,col,row) {
    for(const runtime of window.TribeCamps?.list?.()||[]){const t=runtime.greatCampTransitionAt?.(area,col,row);if(t)return t;}
    return null;
  }
  function station(tribe,role,c,r,rotY,logId=null) {
    const id=npcId(tribe,role)+'_station',seated=['chief','merchant','shaman'].includes(role);
    const result={id,stationId:id,label:role==='chief'?'Chief’s Seat':role.replace('_',' '),area:mapId(tribe),c,r,rotY,pose:seated&&tribe==='porakaneki'?'sit':'stand',activity:seated?'tribal-seated':'guarding',roles:[]};
    if(logId)Object.assign(result,{furnitureKey:'benchlog',furnitureId:logId,seatIndex:0});
    return result;
  }
  function roomData(tribe,slot) {
    const long=slot==='s',spec=TRIBES[tribe],id=mapId(tribe,slot);
    const width=long?7:5,depth=long?6:4,center=2+Math.floor(width/2),floor=[];
    for(let r=2;r<2+depth;r++)for(let c=2;c<2+width;c++)floor.push([c,r]);
    const map={schema:'hobunji_building_interior.v1',id,name:spec.label+(long?' Chief’s Long Tent':' Hunting Tent'),cols:width+4,rows:depth+4,wallStyle:'canvas',wallHeight:spec.wall*(long?2:1),
      floorStyle:{texture:'canvas.png',tint:'#ffffff',tilesPerTile:1,stretchToSurface:true},floor,
      exits:[{id:id+'_exit',label:'Tent Flap',tiles:[[center,2+depth]],targetMap:'',spawnCol:0,spawnRow:0,direction:'north',generateDoor:false}],
      furniture:[],colliders:[],vendorZones:[],routes:[],npcStations:[],npcPaths:[],tribalLogs:[]};
    if(!long){if(tribe==='porakaneki')map.furniture.push({id:id+'_bedroll',itemKey:'bedrollFurniture',col:2,row:2,rotY:0});return map;}
    if(tribe==='porakaneki')map.tribalLogs=[
      {id:id+'_throne',col:center-1,row:2,w:3,d:1,yaw:0,length:3},
      {id:id+'_left',col:2,row:2,w:1,d:5,yaw:90,length:5},
      {id:id+'_right',col:width+1,row:2,w:1,d:5,yaw:270,length:5},
    ]; // Narrowed versions of the authored wilderness log, with central seating anchors.
    const log=suffix=>tribe==='porakaneki'?id+'_'+suffix:null;
    map.npcStations=[station(tribe,'chief',center,2,0,log('throne')),station(tribe,'merchant',2,4,90,log('left')),station(tribe,'shaman',width+1,4,270,log('right')),station(tribe,'guard_left',center-2,6,0),station(tribe,'guard_right',center+2,6,0)];
    return map;
  }
  for(const tribe of Object.keys(TRIBES))for(const slot of SLOTS){const map=roomData(tribe,slot);maps.set(map.id,map);if(slot==='s')for(let i=0;i<ROLES.length;i++)targets.set(npcId(tribe,ROLES[i]),Object.freeze({...map.npcStations[i]}));}
  function makeMapData(area){const map=maps.get(area);return map?JSON.parse(JSON.stringify(map)):null;} // Layout resolver may mutate its input.
  function fixedTarget(rec){const who=roleFor(rec);return who?targets.get(npcId(who.tribe,who.role))||null:null;}
  function prepareRecords(records){
    const result=Array.isArray(records)?records:[];
    for(const tribe of Object.keys(TRIBES)){
      const spec=TRIBES[tribe],chief=result.find(rec=>roleFor(rec)?.tribe===tribe&&roleFor(rec)?.role==='chief');
      if(!chief){window.__farmLog?.('[great camp] Missing chief record: '+tribe,'warn','social');continue;}
      chief.id=spec.chief;chief.species=tribe;chief.gender='male';chief.appearance={...(chief.appearance||{}),speciesId:tribe,gender:'male'};
      for(const role of ROLES){
        const id=npcId(tribe,role),target=targets.get(id);
        let rec=result.find(n=>n.id===id);
        const roleLabel=role==='merchant'?'Trophy Trader':role==='shaman'?'Shaman':'Guard '+(role==='guard_left'?'I':'II'); // Keep the service visible alongside the personal name.
        const genericName=spec.label+' '+roleLabel; // Prior generated labels are safe to migrate; authored names are not.
        const personalName=role==='chief'?null:window.SCRATCHBONES_NAME_GENERATOR?.generateTribalNameFromSeed?.(id,tribe); // Stable service actor identity across seasonal moves.
        const name=personalName?personalName+', '+roleLabel:genericName;
        if(rec&&role!=='chief'&&rec.name===genericName&&personalName)rec.name=name;
        if(!rec){
          const appearance=JSON.parse(JSON.stringify(chief.appearance)); // Share species art, not chief-specific quest or relationship state.
          if(appearance.bodyColors?.A)appearance.bodyColors.A.h=(Number(appearance.bodyColors.A.h)||0)+(ROLES.indexOf(role)-2)*12;
          rec={id,name,species:tribe,gender:'male',ageBand:'adult',role,tags:[tribe,'tribal_war','great_camp'],appearance,equippedCosmetics:[...(chief.equippedCosmetics||[])],appliedDyes:{...(chief.appliedDyes||{})},relationship:{canBefriend:false,canDate:false,canMarry:false,baseDisposition:0},gifts:{},dialogueTrees:[]};
          result.push(rec);
        }
        rec.agenda=[];
        rec.scheduleHooks={defaultMapId:target.area,defaultStationId:target.id,defaultPosition:{area:target.area,c:target.c,r:target.r},rules:[]};
      }
    }
    return result;
  }
  async function buildLogs(map,scene,renderDeps){
    const roots=[]; // Shared foliage geometry must detach before room disposal, just like exterior camp logs.
    for(const log of map?.tribalLogs||[]){
      const record={id:log.id,mapId:map.id,sourceObjectType:'fallenLog',furnitureKey:'benchlog',col:log.col,row:log.row,footprintW:log.w,footprintD:log.d,centerX:log.col+log.w/2,centerZ:log.row+log.d/2,yawDeg:log.yaw,elevTier:0};
      try{
        const {instance,data}=await window.FoliageFurnitureRenderer.buildInstance(record,null,renderDeps);
        renderDeps.ensureCurrent?.();
        instance.position.set(record.centerX,0,record.centerZ);
        instance.scale.set(log.length/2,.78,.56);
        const first=data.seatAnchors?.[0];
        if(first)instance.userData.tribalSeatAnchor={...first,position:{...first.position,x:0}}; // Same authored hip height/normal, centered across the whole log.
        instance.userData.tribalInteriorLog=true;
        renderDeps.markOutline?.(instance);scene.add(instance);
        window.FurnitureTableSystem?.registerPlacement?.(map.id,{...record,key:'benchlog',rotY:log.yaw},instance,{fw:log.length,fd:1,sit:true,walkable:false});
        roots.push(instance);
      }catch(error){window.__farmLog?.('[great camp] Log '+log.id+': '+String(error?.message||error),'warn','social');}
    }
    return roots;
  }
  function detachLogs(area,scene){
    if(!isSafeRoom(area)||!scene)return;
    for(const root of [...scene.children])if(root.userData?.tribalInteriorLog){window.FurnitureTableSystem?.unregisterPlacement?.(area,root);root.parent?.remove(root);}
  }

  const INTRO={
    porakaneki:[
      "For generations the Omgurku held my people beneath their hooves. They demanded tribute from us, and when we could give them no more, they took our women instead.",
      "What could we do? We were small, with little legs, while they had four legs like beasts. We could neither catch them nor outrun them.",
      "Then the Fifth Wind blew us a gift from the north: a creature the Mashtzarr call the Nazgraku.",
      "Unlike the stubborn Voorg-ass or the witless Moot, a Nazgraku raised from youth makes a perfect mount. It is swift and agile, and so keen of understanding that it knows its rider's intent before the reins are drawn.",
      "Now we have four legs of our own. At last we can right those ancient wrongs. We will cleanse the highlands of the Omgurku so that we, our children, and our children's children may live in peace and safety.",
      "Your people, the cairn-dwellers, have never had cause to fear us. There has never been war between our peoples. When the Omgurku are gone, your descendants shall share in that peace.",
      "I still have need of help. I know many in your village sympathize with our cause, though wisely they stay out of our quarrel.",
      "If you wish it, you may fight beneath our banner of justice as one of the Porakaneki, apart from your peaceful village. Will you lend us your strength?",
    ],
    omgurku:[
      "You have come to my people in an hour of sorrow and suffering. The Porakaneki hunt us as though we were beasts.",
      "Armed or unarmed, man or woman, young or old—it makes no difference to them. All are put to the club.",
      "We fight back as best we can, but we cannot endure this alone. We have need of allies.",
      "I can see that you are strong, stranger. Will you lend us that strength? Help me save my people from eradication.",
    ],
  }; // Each chief speaks his own version of the conflict, not an objective narrator.
  function serviceLine(tribe){const s=TRIBES[tribe];return "On your left sits our trader, who will reward you for bringing us "+s.enemyName+". On your right sits our shaman. Bring him the "+s.ownName+" of those who have fallen to the "+s.enemy+", so that they may receive a proper funeral.";}
  function introTree(tribe,first){
    const lines=first?[...INTRO[tribe],serviceLine(tribe)]:[serviceLine(tribe)],id='tribal_'+tribe+(first?'_first_audience':'_audience');
    const nodes=lines.map((line,i)=>({id:'line_'+i,type:'text',text:line,next:i+1<lines.length?'line_'+(i+1):null,expression:'neutral'}));
    return {id,entryNode:nodes[0].id,nodes};
  }
  function ultimatumNode(tribe){
    const s=TRIBES[tribe],count=window.NpcGifting?.trophyCount?.(s.enemyKey)||0;
    return {type:'choice',text:"You are an enemy of my people. You may leave this tent alive, or offer fifteen "+s.enemyName+" as tribute and be spared our wrath.",
      choices:[{label:'Leave the tent.',actions:[{type:'tribalCampLeave'}]},{label:'Offer 15 '+s.enemyName+' ('+count+'/15)',disabled:count<TRIBUTE,actions:[{type:'tribalCampTribute'}]}]};
  }
  function route(rec,walker){
    const who=roleFor(rec);
    if(!who||!inLongRoom(who.tribe)||walker?.area!==mapId(who.tribe))return false;
    const dc=window.DialogueContent,s=TRIBES[who.tribe];if(!dc)return false;
    if(isHostile(who.tribe)){dc.beginSyntheticChoice(rec);dc.renderDlgNode(ultimatumNode(who.tribe));}
    else if(who.role==='chief'){
      const first=!(dc.getNpcDlgState?.(rec.id)?.heardTrees||[]).includes('tribal_'+who.tribe+'_first_audience');
      dc.queueConversationTree(rec.id,introTree(who.tribe,first));dc.beginNpcConversation(rec);
    }else{
      const count=window.NpcGifting?.trophyCount?.(s.ownKey)||0;
      let node;
      if(who.role==='merchant')node={type:'choice',text:'Have you brought trophies from the '+s.enemy+'? Let me show you what we can offer in return.',choices:[{label:'Browse trophy rewards.',actions:[{type:'tribalCampShop'}]},{label:'Farewell.',actions:[]}]};
      else if(who.role==='shaman')node={type:'choice',text:"If you have recovered any "+s.ownName+", return them to me. Our fallen deserve the funeral rites of their people.",choices:[{label:'Return one ('+count+' carried).',disabled:count<1,actions:[{type:'tribalCampDonate',amount:1}]},{label:'Return all ('+count+').',disabled:count<2,actions:[{type:'tribalCampDonate',amount:'all'}]},{label:'Farewell.',actions:[]}]};
      else node={type:'text',text:'You stand in the chief’s tent. Speak with respect.',next:null};
      dc.beginSyntheticChoice(rec);dc.renderDlgNode(node);
    }
    lastEvent='dialogue:'+who.tribe+':'+who.role;return true;
  }
  function init(injected){
    deps=injected;
    const dc=window.DialogueContent;
    dc?.registerActionHandler?.('tribalCampLeave',(_a,ctx)=>{
      const who=roleFor(ctx.npc);if(!who||!inLongRoom(who.tribe)||!isHostile(who.tribe))return {ok:false,skipNav:true};
      deps.closeDialogue();deps.exitBuilding();lastEvent='hostile-visitor-left:'+who.tribe;return {skipNav:true};
    });
    dc?.registerActionHandler?.('tribalCampTribute',(_a,ctx)=>{
      const who=roleFor(ctx.npc);if(!who||!inLongRoom(who.tribe)||!isHostile(who.tribe))return {ok:false,skipNav:true};
      if(!window.NpcGifting?.acceptTribalPeaceTribute?.(who.tribe))return {ok:false,message:'You must have fifteen enemy trophies to offer tribute.',node:ultimatumNode(who.tribe)};
      lastEvent='tribute-accepted:'+who.tribe;deps.closeDialogue();return {skipNav:true,message:'The guards lower their weapons. You are no longer an enemy of this camp.'};
    });
    dc?.registerActionHandler?.('tribalCampShop',(_a,ctx)=>{
      const walker=deps.findWalker(ctx.npc?.id);
      if(!serviceAvailable(walker,'merchant')||!window.NpcGifting?.canOpenTribalShop?.(walker))return {ok:false,message:'Move closer to the trader.',skipNav:true};
      deps.closeDialogue();window.NpcGifting.openTribalShop(walker);return {skipNav:true};
    });
    dc?.registerActionHandler?.('tribalCampDonate',(a,ctx)=>{
      const walker=deps.findWalker(ctx.npc?.id),who=roleFor(walker);
      if(!serviceAvailable(walker,'shaman'))return {ok:false,skipNav:true};
      const amount=a.amount==='all'?window.NpcGifting?.trophyCount?.(TRIBES[who.tribe].ownKey):a.amount;
      if(!window.NpcGifting?.donateTribalTrophies?.(walker,amount))return {ok:false,message:'Move closer to the shaman and make sure you have the remains.',skipNav:true};
      lastEvent='funeral-donation:'+who.tribe+':'+amount;return null;
    });
  }
  function onEnter(area,fromArea){
    if(!parseMap(area)||isSafeRoom(fromArea))return;
    session={area,zone:fromArea};lastAutoAt=-Infinity;lastAutoArea='';lastEvent='entered:'+area;
    window.__farmLog?.('[great camp] Entered '+area+' from '+fromArea,'info','social');
  }
  function rewardZone(area){const who=parseMap(area);return who?(session?.area===area?session.zone:window.TribeCamps?.get?.(who.tribe)?.chiefZoneId?.()||null):null;}
  function tick(){
    const area=deps?.getArea?.();if(!isSafeRoom(area))return;
    const who=parseMap(area);if(!who?.long||!isHostile(who.tribe)||autoPending||deps.isBusy?.()||!deps.isSceneReady?.(area))return;
    const now=performance.now();if(area===lastAutoArea&&now-lastAutoAt<350)return;
    lastAutoArea=area;lastAutoAt=now;
    const walker=deps.findWalker(TRIBES[who.tribe].chief);if(!walker||walker.area!==area||!walker.root?.parent)return;
    autoPending=true;Promise.resolve(deps.openDialogue(walker)).catch(error=>window.__farmLog?.('[great camp] Entry dialogue: '+String(error?.message||error),'warn','social')).finally(()=>{autoPending=false;});
  }
  function guardLoadout(walker){const who=roleFor(walker);return who?.role.startsWith('guard_')&&walker.area===mapId(who.tribe)&&inLongRoom(who.tribe)&&isHostile(who.tribe)?GUARD_LOADOUT:null;}
  function guardAim(walker){if(!guardLoadout(walker))return;const pos=deps?.getPlayerPosition?.(),root=walker.root?.position;if(pos&&root)walker.applyFacingDeadzone?.(Math.atan2(pos.x-root.x,pos.z-root.z),.5);}
  function hybridSeat(walker){const who=roleFor(walker);if(who?.tribe!=='omgurku'||walker?.area!==mapId('omgurku'))return null;return who.role==='chief'?'chief':who.role==='merchant'||who.role==='shaman'?'attendant':null;}
  function blocksCombatAction(area,action){return isSafeRoom(area)&&/^(?:cut|slash|shoot|torch_swing|torch_throw|alchemy_flask_(?:primary|throw|confirm)|jug_splash)$/.test(String(action||''));}
  function debugSnapshot(){
    const area=deps?.getArea?.()||null,who=parseMap(area);
    return {latestChange:'Enterable great-camp tents, chief audiences, trophy shops, funeral offerings, hostile tribute, and tribal seating.',area,session,lastEvent,autoPending,hostile:who?isHostile(who.tribe):null,roles:who?.long?ROLES.map(role=>({id:npcId(who.tribe,role),present:deps?.findWalker?.(npcId(who.tribe,role))?.area===area})):[]};
  }
  window.TribalGreatCamps=Object.freeze({TRIBES,TRIBUTE,SLOTS,mapId,parseMap,isSafeRoom,roleFor,isHostile,inLongRoom,serviceAvailable,allowsHeldTrade,transitions,transitionAt,makeMapData,fixedTarget,prepareRecords,buildLogs,detachLogs,init,route,onEnter,rewardZone,tick,guardLoadout,guardAim,hybridSeat,blocksCombatAction,debugSnapshot,__test:{introTree,ultimatumNode}});
  window.DevCompanion?.registerStateProvider?.('tribalGreatCamps',debugSnapshot);
})();
