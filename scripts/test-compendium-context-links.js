#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('docs/js/compendium-context-links.js', 'utf8');
const compendium = fs.readFileSync('docs/js/compendium-ui.js', 'utf8');
assert.match(compendium, /createEffectCard: id =>/);
assert.match(compendium, /compendium-context-links\.js/);

const document = { readyState:'loading', activeElement:null, addEventListener() {} };
class Element {
  constructor(tag='div') {
    this.tagName=tag.toUpperCase(); this.children=[]; this.parentElement=null;
    this.attributes={}; this.dataset={}; this.style={}; this.className='';
    this.hidden=false; this.isConnected=true; this.events={}; this.textContent='';
    this.scrollHeight=0; this.scrollWidth=0; this.clientHeight=0; this.clientWidth=0;
    this.scrollTop=0; this.scrollLeft=0; this.focusCount=0;
    this.classList={contains:key=>this.className.split(/\s+/).includes(key)};
  }
  setAttribute(k,v){this.attributes[k]=v;}
  getAttribute(k){return this.attributes[k]||null;}
  append(...nodes){for(const node of nodes)this.appendChild(node);}
  appendChild(node){node.parentElement=this;this.children.push(node);return node;}
  replaceChildren(...nodes){this.children=[];this.append(...nodes);}
  addEventListener(name,fn){(this.events[name]||=[]).push(fn);}
  focus(){document.activeElement=this;this.focusCount++;}
  closest(selector){
    if(selector==='.mp-pane')for(let node=this;node;node=node.parentElement)if(node===pane)return pane;
    return null;
  }
  querySelector(selector){
    if(this===menu){
      if(selector==='.mp-body')return body;
      if(selector==='.mp-pane.active')return pane;
      if(selector==='.mp-tab.active')return tab;
    }
    return selector==='.compendium-entry-title' ? this.entryTitle||null : null;
  }
  querySelectorAll(){return [];}
}
const menu=new Element();menu.className='open';
const body=new Element(),pane=new Element(),tab=new Element('button'),link=new Element('span');
pane.className='mp-pane active';pane.scrollHeight=700;pane.clientHeight=100;pane.scrollTop=47;
tab.dataset.mpanel='loadout';pane.appendChild(link);document.activeElement=link;
document.createElement=tag=>new Element(tag);
document.createDocumentFragment=()=>new Element('fragment');
document.getElementById=id=>id==='menuPanel'?menu:null;
document.head=new Element('head');document.documentElement=new Element('html');
const ResourceSystem={
  AFFLICTIONS:{bleedingHealth:{name:'Bleeding Health'},woundedStamina:{name:'Wounded Stamina'},poisonedHealth:{name:'Poisoned Health'},poisonedStamina:{name:'Poisoned Stamina'}},
  TIMED_DEBUFFS:{heavy:{name:'Heavy'},exposed:{name:'Exposed'},lingering:{name:'Lingering'}},
};
const opened=[]; // Ensures no synthetic discovery writes occur when opening a reference.
const window={
  ResourceSystem,addEventListener(){},
  CompendiumUI:{createEffectCard(id){
    const def=ResourceSystem.AFFLICTIONS[id]||ResourceSystem.TIMED_DEBUFFS[id];
    if(!def)return null;
    opened.push(id);
    const card=new Element('article');card.entryTitle={textContent:def.name};return card;
  }},
};
class MutationObserver{observe(){}disconnect(){}}
vm.runInNewContext(source,{window,document,MutationObserver,requestAnimationFrame:callback=>callback()});
const api=window.CompendiumContextLinks;
assert(api.__test.rebuildMatcher());
const match=text=>Array.from(api.__test.effectMentions(text),row=>row.id).join(',');
assert.equal(match('Bleeding Health and Wounded Stamina'), 'bleedingHealth,woundedStamina');
assert.equal(match('Adds Bleeding and Lingering stacks'), 'bleedingHealth,lingering');
assert.equal(match('adds bleeding health and exposed stacks'), 'bleedingHealth,exposed', 'status links ignore capitalization without changing effect identity');
assert.equal(match('heavy attacks cause exposed'), 'exposed', 'lowercase Heavy attacks are not misidentified as a status');
assert.equal(match('A heavy metal tool applies exposed'), 'exposed', 'ordinary lowercase heavy adjectives must not link');
assert.equal(match('Adds heavy stacks'), 'heavy', 'contextual lowercase Heavy debuff names remain discoverable');
assert.equal(match('Poisoned and Poisoned Health'), 'poisonedHealth');
assert.equal(match('Current equipment and Guardian companions'), '', 'generic adjectives must never become status hyperlinks');
assert.equal(match('Heavy attacks cause Exposed; Heavy debuff slows movement'), 'exposed,heavy');
assert.equal(match('BleedingHealth and Woundedness'), '');
assert.equal(api.openEffect('noSuchEffect',link),false);
assert.equal(api.install(),true);
assert.equal(api.openEffect('bleedingHealth',link),true);
assert.equal(api.debug().active,true);
const modal=menu.children.find(node=>node.id==='compendiumQuickReference');
assert(modal&&!modal.hidden);
const back=modal.children[0].children[2].children[0];
assert.match(back.textContent,/Return to Loadout/);
assert.equal(api.openEffect('lingering',link),true);
assert.deepEqual(Array.from(api.debug().history),['bleedingHealth','lingering']);
back.events.click[0]();
assert.deepEqual(Array.from(api.debug().history),['bleedingHealth']);
pane.scrollTop=0;
back.events.click[0]();
assert.equal(modal.hidden,true);
assert.equal(document.activeElement,link);
assert.equal(link.focusCount,1);
assert.equal(pane.scrollTop,47);
assert.deepEqual(opened,['bleedingHealth','lingering','bleedingHealth']);
const actualWindow={ResourceSystem,CompendiumDiscovery:{hasEffect:()=>false}};
vm.runInNewContext(compendium,{window:actualWindow,document,console});
const offeredAffliction=actualWindow.CompendiumUI.createEffectCard('bleedingHealth');
const offeredDebuff=actualWindow.CompendiumUI.createEffectCard('exposed');
assert.equal(offeredAffliction.dataset.compendiumEffectId,'bleedingHealth');
assert.equal(offeredDebuff.dataset.compendiumEffectId,'exposed');
assert.equal(actualWindow.CompendiumUI.createEffectCard('unknownEffect'),null);
assert.equal(typeof actualWindow.CompendiumUI.open,'function','normal Compendium navigation remains available');
pane.id = 'mpGarankiEnchanter'; // Contextual shop pane is active while an unrelated top-level tab remains highlighted.
assert.equal(api.openEffect('exposed',link),true);
assert.match(back.textContent,/Return to Garanki Enchanter/,'return button identifies the contextual service rather than a stale top-level tab');
api.close();
console.log('Contextual Compendium regression passed.');

