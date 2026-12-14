// Shared authored eye locations in normalized source-portrait coordinates.
(function(global){
'use strict';
const POINTS={ // Committed human-authored coordinates; absent eyes are intentional.
 'mao-ao::male':{"left":{"u":0.654672641299725,"v":0.44278696647356175},"right":{"u":0.48063265963393004,"v":0.44278696647356175}},
 'engh-sho::male':{"right":{"u":0.48912248201800307,"v":0.4427870684889471},"left":{"u":0.6376930985469642,"v":0.4364195741816606}},
 'kenkari::male':{"right":{"u":0.48912248201800307,"v":0.4937253907010732},"left":{"u":0.6886315737821684,"v":0.500092680977589}},
 'tletingan::male':{"left":{"u":0.6398155286391362,"v":0.4618889393184944},"right":{"u":0.5145917451394515,"v":0.4555216490419786}},
 'rakakoan::male':{"right":{"u":0.49124491211017496,"v":0.4865291234032169}},
 'mashtzarr::male':{"left":{"u":0.690754054882033,"v":0.561643485200577},"right":{"u":0.48912248201800307,"v":0.5701332565769573}},
 'mao-ao::female':{"right":{"u":0.46153078880438275,"v":0.45339916794211405},"left":{"u":0.6440604398311727,"v":0.44703187766559827}},
 'engh-sho::female':{"left":{"u":0.6376930985469642,"v":0.4385421572969106},"right":{"u":0.4870000519258311,"v":0.44278701748125443}},
 'kenkari::female':{"right":{"u":0.48912248201800307,"v":0.4937253907010732},"left":{"u":0.6865091436899965,"v":0.4937253907010732}},
 'tletingan::female':{"left":{"u":0.6483053510232092,"v":0.4894806835398074},"right":{"u":0.5358160460611706,"v":0.4852357213400782}},
 'rakakoan::female':{"right":{"u":0.49548972128682617,"v":0.48440664230335234}},
 'mashtzarr::female':{"left":{"u":0.7077335976347937,"v":0.5701332310731111},"right":{"u":0.4870000519258311,"v":0.5637660428119806}},
};
const DRAFT_KEY='hobunji.portraitEyePoints.draft.v1',points=Object.create(null);
const normalize=species=>String(species||'').trim().toLowerCase().replace(/[’']/g,'').replace(/_/g,'-');
const keyFor=(species,gender)=>normalize(species)+'::'+(String(gender).toLowerCase()==='female'?'female':'male');
const donors=Object.freeze({nuhongan:'tletingan',longoran:'tletingan',mammakhbuur:'mashtzarr',harlyao:'engh-sho',omgurku:'engh-sho',porakaneki:'kenkari',slagothim:'tletingan'}); // Fallback for tools before species runtime registration.
function chain(species){
 const config=global.SCRATCHBONES_CONFIG?.game?.appearanceEditor?.species||{},seen=new Set(); // Guard malformed parent cycles.
 for(let id=normalize(species);id&&!seen.has(id);id=normalize((Object.hasOwn(config,id)?config[id]?.parentSpecies:null)||(Object.hasOwn(donors,id)?donors[id]:null)))seen.add(id);
 return [...seen];
}
const valid=p=>p&&typeof p.u==='number'&&typeof p.v==='number'&&Number.isFinite(p.u+p.v)&&p.u>=0&&p.u<=1&&p.v>=0&&p.v<=1;
const clone=p=>JSON.parse(JSON.stringify(p));
const sidesFor=species=>chain(species).includes('rakakoan')?['right']:['left','right']; // Eyepatch policy also applies to descendants.
function sanitize(species,p){
 const sides=sidesFor(species);
 if(!sides.every(side=>valid(p?.[side])))return null;
 return Object.fromEntries(sides.map(side=>[side,{u:p[side].u,v:p[side].v}]));
}
for(const [k,p] of Object.entries(POINTS)){const pair=sanitize(k.split('::')[0],p);if(pair)points[k]=pair;}
try{for(const [k,p] of Object.entries(JSON.parse(global.localStorage?.getItem(DRAFT_KEY)||'{}'))){const [species,gender]=k.split('::'),pair=sanitize(species,p);if(pair&&gender)points[keyFor(species,gender)]=pair;}}catch(_){}
let revision=0;
function persist(){try{const draft=Object.fromEntries(Object.entries(points).filter(([k,p])=>JSON.stringify(p)!==JSON.stringify(POINTS[k])));global.localStorage?.setItem(DRAFT_KEY,JSON.stringify(draft));}catch(_){}revision++;}
function get(species,gender){
 const sides=sidesFor(species);
 for(const id of chain(species)){
  const pair=points[keyFor(id,gender)];
  if(pair&&sides.every(side=>valid(pair[side])))return Object.fromEntries(sides.map(side=>[side,{...pair[side]}]));
 }
 return null;
}
function set(species,gender,p){const pair=sanitize(species,p);if(!species||!pair)return false;points[keyFor(species,gender)]=pair;persist();return true;}
function clear(species,gender){const k=keyFor(species,gender);if(POINTS[k])points[k]=clone(POINTS[k]);else delete points[k];persist();}
function pixelsFor(species,gender,rig,canvas){
 const w=Number(canvas?.naturalWidth||canvas?.width),h=Number(canvas?.naturalHeight||canvas?.height),p=get(species,gender);
 if(p&&w>0&&h>0)return {...Object.fromEntries(Object.entries(p).map(([side,uv])=>[side,{x:uv.u*w,y:uv.v*h}])),authored:true};
 const b=rig?.headBoundsPx;if(!b||![b.left,b.right,b.top,b.bottom].every(Number.isFinite))return null;
 const x=(b.left+b.right)/2,y=b.top+(b.bottom-b.top)*.44,dx=(b.right-b.left)*.16;
 const estimate={right:{x:x+dx,y},authored:false}; // Preserve legacy estimates for genuinely unauthored species only.
 if(sidesFor(species).includes('left'))estimate.left={x:x-dx,y};
 return estimate;
}
global.HobunjiPortraitEyePoints=Object.freeze({keyFor,get,set,clear,pixelsFor,sidesFor,table:()=>clone(points),revision:()=>revision});
})(window);
