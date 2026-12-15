// Shared renderer for authored foliage furniture. V27 remains the geometry
// authority; this module only generates/normalizes its read-only group and
// combines it with the authored invisible furniture proxy.
(() => {
'use strict';
const V27_PATH='references/(HA)FoliageGeneratorV27.html'; // Used by the hidden exact-generator bridge from docs/index.html.
const V27_SOURCE_PATH='docs/references/(HA)FoliageGeneratorV27.html'; // Used in runtime diagnostics/metadata.
const prototypePromises=new Map(); // Used to generate each authored foliage source once and clone it across wilderness instances.
let prototypeTail=Promise.resolve(); // Serialize costly prototype generation across concurrent callers.
let generatorBridgePromise=null; // Used to share one hidden V27 iframe across all foliage furniture.
let bridgeFrame=null; // The iframe of the attempt in flight, so a failed attempt can remove it instead of abandoning a whole V27 page in the DOM.
let bridgeFailedAt=-Infinity; let bridgeFailure=null; // After a failure, callers fail fast for a while instead of each starting another iframe and another 25 s wait.
const BRIDGE_RETRY_COOLDOWN_MS=60000;
const finite=(value,fallback=0)=>Number.isFinite(Number(value))?Number(value):fallback;
const clone=value=>value==null?value:JSON.parse(JSON.stringify(value));
function debug(message,level='info'){const text=`[FoliageFurnitureRenderer] ${message}`;if(typeof window.__farmLog==='function')window.__farmLog(text,level);else if(level==='error')console.error(text);else if(level==='warn')console.warn(text);else console.log(text);}

function applyAuthoredOpacity(group,data){
  const meshById=group?.userData?.meshById;if(!meshById||!Array.isArray(data?.parts))return group;
  for(const part of data.parts){const opacity=Number(part.surfaceOpacity);if(!Number.isFinite(opacity)||opacity>=.999)continue;const mesh=meshById.get(part.id);if(!mesh)continue;mesh.userData.runtimeCollisionProxy=true;if(opacity<=.001){mesh.visible=false;continue;}for(const material of(Array.isArray(mesh.material)?mesh.material:[mesh.material]).filter(Boolean)){material.transparent=true;material.opacity=Math.max(0,Math.min(1,opacity));material.depthWrite=false;material.needsUpdate=true;}mesh.visible=true;}
  return group;
}

function bridgeCode(){return `(function(){window.__HOBUNJI_FOLIAGE_RUNTIME_BRIDGE__={build:function(config){applySerializableParams(JSON.parse(JSON.stringify(config||{})));Object.assign(params,{gridNetworkEnabled:false,gridPlayPreviewEnabled:false,stagePreviewEnabled:false,autoRotate:false,debugBranchLines:false,debugPrisms:false,debugPrismAxes:false});buildTree();if(!treeGroup)throw new Error('V27 did not create foliage.');scene.remove(treeGroup);var out=treeGroup;treeGroup=null;treeMesh=null;treeMat=null;vineMesh=null;vineMat=null;out.updateMatrixWorld(true);return out;}};})();`;}
// The V27 page imports three.js r160 and its addons from unpkg through an import map. Pointing that map at blob modules
// that re-export this page's own window.THREE keeps the game on one three.js: no CDN download (it failed offline), and
// the foliage it builds is made of the game's own classes. The page's preview renderer and orbit controls become inert
// stubs, so the hidden iframe no longer holds a second WebGL context or re-renders its preview scene.
const JS_RESERVED=new Set('break case catch class const continue debugger default delete do else enum export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield await'.split(' '));
let sharedImportMap=null;
function sharedThreeImportMap(){
  if(sharedImportMap)return sharedImportMap;
  const T=window.THREE;if(!T?.BufferGeometryUtils)throw new Error('The game three.js bundle has no BufferGeometryUtils.');
  const moduleUrl=text=>URL.createObjectURL(new Blob([text],{type:'text/javascript'}));
  const STUBBED=new Set(['WebGLRenderer']);
  const names=Object.keys(T).filter(k=>/^[A-Za-z_$][\w$]*$/.test(k)&&!JS_RESERVED.has(k)&&!STUBBED.has(k));
  const inert="new Proxy(this,{get:(t,k)=>k in t?t[k]:()=>{}})";
  const core=moduleUrl(`const T=window.parent.THREE;\nexport const {${names.join(',')}}=T;\n`+
    `export class WebGLRenderer{constructor(o={}){this.domElement=o.canvas||document.createElement('canvas');this.shadowMap={enabled:false};this.info={render:{},memory:{}};return ${inert};}}\n`);
  const controls=moduleUrl(`export class OrbitControls{constructor(){this.target=new window.parent.THREE.Vector3();this.enabled=false;return ${inert};}}\n`);
  const utils=moduleUrl(`const U=window.parent.THREE.BufferGeometryUtils;\nexport const {${Object.keys(T.BufferGeometryUtils).filter(k=>/^[A-Za-z_$][\w$]*$/.test(k)).join(',')}}=U;\n`);
  const exporter=moduleUrl(`export class GLTFExporter{parse(){throw new Error('Export is not available in the runtime foliage bridge.');}parseAsync(){return Promise.reject(new Error('Export is not available in the runtime foliage bridge.'));}}\n`);
  sharedImportMap={imports:{three:core,'three/addons/controls/OrbitControls.js':controls,'three/addons/utils/BufferGeometryUtils.js':utils,'three/addons/exporters/GLTFExporter.js':exporter}};
  return sharedImportMap;
}
function useSharedThree(source){
  const map=/<script type="importmap">[\s\S]*?<\/script>/i;
  if(!map.test(source))throw new Error('V27 import map not found.');
  // requestAnimationFrame is stubbed so the preview's tick() runs once instead of every frame for the life of the game.
  return source.replace(map,()=>`<script>window.requestAnimationFrame=function(){return 0;};</script><script type="importmap">${JSON.stringify(sharedThreeImportMap())}</script>`);
}
async function generatorBridge(){
  if(generatorBridgePromise)return generatorBridgePromise;
  if(performance.now()-bridgeFailedAt<BRIDGE_RETRY_COOLDOWN_MS)return Promise.reject(bridgeFailure);
  generatorBridgePromise=(async()=>{const response=await fetch(V27_PATH,{cache:'no-store'});if(!response.ok)throw new Error(`V27 HTTP ${response.status}`);let source=await response.text();const baseUrl=new URL('references/',location.href).toString();source=source.replace(/<head(\s[^>]*)?>/i,m=>`${m}<base href="${baseUrl}">`);const marker=/\n\s*\/\/ Boot\s*\n\s*loadParamsFromLocal\(\);/;if(!marker.test(source))throw new Error('V27 boot marker not found.');source=source.replace(marker,m=>`\n${bridgeCode()}${m}`);const previewBoot=/ensureLeafTextureFromParams\(\);\s*setupPreviewResize\(\);\s*buildTree\(\);\s*tick\(\);/;if(!previewBoot.test(source))throw new Error('V27 preview boot sequence changed.');source=source.replace(previewBoot,'ensureLeafTextureFromParams({rebuild:false});');source=useSharedThree(source);const frame=bridgeFrame=document.createElement('iframe');frame.setAttribute('aria-hidden','true');frame.style.cssText='position:fixed;left:-10000px;top:-10000px;width:8px;height:8px;border:0;opacity:0;pointer-events:none';document.body.appendChild(frame);const loaded=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('V27 runtime iframe timed out.')),15000);frame.addEventListener('load',()=>{clearTimeout(timer);resolve();},{once:true});});frame.srcdoc=source;await loaded;const started=performance.now();while(!frame.contentWindow?.__HOBUNJI_FOLIAGE_RUNTIME_BRIDGE__){if(performance.now()-started>10000)throw new Error('V27 bridge did not initialize.');await new Promise(r=>setTimeout(r,40));}debug('V27 renderer ready.');return frame.contentWindow.__HOBUNJI_FOLIAGE_RUNTIME_BRIDGE__;})().catch(error=>{generatorBridgePromise=null;bridgeFailedAt=performance.now();bridgeFailure=error;if(bridgeFrame){bridgeFrame.remove();bridgeFrame=null;}debug(`V27 bridge failed (${error?.message||error}); not retrying for ${BRIDGE_RETRY_COOLDOWN_MS/1000}s.`,'warn');throw error;});return generatorBridgePromise;
}
// The V27 generator runs in a hidden iframe, so its typed arrays belong to another JS realm. three r128 picks the GL
// type with `instanceof`, so a foreign Uint16Array index was uploaded as FLOAT and every draw raised GL_INVALID_ENUM
// (glDrawElements). Copy each buffer into this realm's matching constructor before the asset is used.
function adoptRealmArrays(asset){const done=new Set();const adopt=holder=>{const array=holder?.array;if(!array||done.has(holder))return;done.add(holder);const Ctor=window[array.constructor?.name];if(typeof Ctor==='function'&&!(array instanceof Ctor)){holder.array=new Ctor(array);holder.needsUpdate=true;}};const attr=a=>{if(!a)return;if(a.isInterleavedBufferAttribute)adopt(a.data);else adopt(a);};asset.traverse(node=>{const g=node.geometry;if(!g)return;attr(g.index);for(const key in g.attributes)attr(g.attributes[key]);for(const key in g.morphAttributes||{})(g.morphAttributes[key]||[]).forEach(attr);if(node.isInstancedMesh){attr(node.instanceMatrix);attr(node.instanceColor);}});return asset;}
// V27 was authored on three r160, whose colour management converts hex colours to linear; the game runs with it off
// (r128 compat). Keep V27's authored colours exactly as before by enabling it only while V27 builds.
function buildWithColorManagement(bridge,config){const CM=window.THREE?.ColorManagement;const prev=CM?.enabled;if(CM)CM.enabled=true;try{return bridge.build(config);}finally{if(CM)CM.enabled=prev;}}
function normalizeAsset(asset){asset.updateMatrixWorld(true);const bounds=new THREE.Box3().setFromObject(asset);if(bounds.isEmpty())return asset;const center=bounds.getCenter(new THREE.Vector3());asset.position.x-=center.x;asset.position.y-=bounds.min.y;asset.position.z-=center.z;asset.updateMatrixWorld(true);return asset;}
async function sourceConfigFor(data){const path=String(data?.foliageFurniture?.sourcePath||'');if(!path)throw new Error('Missing foliageFurniture.sourcePath.');const relative=path.startsWith('docs/')?path.slice(5):path;const response=await fetch(relative,{cache:'no-store'});if(!response.ok)throw new Error(`${relative} HTTP ${response.status}`);return response.json();}
async function prototypeFor(data){const path=String(data?.foliageFurniture?.sourcePath||'');if(!path)throw new Error('Missing foliageFurniture.sourcePath.');if(prototypePromises.has(path))return prototypePromises.get(path);const promise=Promise.all([generatorBridge(),sourceConfigFor(data)]).then(([bridge,config])=>{const run=prototypeTail.then(async()=>{await new Promise(resolve=>setTimeout(resolve,0));const asset=adoptRealmArrays(buildWithColorManagement(bridge,config));normalizeAsset(asset);asset.name=`foliage_furniture_source_${data.key||'unknown'}`;return asset;});prototypeTail=run.catch(()=>{});return run;}).catch(error=>{prototypePromises.delete(path);throw error;});prototypePromises.set(path,promise);return promise;}
function applyTransform(group,t={}){group.position.set(finite(t.x),finite(t.y),finite(t.z));group.rotation.set(finite(t.rx)*Math.PI/180,finite(t.ry)*Math.PI/180,finite(t.rz)*Math.PI/180);group.scale.set(Math.max(.001,finite(t.sx,1)),Math.max(.001,finite(t.sy,1)),Math.max(.001,finite(t.sz,1)));}
function elevationFor(zoneData,record,deps){const x=Math.max(0,Math.floor(record.centerX)),z=Math.max(0,Math.floor(record.centerZ));const tile=Array.isArray(zoneData?.tiles)?zoneData.tiles?.[z]?.[x]:zoneData?.tiles?.[`${x},${z}`];return finite(tile?.elevTier??tile?.elevation??tile?.height??record.elevTier,0)*finite(deps?.PLATEAU_UNIT,2.5)+finite(deps?.NORMAL_TOP,0);}
async function buildInstance(record,zoneData,deps){
  const authored=window.AuthoredFurniture;if(!window.THREE||!authored?.load||!authored?.buildGroup)throw new Error('Furniture renderer dependencies unavailable.');const data=await authored.load(record.furnitureKey);if(!data)throw new Error(`Could not load ${record.furnitureKey}.`);const prototype=await prototypeFor(data);const instance=new THREE.Group();instance.name=`wilderness_foliage_furniture_${record.id}`;const proxy=applyAuthoredOpacity(authored.buildGroup(data,0x888888),data);proxy.name=`${instance.name}_proxy`;const foliage=new THREE.Group();foliage.name=`${instance.name}_foliage`;applyTransform(foliage,data.foliageFurniture?.transform);foliage.add(prototype.clone(true));instance.add(proxy,foliage);instance.position.set(record.centerX,elevationFor(zoneData,record,deps),record.centerZ);instance.rotation.y=finite(record.yawDeg)*Math.PI/180;instance.userData={...instance.userData,wildernessFoliageFurniture:true,generatedObjectId:record.id,generatedObjectType:record.sourceObjectType,furnitureKey:record.furnitureKey,authoredFurnitureKey:record.furnitureKey,authoredFurnitureData:data,seatAnchors:clone(data.seatAnchors||[]),seatCount:data.seatAnchors?.length||0,foliageSourcePath:data.foliageFurniture?.sourcePath||null,generatorPath:data.foliageFurniture?.generatorPath||V27_SOURCE_PATH};instance.traverse(child=>{child.userData=child.userData||{};child.userData.wildernessFoliageFurnitureId=record.id;child.userData.furnitureKey=record.furnitureKey;});instance.updateMatrixWorld(true);return{instance,data};
}
function seatWorldTransform(instance,data,index=0){const anchor=data?.seatAnchors?.[index];if(!instance||!anchor||!window.THREE)return null;instance.updateMatrixWorld(true);const position=new THREE.Vector3(finite(anchor.position?.x),finite(anchor.position?.y),finite(anchor.position?.z)).applyMatrix4(instance.matrixWorld);const local=new THREE.Quaternion().setFromEuler(new THREE.Euler(finite(anchor.rotationDeg?.x)*Math.PI/180,finite(anchor.rotationDeg?.y)*Math.PI/180,finite(anchor.rotationDeg?.z)*Math.PI/180,'XYZ'));return{position,quaternion:instance.getWorldQuaternion(new THREE.Quaternion()).multiply(local),anchor:clone(anchor),index};}
window.FoliageFurnitureRenderer={V27_SOURCE_PATH,buildInstance,seatWorldTransform};
})();
