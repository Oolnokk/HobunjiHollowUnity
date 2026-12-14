// Authored GPU aura transforms. Shared physical volumes deliberately use one
// transform per anchor; independent billboard cues have a status-specific key.
(function(global){
'use strict';
const AUTHORED={}; // Paste exported editor layout table here to ship it.
const DRAFT_KEY='hobunji.gpuAuraLayout.draft.v1';
const DEFAULT=Object.freeze({scale:Object.freeze([1,1,1]),offset:Object.freeze([0,0,0])});
const DEFAULT_CRYSTAL_RADIUS=.9; // Relative fraction of the selected shell face's available base radius.
const layouts=Object.create(null);
const keyFor=(id,anchor,shared=false)=>(shared?'shared':id)+'::'+anchor;
const validKey=k=>/^[A-Za-z][A-Za-z0-9]*::[A-Za-z][A-Za-z0-9]*$/.test(k);
function normalized(v){
 if(!v||!Array.isArray(v.scale)||!Array.isArray(v.offset)||v.scale.length!==3||v.offset.length!==3||![...v.scale,...v.offset].every(n=>typeof n==='number'&&Number.isFinite(n)))return null;
 const radius=typeof v.baseRadius==='number'&&Number.isFinite(v.baseRadius)?Math.max(.05,Math.min(.98,v.baseRadius)):null;
 return Object.freeze({scale:Object.freeze(v.scale.map(n=>Math.max(.15,Math.min(4,n)))),offset:Object.freeze(v.offset.map(n=>Math.max(-1.5,Math.min(1.5,n)))),...(radius===null?{}:{baseRadius:radius})});
}
function load(table){if(!table||typeof table!=='object')return;for(const [k,v] of Object.entries(table)){const n=normalized(v);if(validKey(k)&&n)layouts[k]=n;}}
load(AUTHORED);
try{load(JSON.parse(global.localStorage?.getItem(DRAFT_KEY)||'{}'));}catch(_){}
function persist(){try{const draft={};for(const [k,v] of Object.entries(layouts))if(JSON.stringify(v)!==JSON.stringify(AUTHORED[k]))draft[k]=v;global.localStorage?.setItem(DRAFT_KEY,JSON.stringify(draft));}catch(_){}}
function set(key,value){const v=normalized(value);if(!validKey(key)||!v)return false;layouts[key]=v;persist();return true;}
const crystalKey=id=>keyFor(id,'crystal'); // Both feet share a status-specific radius, independently of stacked aura layout.
const crystalRadius=id=>layouts[crystalKey(id)]?.baseRadius??DEFAULT_CRYSTAL_RADIUS;
function setCrystalRadius(id,radius){if(!['frostbittenStamina','temperedFooting'].includes(id)||typeof radius!=='number'||!Number.isFinite(radius))return false;const key=crystalKey(id);return set(key,{...(layouts[key]||DEFAULT),baseRadius:radius});}
function reset(key){const v=normalized(AUTHORED[key]);if(v)layouts[key]=v;else delete layouts[key];persist();}
global.HobunjiGpuAuraLayout=Object.freeze({keyFor,crystalKey,crystalRadius,setCrystalRadius,get:key=>layouts[key]||DEFAULT,set,reset,table:()=>JSON.parse(JSON.stringify(layouts)),defaultLayout:DEFAULT});
})(window);
