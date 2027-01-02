'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');

class Node {
  constructor(tag) {
    this.tagName=tag.toUpperCase(); this.children=[]; this.attrs={}; this.style={}; this.listeners={};
    this.className=''; this.textContent=''; this.disabled=false; this.value=''; this.parentElement=null;
    this.classList={contains:c=>this.className.split(' ').includes(c),add:c=>{if(!this.classList.contains(c))this.className+=' '+c;},toggle:(c,yes)=>{this.className=this.className.split(' ').filter(v=>v!==c).concat(yes?[c]:[]).join(' ');}};
  }
  get isConnected(){return this===body||this===head||!!this.parentElement?.isConnected;}
  get options(){return this.children.filter(n=>n.tagName==='OPTION');}
  get selectedOptions(){return this.options.filter(n=>n.value===this.value);}
  append(...nodes){nodes.forEach(node=>this.appendChild(node));}
  appendChild(node){node.parentElement=this;this.children.push(node);return node;}
  after(node){const parent=this.parentElement;node.parentElement=parent;parent.children.splice(parent.children.indexOf(this)+1,0,node);}
  replaceChildren(...nodes){this.children.forEach(node=>node.parentElement=null);this.children=[];this.append(...nodes);}
  remove(){if(this.parentElement){this.parentElement.children=this.parentElement.children.filter(n=>n!==this);this.parentElement=null;}}
  setAttribute(k,v){this.attrs[k]=String(v);}
  getAttribute(k){return this.attrs[k]??null;}
  addEventListener(k,fn){(this.listeners[k]||=[]).push(fn);}
  dispatchEvent(event){event.target=this;this['on'+event.type]?.(event);for(const f of this.listeners[event.type]||[])f(event);}
  focus(){document.activeElement=this;}
  scrollIntoView(){}
  click(){if(!this.disabled)this.onclick?.();}
}
const body=new Node('body'),head=new Node('head');
function walk(node){return [node,...node.children.flatMap(walk)];}
function byClass(cls){return walk(body).filter(n=>n.classList.contains(cls));}
const document={body,head,activeElement:null,createElement:tag=>new Node(tag),getElementById:id=>[...walk(body),...walk(head)].find(n=>n.id===id),addEventListener(){},removeEventListener(){}};
const dyes=[
  {id:'red',label:'Red',hex:'#ff0000',group:'cloth',hueFamily:'Red',sortOrder:1},
  {id:'blue',label:'Blue',hex:'#0000ff',group:'cloth',hueFamily:'Blue',sortOrder:1},
  {id:'locked',label:'Unowned green',hex:'#00ff00',group:'cloth'},
  {id:'wood',label:'Oak',hex:'#995522',group:'varnish'},
];
const owned=new Set(['red','blue','wood']);
const motifs={ring:{motifDataUrl:'data:ring',frameShape:'triangle',frameScale:.6},custom:{motifDataUrl:'data:custom',frameX:14}};
const rendered=[];
const window={DyeSystem:{getCatalog:()=>dyes,getById:id=>dyes.find(d=>d.id===id),owns:id=>owned.has(id),ensureCollection(){}},
  PatternLibrary:{getById:id=>motifs[id]},ClothingWeavingSystem:{async renderPatternFrameThumbnail(pattern){rendered.push(pattern);return new Node('canvas');}}};
const Event=class {constructor(type){this.type=type;}};
vm.runInNewContext(fs.readFileSync('docs/js/choice-palette.js','utf8'),{window,document,Event,setTimeout,console});
const api=window.GameChoicePalette;
const option=(id,label)=>Object.assign(new Node('option'),{value:id,textContent:label});
const select=new Node('select');select.append(option('red','Red'),option('blue','Blue'),option('locked','Locked'));select.value='red';body.append(select);
let changes=0;select.onchange=()=>changes++;
api.bindDye(select,{title:'Ink'});
assert.equal(select.hidden,true);
assert.notEqual(select.getAttribute('data-no-select-stepper'),null);
let trigger=byClass('game-choice-trigger')[0];
trigger.click();
assert.equal(api.isOpen(),true);
assert.deepEqual(byClass('dye-swatch').map(n=>n.title),['Red','Blue'],'owned applicable dyes only, not other material or locked colors');
byClass('dye-swatch')[1].click();
assert.equal(select.value,'red','pending choice is not committed');
byClass('dye-panel-actions')[0].children[0].click();
assert.equal(select.value,'red');assert.equal(changes,0);
trigger.click();byClass('dye-swatch')[1].click();
owned.delete('blue');byClass('dye-panel-actions')[0].children[1].click();
assert.equal(changes,0,'revalidate ownership at Apply');
api.close();owned.add('blue');
trigger.click();byClass('dye-swatch')[1].click();byClass('dye-panel-actions')[0].children[1].click();
assert.equal(select.value,'blue');assert.equal(changes,1);assert.equal(api.isOpen(),false);
assert.equal(document.activeElement,trigger,'focus returns to the trigger');

const patternSelect=new Node('select');patternSelect.append(option('','None'),option('ring','Ring'),option('__custom','Saved custom'));
patternSelect.value='__custom';body.append(patternSelect);
api.bindPattern(patternSelect,{title:'Pattern',getPattern:id=>id==='__custom'?motifs.custom:motifs[id]});
trigger=byClass('game-choice-trigger')[1];trigger.click();
assert.deepEqual(byClass('game-choice-name').map(n=>n.textContent),['None','Ring','Saved custom']);
assert.equal(byClass('game-choice-frame').length,3);
assert.equal(rendered[0],motifs.ring,'actual existing frame snapshot is passed to the thumbnail renderer, not redrawn');
byClass('game-choice-card')[1].click();byClass('dye-panel-actions')[0].children[1].click();
assert.equal(patternSelect.value,'ring');
assert.equal(api.debug().lastChoice.id,'ring');
patternSelect.disabled=true;api.refresh(patternSelect);assert.equal(trigger.disabled,true);

const frameSource=fs.readFileSync('docs/js/clothing-weaving-system.js','utf8');
assert.match(frameSource,/if \(frameThumbnail\)[\s\S]{0,1300}drawCell\(context, adjustedSrc\)/,'thumbnail uses canonical cropped cell path');
assert.match(frameSource,/return buildPatternMaskAsync\(96,96,pattern,motif,null,true\)/);
assert.doesNotMatch(fs.readFileSync('docs/js/pattern-authoring.js','utf8'),/GameChoicePalette/,'shared authoring UI is unchanged');
console.log('Palette ownership, cancellation, focus, framed patterns and controller opt-out passed.');
