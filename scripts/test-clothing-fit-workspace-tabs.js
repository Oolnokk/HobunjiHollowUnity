// Run the real navigation module against a lightweight DOM with existing core handlers.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../docs/tools/clothing-species-fit/workspace-tabs.js'),'utf8');
function el(data={}){
 const classes=new Set(),handlers={};
 return {dataset:data,hidden:false,open:false,attributes:{},classList:{toggle(name,on){if(on)classes.add(name);else classes.delete(name);},contains:name=>classes.has(name)},
  addEventListener(name,fn){handlers[name]=fn;},fire(name){handlers[name]?.();},setAttribute(name,value){this.attributes[name]=value;}};
}
const keys=['fit','contour','hood','band','wind','patch','overlay','recipes','files'];
const buttons=keys.map(fitTab=>el({fitTab}));
const sections=keys.map(fitTabs=>el({fitTabs}));
const shared=el({fitTabs:'all'}),plane=el({fitTabs:'fit hood band recipes files'});
const ids={fitRegionField:el(),fitHeadPlaneField:plane,fitRegion:el(),fitWorkspaceDescription:el(),fitPreviewTitle:el(),windMaskDetails:el()};
const doc={body:el(),querySelectorAll:s=>s==='[data-fit-tab]'?buttons:[...sections,shared,plane],getElementById:id=>ids[id]||null};
const host={document:doc,addEventListener(){}};
vm.runInNewContext(source,host);
const A=host.HobunjiFitWorkspaces;
let region='body',mode='quad',regionChanges=0,modeChanges=0,activeChanges=[];
const nav=A.mount({getRegion:()=>region,getMode:()=>mode,setRegion:r=>{region=r;regionChanges++;},setMode:m=>{mode=m;modeChanges++;},onWorkspaceChange:key=>activeChanges.push(key)});
assert.equal(nav.getActive(),'fit');assert.equal(mode,'quad');assert.equal(regionChanges,0);
function visible(key){return !sections[keys.indexOf(key)].classList.contains('fit-tab-off');}
assert(visible('fit'));assert(!visible('wind'));assert(ids.fitHeadPlaneField.hidden);
buttons[2].fire('click');assert.equal(region,'headwear');assert.equal(mode,'hole');assert(visible('hood'));assert(!visible('fit'));assert(!ids.fitHeadPlaneField.hidden);
assert(ids.fitRegionField.classList.contains('fit-tab-off'));
mode='pin';nav.activate('wind');assert.equal(mode,'pin');assert(ids.windMaskDetails.open);assert(visible('wind'));assert(!visible('hood'));
nav.activate('fit');assert.equal(region,'body');assert.equal(mode,'quad');assert(!ids.windMaskDetails.open);
nav.activate('hood');assert.equal(mode,'pin');assert.equal(region,'headwear');
nav.activate('contour');assert.equal(mode,'protect');assert.equal(region,'body');
nav.activate('files');assert.equal(mode,'preview');assert(visible('files'));assert(!visible('contour'));assert(!shared.classList.contains('fit-tab-off'));
nav.activate('band');assert.equal(mode,'headband');assert.equal(region,'headwear');
nav.activate('band');assert.equal(activeChanges.filter(k=>k==='band').length,1);
assert.equal(doc.body.dataset.fitWorkspace,'band');
assert.equal(buttons.filter(b=>b.attributes['aria-pressed']==='true').length,1);
assert.equal(A.initialTab('rear-paint'),'band');
assert.equal(A.initialTab('protect'),'contour');
console.log('Clothing fitter workspace navigation tests passed');
