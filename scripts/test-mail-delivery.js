// Real KeyItemSystem + MailDelivery persistence and flight lifecycle, with only browser/Three boundaries stubbed.
'use strict';
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const definitions = [{ id:'first', title:'First', from:'A', body:'Hello' }, { id:'second', title:'Second', from:'B', body:'World' }];
const storage = { value: JSON.stringify({ characters:[{id:'c',gearInventory:{keyItems:[]}}], worlds:[{id:'w',keyItems:[]}] }),
  getItem(){return this.value;}, setItem(_,value){this.value=value;} };
class Vec {
  constructor(){this.set(0,0,0);}
  set(x,y,z){Object.assign(this,{x,y,z}); return this;}
  copy(v){return this.set(v.x,v.y,v.z);}
}
class Mesh {
  constructor(geometry,material){Object.assign(this,{geometry,material,position:new Vec(),quaternion:{copy(){}},scale:{setScalar(){}}});}
  removeFromParent(){this.parent?.children.delete(this);this.parent=null;}
  rotateZ(){}
}
class Geometry {dispose(){}}
function fixture(){
  const events = new Map(), scene = {children:new Set(),add(object){this.children.add(object);object.parent=this;}};
  const devButton = {}; // The actual developer repeat-delivery handler is exercised below.
  const document = { addEventListener(name,fn){const list=events.get(name)||[]; list.push(fn);events.set(name,list);},
    createElement(){return {};}, getElementById(id){return id==='devMailBtn'?devButton:null;}, head:{appendChild(){}} };
  let onRead, selected, openedBody, tick, gate, canFly=true, area='farm', rigDisposals=0, flaps=0, toasts=0, now=10000;
  const defaultRig=()=>({root:new Mesh(),update(_,pose){assert.equal(pose,'flap');flaps++;},dispose(){rigDisposals++;}});
  let rigFactory=defaultRig; // Injectable asynchronous boundary for superseded-load regression.
  const window = {
    __hobunjiPlayerProfile:{characterId:'c',worldId:'w',gearInventory:JSON.parse(storage.value).characters[0].gearInventory},
    localStorage:storage, document, ActorRegistry:{getLocalPlayer(){return {x:64,y:128};}},
    RuntimeFrameScheduler:{register(_,fn,options){tick=fn;gate=options.when;assert.equal(options.phase,'pre-render');}},
    SpriteRecolor:{getRecoloredCanvas:async()=>({width:32,height:32})},
    PingdortRegistration:{createRig:async()=>rigFactory()},
    HobunjiSpritePngSurface:{makeCanvasTexture(){return {dispose(){}};},makeMaterial(){return {dispose(){}};}},
    TownProposals:{openMail(letters,id,callback){const letter=letters.find(entry=>entry.id===id);assert.ok(letter);openedBody=letter.body;selected=id;onRead=callback;return true;}},
  };
  const context = vm.createContext({window,document,performance:{now:()=>now},console});
  for (const path of ['docs/js/key-item-system.js','docs/js/mail-delivery.js']) vm.runInContext(fs.readFileSync(path,'utf8'),context);
  const mail=window.MailDelivery, keys=window.KeyItemSystem;
  definitions.forEach(letter=>assert.equal(mail.register(letter),true));
  mail.init({THREE:{Vector3:Vec,Mesh,PlaneGeometry:Geometry,DoubleSide:2},TILE:64,camera:{quaternion:{}},
    getArea:()=>area,getScene:()=>scene,getPlayerWorldY:()=>0,getPlayerGroundY:()=>0,canFly:()=>canFly,isDevMode:()=>true,showToast(){toasts++;}});
  return {window,mail,keys,scene,gate:()=>gate(),frame:()=>{now+=80;tick({deltaMs:80});},advance:ms=>{now+=ms;},setArea:value=>area=value,setCanFly:value=>canFly=value,
    selected:()=>selected,openedBody:()=>openedBody,read:id=>onRead(id),metrics:()=>({rigDisposals,flaps,toasts}),setRigFactory:fn=>{rigFactory=fn||defaultRig;},
    ready:()=>{for(const fn of events.get('hobunjiPlayerReady')||[])fn();},sendDev:()=>devButton.onclick()};
}
async function settle(){for(let i=0;i<10;i++) await Promise.resolve();}
(async()=>{
  let f=fixture();
  assert.equal(f.gate(),false,'idle scheduler has no work');
  assert.equal(f.mail.register({id:'bad space',title:'Bad',from:'X',body:'Text'}),false);
  assert.equal(f.mail.register(definitions[0]),false,'duplicate authored IDs are rejected');
  assert.equal(f.mail.register({id:'blank',title:'Blank',from:'Hunundi',body:''}),true,'empty authored placeholder is valid');
  assert.equal(f.mail.register({id:'missing',title:'Missing',from:'Hunundi'}),false,'body must still be a string');
  assert.equal(f.mail.send('unknown').ok,false);
  assert.equal(f.mail.send('first').queued,true);
  assert.equal(f.mail.send('first').queued,false);
  assert.equal(f.keys.has('mail:first'),false,'queued mail is not owned until arrival');
  assert.equal(f.keys.definitionFor('mail-pending:first').hidden,true);
  assert.equal(f.keys.definitionFor('mail-read:first').hidden,true);
  assert.equal(f.mail.open('first'),false);
  // Reload while queued: reconstruct from actual saved key items, then defer indoors.
  f=fixture(); assert.equal(f.mail.snapshot().queued.join(','),'first');
  f.setCanFly(false); f.frame(); await settle(); assert.equal(f.scene.children.size,0);
  assert.equal(f.mail.snapshot().deferred,1);
  f.setCanFly(true); f.frame(); await settle(); assert.equal(f.scene.children.size,0,'deferred eligibility checks are bounded');
  f.advance(250); f.frame(); await settle(); assert.equal(f.scene.children.size,2);
  f.setArea('another-farm'); f.setCanFly(false); f.frame(); assert.equal(f.scene.children.size,0);
  assert.equal(f.keys.has('mail:first'),false,'area change does not prematurely grant mail');
  f.setCanFly(true); f.advance(250); f.frame(); await settle();
  for(let i=0;i<40;i++) f.frame();
  assert.equal(f.keys.has('mail:first'),true); assert.equal(f.keys.has('mail-pending:first'),false);
  assert.equal(f.scene.children.size,0); assert.equal(f.metrics().toasts,1); assert(f.metrics().flaps>0);
  assert.equal(f.mail.send('first').queued,false);
  assert.equal(f.mail.send('second').queued,true); f.frame(); await settle();
  for(let i=0;i<40;i++) f.frame();
  assert.equal(f.keys.definitionFor('mail:first').isUnread(),true);
  assert.equal(f.mail.open('first'),true); assert.equal(f.selected(),'first');
  f.read('first'); assert.equal(f.keys.definitionFor('mail:first').isUnread(),false);
  assert.equal(f.keys.definitionFor('mail:second').isUnread(),true);
  f=fixture(); assert.equal(f.mail.snapshot().unread.join(','),'second','read state survives reload');
  assert.equal(f.mail.open('second'),true); f.read('second');
  assert.equal(f.mail.snapshot().unread.length,0);
  assert.equal(f.mail.received().length,2,'Read letters remain in the key item collection');
  // A failed rig load from a superseded readiness generation must not deliver its old request.
  const third={id:'third',title:'Third',from:'C',body:'Again'};
  assert.equal(f.mail.register(third),true);
  assert.equal(f.mail.send('third').queued,true);
  let rejectOld;
  f.setRigFactory(()=>new Promise((_,reject)=>{rejectOld=reject;}));
  f.frame(); await settle(); assert.equal(typeof rejectOld,'function');
  f.ready(); rejectOld(new Error('Old presentation failed')); await settle();
  assert.equal(f.keys.has('mail:third'),false,'obsolete failure cannot grant a letter');
  assert.equal(f.keys.has('mail-pending:third'),true);
  f.setRigFactory(null); f.frame(); await settle();
  for(let i=0;i<40;i++) f.frame();
  assert.equal(f.keys.has('mail:third'),true,'current request still delivers');
  // Simulate grant succeeded, pending-marker cleanup failed: dev repeat must recover.
  f.keys.grant('mail:dev-courier-test'); f.keys.grant('mail-pending:dev-courier-test');
  f.sendDev();
  assert.equal(f.keys.has('mail:dev-courier-test'),false);
  assert.equal(f.keys.has('mail-pending:dev-courier-test'),true);
  const series = {id:'hunundi-adoption',title:'Letter from Father Hunundi',from:'Father Hunundi Hodu',body:''};
  assert.equal(f.mail.registerSeries(series),true);
  assert.equal(f.mail.sendSeries(series.id,'world-112').queued,true);
  assert.equal(f.mail.sendSeries(series.id,'world-112').queued,false);
  assert.equal(f.mail.sendSeries(series.id,'world-280').queued,true,'each dream has a separate letter');
  f=fixture(); assert.equal(f.mail.registerSeries(series),true);
  assert.ok(f.mail.snapshot().queued.includes('hunundi-adoption-world-112'));
  assert.ok(f.mail.snapshot().queued.includes('hunundi-adoption-world-280'));
  assert.equal(f.keys.definitionFor('mail:hunundi-adoption-world-112').label,series.title);
  // Deliver the pending dev letter and both repeatable story letters using the real courier.
  for (let i=0;i<3;i++) {
    f.frame(); await settle();
    for(let j=0;j<40;j++) f.frame();
  }
  const firstAdoption='hunundi-adoption-world-112', secondAdoption='hunundi-adoption-world-280';
  assert.equal(f.keys.has('mail:'+firstAdoption),true);
  assert.equal(f.keys.has('mail:'+secondAdoption),true);
  assert.equal(f.mail.open(firstAdoption),true);
  assert.equal(f.openedBody(),'','reader receives the genuinely empty authored body');
  f.read(firstAdoption);
  f=fixture(); assert.equal(f.mail.registerSeries(series),true);
  assert.equal(f.mail.open(firstAdoption),true,'received series mail is reconstructed after reload');
  assert.equal(f.openedBody(),'');
  assert.equal(f.keys.definitionFor('mail:'+firstAdoption).isUnread(),false);
  assert.equal(f.keys.definitionFor('mail:'+secondAdoption).isUnread(),true,'reading one adoption letter never marks another read');
  console.log('Mail: durable queue, bounded retry, superseded loads, exactly-once grant, unread state and repeatable dev and story mail passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
