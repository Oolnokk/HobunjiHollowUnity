// The authoritative game dodge payment, not a copied affordability guess,
// gates both Maskbound Headtaker and Hachutu root-hand escapes.
// Run: node scripts/test-grapple-dodge-payment.js
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const game=fs.readFileSync('docs/game.js','utf8'); // Test actual game.js closure-private performDodge source.
const marker='function performDodge(backwardWhenIdle = false) {';
const start=game.indexOf(marker),end=game.indexOf('\n      }\n',start);
assert(start>0&&end>start,'real game dodge function can be isolated');
const dodgeSource=game.slice(start,end+9);
const coreSource=fs.readFileSync('docs/js/combat/combat-core.js','utf8'); // Real shared cost and stagger authority.
const coreWindow={};
vm.runInNewContext(coreSource.slice(0,coreSource.indexOf("\n})();")+6),{window:coreWindow,performance:{now:()=>100},THREE:{MathUtils:{degToRad:d=>d*Math.PI/180}},console});

function runDodge(stamina,spend,other={},backwardWhenIdle=false){
  const player={stamina,inputStrength:1,inputX:1,inputY:0,angle:0,
    dodging:false,dodgeCooldownT:0,prone:false,exhaustion:{active:false},...other};
  const context={player,Math,performance:{now:()=>100},DODGE_STAMINA_COST:18,
    DODGE_DUR_S:.38,DODGE_COOLDOWN_S:.75,DODGE_IFRAME_MS:380,
    window:{Combat:coreWindow.Combat,ResourceSystem:spend?{spendStamina:(actor,amount,reason)=>spend(actor,amount,reason)}:null}};
  coreWindow.Combat.init({player});
  vm.runInNewContext(dodgeSource+';performDodge('+backwardWhenIdle+')',context);
  return player;
}
const full=runDodge(18,(p,cost,reason)=>{
  assert.equal(reason,'dodge');
  const spent=Math.min(cost,p.stamina);p.stamina-=spent;return {spent,excess:cost-spent,enhancedPaid:0};
});
assert(full.dodging&&full._grappleEscapeDodgePaid===true,'funded roll animates and can break a grab');
const empty=runDodge(0,(p,cost)=>({spent:0,excess:cost,enhancedPaid:0}));
assert(empty.dodging&&empty._grappleEscapeDodgePaid===false,'Exhausted debt roll animates but cannot escape');
const partial=runDodge(5,(p,cost)=>{const spent=p.stamina;p.stamina=0;return {spent,excess:cost-spent,enhancedPaid:0};});
assert(partial.dodging&&!partial._grappleEscapeDodgePaid,'partially funded dodge cannot break a grab');
const enhanced=runDodge(0,(p,cost)=>({spent:0,excess:0,enhancedPaid:cost}));
assert(enhanced._grappleEscapeDodgePaid,'enhanced Stamina covering the whole cost counts as genuinely paid');
assert(!runDodge(0,null)._grappleEscapeDodgePaid,'resource-system fallback also respects zero Stamina');
assert(runDodge(18,null)._grappleEscapeDodgePaid,'resource-system fallback permits fully funded rolls');
const standingStagger={staggered:{active:true,endsAt:200},knockbackT:.05};
const staggered=runDodge(36,(p,cost,reason)=>{
  assert.equal(cost,36);assert.equal(reason,'dodge');
  p.stamina-=cost;return {spent:cost,excess:0};
},structuredClone(standingStagger));
assert(staggered.dodging&&!staggered.staggered.active&&staggered.stamina===0&&staggered._grappleEscapeDodgePaid);
const debtEscape=runDodge(18,(p,cost)=>{
  assert.equal(cost,36);p.stamina=0;return {spent:18,excess:18};
},structuredClone(standingStagger));
assert(debtEscape.dodging&&!debtEscape.staggered.active&&!debtEscape._grappleEscapeDodgePaid,'player overdraw still escapes stagger but pays the increased debt');
assert.equal(runDodge(50,null,structuredClone(standingStagger)).stamina,14,'fallback charges the same doubled base cost');
assert.equal(runDodge(50,null,{staggered:{active:true,endsAt:99}}).stamina,32,'expired stagger does not surcharge a normal dodge');
assert.equal(runDodge(50,null,{...structuredClone(standingStagger),dodgeCooldownT:1}).stamina,50,'rejected dodge does not charge');
const cliffBody=game.slice(game.indexOf('beginCliffDodgeEffects: () => {'),game.indexOf('        _isZoneArea,',game.indexOf('beginCliffDodgeEffects: () => {'))).trim().replace(/,$/,'');
const balconyPlayer={stamina:50,dodgeCooldownT:0,...structuredClone(standingStagger)};
coreWindow.Combat.init({player:balconyPlayer});
assert(vm.runInNewContext('({'+cliffBody+'}).beginCliffDodgeEffects()',{
  window:{Combat:coreWindow.Combat},player:balconyPlayer,Math,performance:{now:()=>100},DODGE_STAMINA_COST:18,DODGE_COOLDOWN_S:.75,DODGE_IFRAME_MS:380
}));
assert.equal(balconyPlayer.stamina,14,'balcony sidestep likewise costs 36 when breaking stagger');
assert(!balconyPlayer.staggered.active);
const backward=runDodge(18,null,{inputStrength:0,angle:0},true);
assert.equal(backward.dodgeDirX,-1,'stationary Flask Holster rolls backward');
assert.ok(Math.abs(backward.dodgeDirY)<1e-8);
assert.equal(runDodge(18,null,{inputStrength:0,angle:0}).dodgeDirX,1,'ordinary idle dodge remains forward');
const moving=runDodge(18,null,{inputStrength:1,inputX:0,inputY:1},true);
assert.equal(moving.dodgeDirX,0);assert.equal(moving.dodgeDirY,1,'Holster follows active movement');
const context={console,Combat:{deps:{player:empty},animalAttacks:{register(){}}}};context.window=context;
vm.runInNewContext(fs.readFileSync('docs/js/combat/combat-attach.js','utf8'),context);
const escape=context.Combat.attach.hostDodgeEscapes;
assert.equal(escape(empty),false,'shared attachment predicate rejects unpaid player rolls');
context.Combat.deps.player=partial;
assert.equal(escape(partial),false,'shared attachment predicate rejects partially funded rolls');
context.Combat.deps.player=full;
assert.equal(escape(full),true,'shared attachment predicate accepts the paid roll');
context.Combat.deps.player=enhanced;
assert.equal(escape(enhanced),true,'shared attachment predicate accepts enhanced payment');
const npc={dodging:true};
assert.equal(escape(npc),true,'NPC dodge behavior unaffected');
const stationaryNpc={dodging:false,dodgeT:0,_enemyDodge:false};
assert.equal(escape(stationaryNpc),false,'idle NPC cannot trigger detach');
const head=fs.readFileSync('docs/js/combat/combat-maskbound-headtaker.js','utf8');
const roots=fs.readFileSync('docs/js/dev-hachutu-ruin.js','utf8');
assert(head.includes('validEscapeDodge(state.target)'), 'Headtaker landing delegates to funded dodge predicate');
assert(roots.includes('hostDodgeEscapes?.(deps.player)'), 'root hands reuse the same predicate');
assert(roots.includes('!tear?.active?.()'), 'an exhausted roll across the labyrinth boundary cannot cancel an ongoing tear');
console.log('PASS grapple dodge payment: full/partial/zero/enhanced, Headtaker/root integration, NPC compatibility and boundary safety');
