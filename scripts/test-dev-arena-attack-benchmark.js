const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const window={Combat:{comboData:{swingCombo:[{},{}],pokeCombo:[{}]},quickAttackData:{TECHNIQUES:{test:{}}},chargedBreakerData:{},counterShieldData:{}},RangedWeapons:{config:{}}};
vm.runInNewContext(fs.readFileSync('docs/js/dev-arena-attack-benchmark.js','utf8'),{window});
const B=window.DevArenaAttackBenchmark;
assert.equal(B.active(),false);
assert.equal(B.ownsActor({}),false);
assert.equal(B.owns({},{}),false);
assert.equal(B.vfxOff('resourceRings'),false);
assert.equal(B.catalog().length,6);
assert.equal(B.snapshot(),null);
console.log('Arena benchmark catalog and idle gates passed');

const report={reason:'arena attack benchmark',schedulerBoundaryAvailable:true,completeFrames:30,interruptedFrames:0,skippedNonWorldFrames:0,areaAtArm:'map_dev_arena',areas:['map_dev_arena']};
assert.equal(B.captureReportValid(report,30),true);
for(const bad of [{reason:'limit'},{schedulerBoundaryAvailable:false},{completeFrames:29},{interruptedFrames:1},{skippedNonWorldFrames:1},{areas:[]},{areas:['map_dev_arena','farm']},{areaAtArm:'farm'}]) assert.equal(B.captureReportValid({...report,...bad},30),false);
assert.equal(B.captureReportValid(null,30),false);
console.log('Arena benchmark rejects incomplete and mixed probe captures');

assert.equal(B.animalTarget({}),null,'ordinary creatures have no benchmark target');

/* Exercise the real animal dispatcher and cone movement, not a copied hit formula. */
{
  const areaId='map_dev_arena', dummy={x:60,y:0,health:100,areaId}, player={x:12,y:0,health:100,areaId};
  const companion={x:24,y:0,health:100,areaId};
  const hits=[];
  const deps={TILE:32,player,players:[player],companionObjects:new Set([companion]),hostileObjects:new Set([dummy]),
    damageCreature:target=>hits.push(target),damagePlayer:()=>hits.push(player),canOccupyAt:()=>true};
  const creature=fixture=>({x:0,y:0,health:100,maxStamina:100,areaId,_devArenaAttackFixture:fixture,
    def:{attackRangePx:10,attackHalfConeRad:Math.PI/3,attackDamage:10,attackStaminaCost:10}});
  const animal=creature(true);
  let target=dummy;
  const world={Combat:{deps},DevArenaAttackBenchmark:{animalTarget:c=>c===animal?target:null}};
  vm.runInNewContext(fs.readFileSync('docs/js/combat/combat-animal-attacks.js','utf8'),{window:world});
  const attacks=world.Combat.animalAttacks;
  assert.equal(attacks.start(animal,'pounce',{target:dummy}),true);
  assert.equal(animal._animalAttack.state.targets.length,1);
  assert.equal(animal._animalAttack.state.targets[0].ref,dummy);
  assert.equal(animal._animalAttack.state.targets[0].isPlayer,false);
  for(let i=0;i<150&&attacks.isBusy(animal);i++) attacks.update(animal,.02);
  assert.equal(attacks.isBusy(animal),false);
  assert.deepEqual(hits,[dummy],'the nearer real player and companion must never be contacted');
  const ordinary=creature(false);
  assert.equal(attacks.start(ordinary,'pounce',{target:player}),true);
  assert.equal(ordinary._animalAttack.state.targets.length,2,'ordinary hostile targeting remains unchanged');
  assert.equal(ordinary._animalAttack.state.targets[0].ref,player);
  attacks.cancel(ordinary);
  target=null;
  const orphan=creature(true);
  assert.equal(attacks.start(orphan,'pounce',{target:dummy}),true);
  assert.equal(orphan._animalAttack.state.targets.length,0,'an unowned fixture fails closed');
  attacks.cancel(orphan);
}
console.log('Native pounce fixture targets only its owned dummy');
