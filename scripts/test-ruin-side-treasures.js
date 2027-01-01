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
  assert(sides.length<=4);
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

// Every variant turns up, and the rope rooms' pits leave only the doorway bank.
const variants=new Set();
for(let seed=1;seed<=60;seed++){
  const plan=Plan.compose({...Plan.tierOptions('lich'),tier:'lich',seed,theme:'kanthic'});
  for(const room of plan.floors.flatMap(floor=>floor.wings.flatMap(wing=>wing.sideRooms||[]))){
    variants.add(room.variant);
    if(!room.pitBank)continue;
    const pit=Challenges.ropePitForRoom(room,room.entrySide),space=Side.frame(room);
    const at=u=>space.at(u);
    assert(!pit.contains(at(2.5).x,at(2.5).z),'doorway bank stays solid');
    assert(pit.contains(at(3.5).x,at(3.5).z)&&pit.contains(at(space.length-.5).x,at(space.length-.5).z));
  }
}
assert.deepEqual([...variants].sort(),['cubes','obelisk','pump','tower']);

// The obelisk's rings are independent and never start aligned.
for(let seed=0;seed<50;seed++)assert(!Side.solvedStates(Side.scramble(seed,Side.RING_LINKS)));

// Both rope perches need a pumped swing: the best release at one push falls short, a pumped one lands.
const Rope=require('../docs/js/rope-core.js'),Geometry=require('../docs/js/ruin-rope-geometry.js');
const lands=(amp,variant)=>{
  const perch=Side.perchFor(variant,11),length=Geometry.ROPE_LENGTH,g=Rope.GRAVITY;
  for(let i=0;i<=80;i++){
    const angle=amp*i/80,omega=Math.sqrt(Math.max(0,2*g/length*(Math.cos(angle)-Math.cos(amp))));
    const x=Math.sin(angle)*length,y=Side.ANCHOR_RISE-Math.cos(angle)*length;
    const vx=Math.cos(angle)*length*omega,vy=Math.sin(angle)*length*omega+Rope.RELEASE_KICK;
    const disc=vy*vy+2*g*(y-Side.PERCH_TOP);
    if(disc<0)continue;
    const reach=Side.ANCHOR_U+x+vx*(vy+Math.sqrt(disc))/g;
    if(reach>=perch.u0&&reach<=perch.u1)return true;
  }
  return false;
};
for(const variant of ['pump','tower']){
  assert(!lands(.9,variant),variant+': a weak swing falls short');
  assert(lands(1.2,variant),variant+': a pumped swing reaches the perch');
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
