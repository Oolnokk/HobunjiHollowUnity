'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const [den,persistence,registration]=["docs/js/den-nest-system.js","docs/js/livestock-item-genotype-persistence.js","docs/js/skeeri-livestock-registration.js"].map(p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8'));

const area='map_i_dev_random_ruin',key='fertileSkeeriEgg',legacyKey='skeeri:ruin-eggs:w:9:room';
const store=new Map([['hobunjiSaveMeta',JSON.stringify({worlds:[{id:'w',members:{c:{nonGearInventory:{}}}}]})]]);
let reject=false,held=0,down=true,allowed=true,reachable=true,clear=true,selected=null,activeArea=area;
const localStorage={getItem:k=>store.get(k)??null,setItem(k,v){if(reject)throw Error('quota');store.set(k,String(v));}};
const document={documentElement:{},getElementById:()=>null,querySelectorAll:()=>[],addEventListener(){}};
class Vec{constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}clone(){return new Vec(this.x,this.y,this.z);}lengthSq(){return this.x*this.x+this.y*this.y+this.z*this.z;}normalize(){return this;}}
class Raycaster{constructor(origin,direction){this.ray={origin,direction};}}
class Box3{setFromObject(o){this.hit=[o];return this;}copy(b){this.hit=[...b.hit];return this;}union(b){this.hit.push(...b.hit);return this;}isEmpty(){return !this.hit;}expandByScalar(){return this;}}
const THREE={Vector3:Vec,Raycaster,Box3};
const bag={},defs={},player={},events=[],removed=[];
const W={__hobunjiPlayerProfile:{worldId:'w',characterId:'c'},InventoryStacks:{MAX_TOTAL:3},
  SCRATCHBONES_CONFIG:{game:{livestock:{},creatureGenetics:{}}},
  CreatureGenetics:{makeDefaultGenotype:()=>({base:{color:'#000000'},sizeClass:'small'})},
  CreatureGeneticsRender:{SPECIES:{}},
  FarmAnimals:{queueItemGenotype(){},addFromItem(){},addToStable(){}},
  RangedWeapons:{interactionSightClear:()=>clear,
    focusCandidates:(list,max,accept)=>{const candidate=list.find(c=>c.box.hit.includes(selected)),hit=candidate&&{candidate,distanceWorld:1,point:new Vec(),rayOrigin:new Vec(),rayDirection:new Vec(0,0,1)};
      return hit&&(!accept||accept(hit))?hit:null;}},
  GameplayInputRouter:{canContinueHold:()=>allowed&&down},
  HobunjiActivityEvents:{emit:(event,data)=>events.push([event,data])}};
new Function('window','localStorage','document','MutationObserver','Node',persistence)(W,localStorage,document,class{observe(){}},{ELEMENT_NODE:1});
new Function('window','localStorage',registration)(W,localStorage);
W.SkeeriLivestockRegistration.register({CREATURE_DB:{},ITEM_DEFS:defs,inventoryItems:[]});
new Function('window','THREE',fs.readFileSync(path.join(__dirname,'../docs/js/interaction-targeting.js'),'utf8'))(W,THREE);
new Function('window','document','THREE',den)(W,document,THREE);
W.DenNestSystem.init({inventory:bag,ITEM_DEFS:defs,player,TILE:55,_denNests:new Map(),
  getCurrentArea:()=>activeArea,getActiveScene:()=>({}),currentPlayerInteractionRay:()=>({origin:new Vec(),direction:new Vec(0,0,1)}),
  getActionHeldDown:()=>down,getActiveAction:()=>'nest_take',getNestHoldT:()=>held,setNestHoldT:v=>held=v,
  clampInventoryStack(){},buildInventoryGrid(){},refreshItemScroll(){},refreshActionBar(){},showToast(){},itemIconForKey:()=>''});
const makeRecord=id=>({id,type:'baby',root:{parent:{},updateWorldMatrix(){}},hitPlanes:[{}],alphaReady:true});
const records=[makeRecord('a'),makeRecord('b')];
const pickup={seed:9,roomId:'room',count:2,theme:'tothal',palette:{body:'#627e8c',pattern:'#38708c',eyes:'#00ffff'}};
const nest={id:'brood',areaId:area,itemKey:key,liveBirth:true,remaining:2,worldX:1,worldZ:1,records,
  available:()=>reachable,acquire:next=>W.SkeeriLivestockRegistration.collectNestBaby({...pickup,expectedRemaining:next+1}).ok,
  removeContent:record=>{record.disposed=true;removed.push(record.id);},onCollected(){}};
