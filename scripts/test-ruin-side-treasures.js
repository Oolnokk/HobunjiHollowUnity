// Optional tier-ruin treasure: side rooms in the plan, their doors, and the turning-stone rules.
const assert=require('node:assert');
const Plan=require('../docs/js/ruin-layer-plan.js');
const Rooms=require('../docs/js/ruin-room-system.js');
const Challenges=require('../docs/js/ruin-layer-challenges.js');
const Side=require('../docs/js/ruin-side-treasures.js');
const Secrets=require('../docs/js/ruin-hidden-secrets.js');

let built=0,plans=0;
for(const tier of ['cave','hole','lich'])for(let seed=1;seed<=40;seed++){
  const plan=Plan.compose({...Plan.tierOptions(tier),tier,seed,theme:'hronal'});
  assert(plan.ok,tier+' '+seed+' plan stays valid');
  plans++;
  const sides=plan.floors.flatMap(floor=>floor.wings.flatMap(wing=>wing.sideRooms||[]));
  built+=sides.length;
  assert(sides.length<=3);
  for(const floor of plan.floors){
    const all=floor.wings.flatMap(wing=>[...wing.rooms,...(wing.sideRooms||[])]);
    for(const a of all)for(const b of all){
      if(a!==b)assert(!(a.x<b.x+b.w&&a.x+a.w>b.x&&a.z<b.z+b.d&&a.z+a.d>b.z),'rooms never overlap: '+a.id+' '+b.id);
    }
  }
  const layout=Rooms.planRooms(plan,Challenges.ropePitForRoom);
  assert.deepEqual(layout.errors,[]);
  for(const room of sides)assert.equal(layout.doors.find(door=>door.roomId===room.id).initiallyLocked,false);
}
assert(built>plans,'most ruins get side rooms, got '+built+' across '+plans);

for(let seed=0;seed<200;seed++){
  const start=Side.scramble(seed);
  assert(!Side.solvedStates(start),'never starts solved');
  const seen=new Set([start.join('')]),queue=[start];
  let solvable=false;
  while(queue.length&&!solvable){
    const states=queue.shift();
    for(let control=0;control<4;control++){
      const next=Side.applyMove(states,control);
      if(Side.solvedStates(next)){solvable=true;break;}
      if(!seen.has(next.join(''))){seen.add(next.join(''));queue.push(next);}
    }
  }
  assert(solvable,'legal scramble '+seed+' is solvable');
}

// Tier ruins ask for no corner caches: a room that would roll only a chest rolls nothing.
let caches=0;
for(let seed=1;seed<=60;seed++){
  const room={id:'r',kind:'challenge-room',challenge:'pressurePlate',x:0,z:0,w:16,d:16,y:0};
  const spec=Secrets.planForRoom(room,seed,'hronal');
  if(!spec?.kind||spec.babies)continue;
  caches++;
  assert.equal(Secrets.create({room,seed,theme:'hronal',chestCaches:false,parent:{add(){}},THREE:{Group:function(){}}}),null);
}
assert(caches>0);
console.log('PASS ruin side treasures:',built,'side rooms across',plans,'plans');
