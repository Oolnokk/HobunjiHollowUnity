// Authored GPU aura transforms. Shared physical volumes deliberately use one
// transform per anchor; independent billboard cues have a status-specific key.
(function(global){
'use strict';
const AUTHORED={}; // Paste exported editor layout table here to ship it.
const DRAFT_KEY='hobunji.gpuAuraLayout.draft.v1';
const DEFAULT=Object.freeze({scale:Object.freeze([1,1,1]),offset:Object.freeze([0,0,0])});
const layouts=Object.create(null);
const keyFor=(id,anchor,shared=false)=>(shared?'shared':id)+'::'+anchor;
const validKey=k=>/^[A-Za-z][A-Za-z0-9]*::[A-Za-z][A-Za-z0-9]*$/.test(k);
function normalized(v){
 if(!v||!Array.isArray(v.scale)||!Array.isArray(v.offset)||v.scale.length!==3||v.offset.length!==3||![...v.scale,...v.offset].every(n=>typeof n==='number'&&Number.isFinite(n)))return null;
 return Object.freeze({scale:Object.freeze(v.scale.map(n=>Math.max(.15,Math.min(4,n)))),offset:Object.freeze(v.offset.map(n=>Math.max(-1.5,Math.min(1.5,n))))});
}
function load(table){if(!table||typeof table!=='object')return;for(const [k,v] of Object.entries(table)){const n=normalized(v);if(validKey(k)&&n)layouts[k]=n;}}
load(AUTHORED);
try{load(JSON.parse(global.localStorage?.getItem(DRAFT_KEY)||'{}'));}catch(_){}
function persist(){try{const draft={};for(const [k,v] of Object.entries(layouts))if(JSON.stringify(v)!==JSON.stringify(AUTHORED[k]))draft[k]=v;global.localStorage?.setItem(DRAFT_KEY,JSON.stringify(draft));}catch(_){}}
function set(key,value){const v=normalized(value);if(!validKey(key)||!v)return false;layouts[key]=v;persist();return true;}
function reset(key){const v=normalized(AUTHORED[key]);if(v)layouts[key]=v;else delete layouts[key];persist();}
global.HobunjiGpuAuraLayout=Object.freeze({keyFor,get:key=>layouts[key]||DEFAULT,set,reset,table:()=>JSON.parse(JSON.stringify(layouts)),defaultLayout:DEFAULT});
})(window);
