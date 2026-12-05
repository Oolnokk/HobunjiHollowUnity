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
  const document = { addEventListener(name,fn){const list=events.get(name)||[]; list.push(fn);events.set(name,list);},
    createElement(){return {};}, getElementById(){return null;}, head:{appendChild(){}} };
  let onRead, selected, tick, gate, canFly=true, area='farm', rigDisposals=0, flaps=0, toasts=0;
  const window = {
    __hobunjiPlayerProfile:{characterId:'c',worldId:'w',gearInventory:JSON.parse(storage.value).characters[0].gearInventory},
    localStorage:storage, document, ActorRegistry:{getLocalPlayer(){return {x:64,y:128};}},
    RuntimeFrameScheduler:{register(_,fn,options){tick=fn;gate=options.when;assert.equal(options.phase,'pre-render');}},
    SpriteRecolor:{getRecoloredCanvas:async()=>({width:32,height:32})},
    PingdortRegistration:{createRig:async()=>({root:new Mesh(),update(_,pose){assert.equal(pose,'flap');flaps++;},dispose(){rigDisposals++;}})},
    HobunjiSpritePngSurface:{makeCanvasTexture(){return {dispose(){}};},makeMaterial(){return {dispose(){}};}},
    TownProposals:{openMail(letters,id,callback){assert.equal(letters.length,2);selected=id;onRead=callback;return true;}},
  };
  const context = vm.createContext({window,document,performance:{now:()=>10000},console});
  for (const path of ['docs/js/key-item-system.js','docs/js/mail-delivery.js']) vm.runInContext(fs.readFileSync(path,'utf8'),context);
  const mail=window.MailDelivery, keys=window.KeyItemSystem;
  definitions.forEach(letter=>assert.equal(mail.register(letter),true));
  mail.init({THREE:{Vector3:Vec,Mesh,PlaneGeometry:Geometry,DoubleSide:2},TILE:64,camera:{quaternion:{}},
    getArea:()=>area,getScene:()=>scene,getPlayerWorldY:()=>0,getPlayerGroundY:()=>0,canFly:()=>canFly,showToast(){toasts++;}});
  return {window,mail,keys,scene,gate:()=>gate(),frame:()=>tick({deltaMs:80}),setArea:value=>area=value,setCanFly:value=>canFly=value,
    selected:()=>selected,read:id=>onRead(id),metrics:()=>({rigDisposals,flaps,toasts})};
}
async function settle(){for(let i=0;i<10;i++) await Promise.resolve();}
(async()=>{
  let f=fixture();
  assert.equal(f.gate(),false,'idle scheduler has no work');
  assert.equal(f.mail.register({id:'bad space',title:'Bad',from:'X',body:'Text'}),false);
  assert.equal(f.mail.register(definitions[0]),false,'duplicate authored IDs are rejected');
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
  f.setCanFly(true); f.frame(); await settle(); assert.equal(f.scene.children.size,2);
  f.setArea('another-farm'); f.setCanFly(false); f.frame(); assert.equal(f.scene.children.size,0);
  assert.equal(f.keys.has('mail:first'),false,'area change does not prematurely grant mail');
  f.setCanFly(true); f.frame(); await settle();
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
  console.log('Mail: durable queue, cancelled/retried flight, exactly-once grant, persistent unread state passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
