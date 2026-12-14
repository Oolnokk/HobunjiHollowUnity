// Shared authored eye locations in normalized source-portrait coordinates.
(function(global){
'use strict';
const POINTS={}; // Human-authored species::gender pairs go here, never guessed coordinates.
const DRAFT_KEY='hobunji.portraitEyePoints.draft.v1',points=Object.create(null);
const keyFor=(species,gender)=>String(species||'').trim().toLowerCase().replace(/_/g,'-')+'::'+(String(gender).toLowerCase()==='female'?'female':'male');
const valid=p=>p&&typeof p.u==='number'&&typeof p.v==='number'&&Number.isFinite(p.u+p.v)&&p.u>=0&&p.u<=1&&p.v>=0&&p.v<=1;
const pairValid=p=>valid(p?.left)&&valid(p?.right);
const clone=p=>JSON.parse(JSON.stringify(p));
for(const [k,p] of Object.entries(POINTS))if(pairValid(p))points[k]=clone(p);
try{for(const [k,p] of Object.entries(JSON.parse(global.localStorage?.getItem(DRAFT_KEY)||'{}')))if(pairValid(p))points[k]=clone(p);}catch(_){}
let revision=0;
function persist(){try{global.localStorage?.setItem(DRAFT_KEY,JSON.stringify(points));}catch(_){}revision++;}
function get(species,gender){return points[keyFor(species,gender)]||null;}
function set(species,gender,p){if(!species||!pairValid(p))return false;points[keyFor(species,gender)]=clone(p);persist();return true;}
function clear(species,gender){const k=keyFor(species,gender);if(POINTS[k])points[k]=clone(POINTS[k]);else delete points[k];persist();}
function pixelsFor(species,gender,rig,canvas){
 const w=Number(canvas?.naturalWidth||canvas?.width),h=Number(canvas?.naturalHeight||canvas?.height),p=get(species,gender);
 if(p&&w>0&&h>0)return {left:{x:p.left.u*w,y:p.left.v*h},right:{x:p.right.u*w,y:p.right.v*h},authored:true};
 const b=rig?.headBoundsPx;if(!b||![b.left,b.right,b.top,b.bottom].every(Number.isFinite))return null;
 const x=(b.left+b.right)/2,y=b.top+(b.bottom-b.top)*.44,dx=(b.right-b.left)*.16;
 return {left:{x:x-dx,y},right:{x:x+dx,y},authored:false};
}
global.HobunjiPortraitEyePoints=Object.freeze({keyFor,get,set,clear,pixelsFor,table:()=>clone(points),revision:()=>revision});
})(window);
