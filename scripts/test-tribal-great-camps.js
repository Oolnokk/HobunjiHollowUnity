'use strict';
// node scripts/test-tribal-great-camps.js
// Actual shared camp and inventory modules, isolated from browser rendering.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const read = p => fs.readFileSync(p, 'utf8');
const state = { porakaneki_chief: 0, omgurku_chief: 0 };
const inv = { omgurkuHorn: 20, porakanekiQuill: 5 };
const defs = { herb: { label: 'Herb' } };
const handlers = new Map();
let area = 'map_i_tribal_porakaneki_s', held = null, distance = 1, node = null, tree = null, exits = 0, closes = 0, saves = 0, locks = 0;
const runtime = tribe => ({
  attackOnSight: () => state[tribe + '_chief'] <= -5,
  restoreNonHostileFavor() {
    if (state[tribe + '_chief'] > -5) return false;
    state[tribe + '_chief'] = -4; return true;
  },
  chiefZoneId: () => 'map_western_slope',
});
const windowStub = {
  SCRATCHBONES_CONFIG: { game: {} },
  TribeCamps: { get: runtime, list: () => [] },
  FurnitureTableSystem: { npcDistance: () => distance },
  DialogueContent: {
    registerActionHandler: (name, fn) => handlers.set(name, fn),
    adjustNpcFavor: (id, amount) => { state[id] += amount; },
    getNpcDlgState: () => ({ heardTrees: [] }),
    beginSyntheticChoice() {},
    renderDlgNode: value => { node = value; },
    queueConversationTree: (_id, value) => { tree = value; },
    beginNpcConversation() {},
  },
  CharacterActionLocks: { acquire() { locks++; return { release() { locks--; } }; } },
  __farmLog() {},
};
const documentStub = {
  activeElement: { focus() {} }, exitPointerLock() {},
  body: { last: null, append(value) { this.last = value; } },
  createElement() {
    const elements = {};
    return { style: {}, events: {}, setAttribute() {}, addEventListener(type,fn) { this.events[type]=fn; },
      querySelector(query) { return query==='button:not([disabled])'?{focus(){}}:(elements[query]||={innerHTML:'',textContent:''}); } };
  },
};
new Function('window', read('docs/js/tribal-great-camps.js'))(windowStub);
new Function('window','document',read('docs/js/npc-gifting.js'))(windowStub,documentStub);
const camp=windowStub.TribalGreatCamps, gift=windowStub.NpcGifting;
const roster=camp.prepareRecords([{id:'porakaneki_chief',appearance:{}},{id:'baruhi_chief',appearance:{}}]);
assert.equal(roster.length,10);
assert.equal(camp.prepareRecords(roster).length,10,'roster augmentation is idempotent');
const walkers=roster.map(rec=>({rec,area:camp.fixedTarget(rec).area,root:{parent:{},position:{x:0,z:0}}}));
const find=id=>walkers.find(w=>w.rec.id===id);
camp.init({getArea:()=>area,findWalker:find,closeDialogue:()=>closes++,exitBuilding:()=>exits++,isBusy:()=>false,isSceneReady:()=>true,openDialogue(){}});
gift.init({getItemDefs:()=>defs,getHeldGiftItem:()=>held,inventory:inv,inventoryItems:[],
  getPorakanekiRewardPools:()=>({herbs:['herb'],fish:[],meat:[],animals:[]}),getInventoryMax:()=>999,random:()=>.99,
  saveMemberWorldData:()=>saves++,clampInventoryStack(){},showToast(){},refreshItemScroll(){},buildInventoryGrid(){},refreshActionBar(){}});