const unregister=W.DenNestSystem.registerExternalNest(nest);
const tick=s=>W.DenNestSystem.updateNestInteraction(s);
nest.mesh={parent:{},updateWorldMatrix(){}}; // The woven nest itself, apart from the babies in it.
selected=nest.mesh;
assert.equal(W.DenNestSystem.currentAimedNest(),nest,'aiming at the bare nest offers a hold without aiming at a baby');
selected=records[0].root;
assert.equal(W.DenNestSystem.currentAimedNest(),nest,'aiming at any baby is aiming at the same nest');
reachable=false;assert.equal(W.DenNestSystem.currentAimedNest(),null,'below-shelf player cannot target');reachable=true;
clear=false;assert.equal(W.DenNestSystem.currentAimedNest(),null,'occluded baby cannot be targeted');clear=true;
activeArea='town';assert.equal(W.DenNestSystem.currentAimedNest(),null,'other area cannot target');activeArea=area;
tick(4);assert.equal(held,4);assert.equal(nest.remaining,2);
selected=records[1].root;tick(.5);assert.equal(held,4.5,'moving between babies in one nest keeps the same hold');held=0;
allowed=false;tick(4);assert.equal(held,0,'combat interrupts hold');allowed=true;
down=false;tick(1);assert.equal(held,0);down=true;
bag[key]=3;tick(5);assert.equal(nest.remaining,2,'full bag leaves both visible');bag[key]=0;
reject=true;tick(5);assert.equal(nest.remaining,2,'quota failure leaves both visible');assert.equal(bag[key],0);assert.equal(removed.length,0);reject=false;
tick(4);assert.equal(nest.remaining,2);tick(1);
assert.equal(nest.remaining,1);assert.equal(bag[key],1);assert.equal(removed.join(','),'b');assert.equal(records.length,1);
assert.equal(W.LivestockItemGenotypePersistence.ruinBroodRemaining(legacyKey),1);
assert.equal(JSON.parse(store.get('hobunjiSaveMeta')).worlds[0].members.c.livestockItemGenotypes[key][0].skeeriEyes,'#00ffff');
// Exercise the real physical press authority for the remaining baby, not the legacy fixture adapter.
new Function('window',fs.readFileSync(path.join(__dirname,'../docs/js/world-action-input-claims.js'),'utf8'))(W);
const router=W.GameplayInputRouter;
let combat=true;
router.configure({isInCombat:()=>combat});
selected=records[0].root;
assert.equal(W.DenNestSystem.currentAimedNest(),nest);
const id=W.DenNestSystem.getFocusedContentId();
assert.equal(id,'nest:brood','the prompt supplies one stable hold target for the whole nest');
const press=(targetId=id)=>router.beginContextPress('controller:X','interactA','nest_take',targetId);
const release=()=>{router.endContextPress('controller:X');tick(0);};
tick(5);assert.equal(nest.remaining,1,'a stale generic held action cannot collect a baby');
press('other');tick(5);assert.equal(nest.remaining,1,'changed target before first tick cannot collect');release();
press();W.DenNestSystem.interruptNestHold();tick(5);assert.equal(nest.remaining,1,'damage before first tick cancels the exact press');release();
press();tick(3);clear=false;tick(1);clear=true;tick(5);assert.equal(nest.remaining,1,'loss of sight cancels until release');release();
press();tick(3);router.endContextPress('controller:X');press();tick(2);assert.equal(held,2,'release/repress between ticks starts fresh');release();
press();tick(2);combat=false;tick(1);combat=true;tick(2);
assert.equal(nest.remaining,0);release();assert.equal(bag[key],2);assert.equal(removed.join(','),'b,a');
assert.equal(events.length,2);assert.equal(W.DenNestSystem.currentAimedNest(),null);
W.LivestockItemGenotypePersistence.reload();
assert.equal(W.SkeeriLivestockRegistration.remainingBabies(pickup),0,'empty brood remains empty after save reload');
unregister();assert.equal(W.DenNestSystem.externalNestSnapshot().length,0);
console.log('Skeeri shared hold: 22+ targeting, interruption, capacity, failure, atomic genes, individual removal and reload checks PASS');
