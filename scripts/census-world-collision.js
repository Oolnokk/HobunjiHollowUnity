#!/usr/bin/env node
'use strict';
// Repeatable inventory of authored collision intent; runtime-generated geometry
// must additionally be reviewed with its producing system (see architecture report).
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../docs');
const read=file=>JSON.parse(fs.readFileSync(path.join(root,file),'utf8'));
const indexes={maps:read('config/maps/index.json').maps,locales:read('config/locales/index.json').locales,
  furniture:read('config/furniture-authored/index.json').furniture};
const roles={
  'placed-solid': 'advancedLoom agingBarrel agingVase alchemyTable artifactPedestal basicBed bedroll bench bookshelf bucket burdenPlinth butterChurn chairCushion chairSimple chest copperBarrel counter desk doubleBed dresser dryingRack feedGrinder hearth honeyfuzzleHouse incubator lifeTotem loom nightstand openBarrel pestle servingTable shippingBox smoker squeezer standingLamp statue stonePedestal stool tableLong tableRound tableSmall trough wardrobe washTub handMill',
  'finite-stateful-solid': 'crateStack',
  'seat-proxy-solid': 'benchlog chairstump',
  'mechanism-or-structural': 'cliffDoor cliffGate door jailBars jailDoor woodenDoor barredDoor ruinDefensePlinth ruinPassageDoor ruinPassageDoorNarrow ruinPassageDoorSlim ruinPassageDoorWide keyStatue keyStatueDispenser',
  'support-or-traversal': 'mineLadder nestBranch ruinClimbHoldsEndLeft ruinClimbHoldsEndRight ruinClimbHoldsMid ruinClimbHoldsSingle ruinPillarBridge ruinRopeMount townStairBridge',
  'hazard-or-mobile-object': 'campfire flamingLichHeart hronalWitchBomb kanthicWitchBomb looseCrate sightlessLichHeart tothalWitchBomb unsleepingLichHeart witchBombCeilingTube',
  'small-decoration-or-attachment': 'bowlStack bulletinBoard candleCluster candleTable generalStoreSign glowGlyphOrb hangingBanner hangingSign innSign nest rug servingPot',
  'festival-native-placement': 'festivalAncestors festivalArch festivalBlossoms festivalBunting festivalDanceFloor festivalDuelArena festivalFeast festivalGifts festivalMasks festivalStage festivalSweets',
};
const classified=new Map();
for(const [role,names] of Object.entries(roles))for(const key of names.split(' ')){
  if(classified.has(key))throw Error('Duplicate collision role: '+key);
  classified.set(key,role);
}
const report={scope:{maps:indexes.maps.length,locales:indexes.locales.length,authoredFurniture:indexes.furniture.length},
  mapRecords:[],localeRecords:[],furnitureAssets:[],unclassifiedAssets:[]};
for(const item of indexes.maps){
  const doc=read(item.file);
  const records=['furniture','decor','objects'].flatMap(field=>(Array.isArray(doc[field])?doc[field]:[]).map(rec=>({field,id:rec.id||null,key:rec.itemKey||rec.key||rec.type||null,
    nonColliding:rec.nonColliding===true,walkableElevation:rec.walkableElevation===true,
    wallPlacement:!!rec.wallPlacement,ceilingTarget:!!rec.ceilingTarget,collision:rec.collision?.mode||null})));
  report.mapRecords.push({id:item.id,records});
}
for(const item of indexes.locales){
  const doc=read(item.file);
  report.localeRecords.push({id:item.id,objects:(doc.objects||[]).map(rec=>({id:rec.id||null,key:rec.key||rec.type||null,kind:rec.kind||null,
    collision:rec.collision?.mode||'native-default',w:rec.w||null,h:rec.h||null}))});
}
for(const item of indexes.furniture){
  const role=classified.get(item.key)||'review';
  report.furnitureAssets.push({key:item.key,role,file:item.file});
  if(role==='review')report.unclassifiedAssets.push(item.key);
}
// Role classification is a review guide, not a new runtime default. Never
// auto-block a wall decoration, carried object, or traversable surface.
console.log(JSON.stringify(report,null,2));