const locale=JSON.parse(read('docs/config/locales/locale_porakaneki_camp_chief.json'));
const props=locale.objects.map(o=>({...o,id:'fixture_'+o.id,type:o.kind,x:o.col,y:o.row}));
const chiefProp=props.find(p=>p.id.endsWith('_obj_tent_s'));
assert.equal(chiefProp.w,3);assert.equal(chiefProp.h,4);
for(const tribe of ['porakaneki','omgurku']){
  const entrances=camp.transitions({id:'great',kind:'chief',zoneId:'map_western_slope',props},tribe);
  assert.equal(entrances.length,8);
  assert.equal(new Set(entrances.map(t=>t.targetMapId)).size,8);
  for(const t of entrances){
    assert.ok(t.col<t.prop.x||t.col>=t.prop.x+t.prop.w||t.row<t.prop.y||t.row>=t.prop.y+t.prop.h,'door threshold is outside its solid canvas footprint');
    assert.ok(camp.makeMapData(t.targetMapId));
  }
  const long=camp.makeMapData(camp.mapId(tribe)),ordinary=camp.makeMapData(camp.mapId(tribe,'n'));
  const width=m=>new Set(m.floor.map(t=>t[0])).size,depth=m=>new Set(m.floor.map(t=>t[1])).size;
  assert.equal(width(long)%2,1);assert.equal(depth(long),depth(ordinary)+2);assert.equal(long.wallHeight,ordinary.wallHeight*2);
  assert.equal(long.npcStations.length,5);assert.equal(long.npcStations[0].c,long.exits[0].tiles[0][0]);
  assert.equal(long.tribalLogs.length,tribe==='porakaneki'?3:0);
  if(tribe==='porakaneki')assert.equal(long.tribalLogs[0].length,3);
  for(const action of ['cut','slash','shoot','torch_swing','torch_throw','alchemy_flask_primary'])assert.equal(camp.blocksCombatAction(long.id,action),true);
  assert.equal(camp.blocksCombatAction(long.id,'npc_dialogue'),false);assert.equal(camp.blocksCombatAction(long.id,'use_spot'),false);
}
assert.equal(camp.transitions({kind:'small',props},'porakaneki').length,0);
assert.equal(camp.blocksCombatAction('map_western_slope','cut'),false);
assert.equal(camp.hybridSeat(find('omgurku_chief')),'chief');
assert.equal(camp.hybridSeat(find('omgurku_great_camp_shaman')),'attendant');
assert.equal(camp.hybridSeat(find('omgurku_great_camp_guard_left')),null);
const chief=find('porakaneki_chief'),merchant=find('porakaneki_great_camp_merchant'),shaman=find('porakaneki_great_camp_shaman'),guard=find('porakaneki_great_camp_guard_left');
assert.equal(camp.route(chief.rec,chief),true);
assert.match(tree.nodes.map(n=>n.text).join(' '),/Fifth Wind.*Nazgraku/);
assert.match(tree.nodes[1].text,/We small.*no can run way/);
assert.match(tree.nodes.at(-1).text,/On left, our trader/);
assert.match(tree.nodes.at(-1).text,/Omgurku horns.*Porakaneki quills/);
assert.equal(camp.route(merchant.rec,merchant),true);
assert.equal(node.choices[0].actions[0].type,'tribalCampShop');
assert.equal(node.text,'You bring Omgurku trophies? I show you what we give in return.');
assert.equal(camp.route(shaman.rec,shaman),true);
assert.match(node.text,/You find Porakaneki quills/);
assert.equal(node.choices[0].actions[0].type,'tribalCampDonate');
assert.equal(gift.openTribalShop(merchant),true,'shop does not require the trophy to be held');
assert.equal(inv.omgurkuHorn,20);
const clickTier=rank=>documentStub.body.last.events.click({stopPropagation(){},target:{closest:()=>({disabled:false,hasAttribute:()=>false,getAttribute:name=>name==='data-trophy-tier'?String(rank):null})}});
clickTier(1);
assert.equal(inv.omgurkuHorn,19);assert.equal(inv.herb,5);assert.equal(locks,0);
held={kind:'bagItem',key:'omgurkuHorn'};
assert.equal(gift.isTribalTrophyExchange(shaman),false);
assert.equal(gift.isTribalTrophyExchange(chief),false);
assert.equal(gift.isTribalTrophyExchange(merchant),true);
distance=3;assert.equal(gift.openTribalShop(merchant),false);distance=1;
assert.equal(gift.donateTribalTrophies(shaman,3),true);
assert.equal(inv.porakanekiQuill,2);assert.equal(inv.herb,5);
assert.equal(state.porakaneki_chief,4);assert.equal(state.omgurku_chief,-4);
assert.equal(gift.donateTribalTrophies(merchant,1),false);
assert.equal(gift.donateTribalTrophies(shaman,3),false);
state.porakaneki_chief=-100;
assert.ok(camp.guardLoadout(guard));assert.equal(gift.openTribalShop(merchant),false);
assert.equal(camp.route(chief.rec,chief),true);assert.equal(node.type,'choice');assert.equal(node.choices[1].disabled,false);
assert.match(node.text,/You enemy.*go way alive.*fifteen Omgurku horns/);
inv.omgurkuHorn=14;assert.equal(gift.acceptTribalPeaceTribute('porakaneki'),false);assert.equal(state.porakaneki_chief,-100);
assert.equal(inv.omgurkuHorn,14);assert.equal(camp.__test.ultimatumNode('porakaneki').choices[1].disabled,true);
inv.omgurkuHorn=15;assert.equal(gift.acceptTribalPeaceTribute('porakaneki'),true);
assert.equal(inv.omgurkuHorn,0);assert.equal(state.porakaneki_chief,-4);assert.equal(state.omgurku_chief,-4,'tribute does not add an unrelated rival penalty');
assert.equal(camp.guardLoadout(guard),null);
assert.equal(gift.acceptTribalPeaceTribute('porakaneki'),false,'cannot pay twice when no longer hostile');
assert.equal(gift.openTribalShop(merchant),true,'shop can browse when currency balance is zero');
gift.closeTrophyTradeMenu();assert.equal(locks,0);
state.porakaneki_chief=-5;
handlers.get('tribalCampLeave')({}, {npc:chief.rec});assert.equal(exits,1);assert.equal(closes,1);
area='map_i_tribal_omgurku_s';
camp.onEnter(area,'map_eastern_mire');assert.equal(camp.rewardZone(area),'map_eastern_mire');
const omChief=find('omgurku_chief');state.omgurku_chief=0;camp.route(omChief.rec,omChief);
assert.match(tree.nodes.map(n=>n.text).join(' '),/sorrow and suffering.*eradication/);
assert.match(tree.nodes.at(-1).text,/Porakaneki quills.*Omgurku horns/);
state.omgurku_chief=-9;inv.porakanekiQuill=15;
assert.equal(gift.acceptTribalPeaceTribute('omgurku'),true);
assert.equal(inv.porakanekiQuill,0);assert.equal(state.omgurku_chief,-4);
assert.ok(saves>=4);
console.log('Tribal great-camp layout, role routing, currency, hostile tribute and combat policy passed.');
