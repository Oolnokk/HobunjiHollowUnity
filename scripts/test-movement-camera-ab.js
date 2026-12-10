'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('docs/js/base-cost-ab.js', 'utf8');

async function test() {
  let now = 0, id = 0, observer = null, timer = null; // Deterministic scheduler and one-shot watchdog.
  const listeners = new Map();
  const pose = x => ({tx:x,ty:0,tz:0,x,y:8,z:12,qx:0,qy:0,qz:0,qw:1,lx:x,ly:0,lz:0,near:.1,fov:42});
  let player = {valid:true,area:'zone',mode:'default',tileSize:55,x:0,y:0,lunging:false,attack:null,camera:pose(0)};
  const originalRender = () => { now += 5; };
  const win = {
    __hobunjiFurnitureDebug: {movementABState: () => ({...player,camera:{...player.camera}})},
    WorldRenderPipeline: {renderFrame:originalRender},
    RuntimeFrameScheduler: {registerTimingObserver(o) { if(observer)return null; observer=o; return () => { if(observer===o)observer=null; }; }},
    devicePixelRatio:1.575,
  };
  const document = {readyState:'loading',hidden:false,addEventListener:(k,v)=>listeners.set(k,v),removeEventListener:(k,v)=>{if(listeners.get(k)===v)listeners.delete(k);}};
  const context = {window:win,document,performance:{now:()=>now},setTimeout:fn=>{timer=fn;return 1;},clearTimeout:()=>{timer=null;},console};
  vm.runInNewContext(source,context);
  const api=win.BaseCostAB;
  const messages=[];
  const pending=api.runMovement({onProgress:m=>messages.push(m)});
  function frame(move=0,lunging=false) {
    const o=observer; now+=10; o?.beginFrame(now,++id);
    player.x+=move; player.lunging=lunging; player.attack=lunging?'Forehand Swing':null;
    const override=api.movementCameraSample(lunging);
    player.camera=override?{...override}:pose(player.x/55);
    win.WorldRenderPipeline.renderFrame(now);
    now+=2; o?.driver(7,true); o?.endFrame();
    return override;
  }
  for(let i=0;i<12;i++) frame();
  assert.match(messages.at(-1),/Normal:/);
  frame(55,true); frame(55,true); frame(55,false);
  for(let i=0;i<5;i++)frame(); // Six recovery frames including the final movement frame.
  for(let i=0;i<12;i++)frame();
  assert.match(messages.at(-1),/Stationary:/);
  for(let i=0;i<8;i++)frame();
  const first=frame(); // Transition + first replay warm-up must use the pre-lunge pose.
  assert.equal(first.x,0);
  for(let i=0;i<11;i++)frame();
  assert.match(messages.at(-1),/Camera only:/);
  for(let i=0;i<8;i++)frame();
  for(let i=0;i<12;i++)frame();
  assert.match(messages.at(-1),/Player only:/);
  const frozen=frame(55,true);
  assert.equal(frozen.x,3);
  assert.equal(frame(55,true).x,3);
  assert.equal(frame(55,false).x,3);
  for(let i=0;i<5;i++)assert.equal(frame().x,3);
  frame(); // Finalize the last measured interval and release the camera before this frame's draw.
  const report=await pending;
  assert.equal(report.variants.normal.frames,8);
  assert.equal(report.variants.normal.playerTravelPx,165);
  assert.equal(report.variants.cameraOnly.playerTravelPx,0);
  assert.equal(report.variants.cameraOnly.cameraTravelTiles,3);
  assert.equal(report.variants.playerOnly.cameraTravelTiles,0);
  assert.equal(report.variants.playerOnly.playerTravelPx,165);
  assert.equal(report.variants.stationary.cameraTravelTiles,0);
  assert.equal(report.warnings.length,0);
  assert.equal(observer,null); assert.equal(timer,null);
  assert.equal(win.WorldRenderPipeline.renderFrame,originalRender);
  assert.equal(api.movementCameraSample(true),null);
  assert.equal(api.isRunning(),false);
  const cancelled=api.runMovement();
  api.cancelMovement('fixture cancellation');
  await assert.rejects(cancelled,/fixture cancellation/);
  assert.equal(observer,null); assert.equal(timer,null);
  assert.equal(win.WorldRenderPipeline.renderFrame,originalRender);
  const invalid=api.runMovement(); player.area='other'; frame();
  await assert.rejects(invalid,/Area, camera mode/);
  assert.equal(observer,null);
  player.area='zone';
  const busy=()=>{}; observer=busy;
  await assert.rejects(api.runMovement(),/observer is busy/);
  assert.equal(observer,busy); assert.equal(api.isRunning(),false);
  console.log('PASS guided movement camera benchmark: matched windows, replay, frozen camera and cleanup');
}
test().catch(error=>{console.error(error);process.exitCode=1;});