// A mastery pane can rebuild while the contextual overlay is open. Two
// distinct options mention the same affliction: return to the exact option,
// not the first matching effect ID in the replacement markup.
function option(id){
  const button=new Element('button');button.id=id;button.className='loadout-option-btn';
  const desc=new Element();desc.className='loadout-option-desc';button.append(desc);
  const ref=new Element('span');ref.className='compendium-effect-link';ref.dataset.compendiumEffectId='exposed';ref.textContent='Exposed';desc.append(ref);
  ref.closest=selector=>selector==='.mp-pane'?pane:selector.includes('.loadout-option-desc')?desc:null;
  desc.querySelectorAll=()=>[ref];return {button,desc,ref};
}
const first=option('mastery-sword-1-option-0'), second=option('mastery-sword-1-option-1');
pane.append(first.button,second.button);
pane.querySelectorAll=selector=>selector.startsWith('.compendium-effect-link')?[first.ref,second.ref]:[];
assert(api.openEffect('exposed',second.ref));
const replacement=option(second.button.id);second.ref.isConnected=false;second.desc.isConnected=false;second.button.isConnected=false;
pane.appendChild(replacement.button);
pane.querySelectorAll=selector=>selector.startsWith('.compendium-effect-link')?[first.ref,replacement.ref]:[];
api.close();
assert.equal(document.activeElement,replacement.ref,'return recovers the correct rebuilt mastery option');
assert.equal(first.ref.focusCount,0,'same-effect unrelated option is never focused');
