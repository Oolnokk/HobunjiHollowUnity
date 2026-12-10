// Navigation delegates existing editing state to the fitting core. No duplicate canvases or fit data.
(function(root){
'use strict';
const specs=Object.freeze({
 fit:{modes:['transform','body','fit','quad','preview'],defaultMode:'transform',title:'Species fitting',description:'Size, position and reshape the species fit.'},
 contour:{region:'body',modes:['protect','preview'],defaultMode:'protect',title:'Torso contour / protected pixels',description:'Fit to the torso silhouette and protect pixels.'},
 hood:{region:'headwear',modes:['hole','pin','preview'],defaultMode:'hole',title:'Hood opening / outline pins',description:'Reshape the opening or pin the original silhouette.'},
 band:{region:'headwear',modes:['headband','rear-paint','preview'],defaultMode:'headband',title:'Band spline / rear artwork',description:'Shape seven-point bands or paint rear pixels.'},
 wind:{modes:[],title:'Native sprite mask',description:'Paint rigidity on original clothing and body PNGs.'},
 patch:{region:'body',modes:['fit','preview'],defaultMode:'fit',title:'Behind-sprite patch fitting',description:'Position corrective patches and inspect the routed output.'},
 overlay:{region:'body',modes:['fit','preview'],defaultMode:'preview',title:'Extended overlay preview',description:'Import extended torso and clothing overlays.'},
 recipes:{modes:['preview'],defaultMode:'preview',title:'Recipe result preview',description:'Save, apply and batch-export fits.'},
 files:{modes:['preview'],defaultMode:'preview',title:'Export preview',description:'Repository, downloads, legacy cloud settings and diagnostics.'}
});
function initialTab(mode){return mode==='protect'?'contour':mode==='hole'||mode==='pin'?'hood':mode==='headband'||mode==='rear-paint'?'band':'fit';}
function mount(api){
 const doc=root.document,buttons=[...doc.querySelectorAll('[data-fit-tab]')];
 if(!buttons.length)return null;
 const modes=new Map(),regions=new Map(); // Navigation memory, not authored fit state.
 let active=null;
 function sync(){
   const spec=specs[active]||specs.fit;
   for(const el of doc.querySelectorAll('[data-fit-tabs]')){
     const keys=el.dataset.fitTabs.split(/\s+/);
     el.classList.toggle('fit-tab-off',!keys.includes('all')&&!keys.includes(active));
   }
   for(const button of buttons)button.setAttribute('aria-pressed',String(button.dataset.fitTab===active));
   doc.getElementById('fitRegionField')?.classList.toggle('fit-tab-off',!!spec.region);
   const plane=doc.getElementById('fitHeadPlaneField');if(plane)plane.hidden=api.getRegion()!=='headwear';
   const desc=doc.getElementById('fitWorkspaceDescription');if(desc)desc.textContent=spec.description+(spec.region?' · '+(spec.region==='body'?'Body + clothing':'Headwear'):'');
   const title=doc.getElementById('fitPreviewTitle');if(title)title.textContent=spec.title;
 }
 function activate(key,initial=false){
   const spec=specs[key];if(!spec||key===active)return;
   if(active){const prev=specs[active];if(prev.modes.includes(api.getMode()))modes.set(active,api.getMode());if(!prev.region)regions.set(active,api.getRegion());}
   active=key;doc.body.dataset.fitWorkspace=key;
   const region=spec.region||regions.get(key);
   if(region&&api.getRegion()!==region)api.setRegion(region);
   if(spec.modes.length){
     const current=api.getMode(),next=modes.get(key)||(initial&&spec.modes.includes(current)?current:spec.defaultMode);
     if(current!==next)api.setMode(next);
   }
   sync();
   const details=doc.getElementById('windMaskDetails');if(details)details.open=key==='wind';
   api.onWorkspaceChange?.(key);
 }
 for(const button of buttons)button.addEventListener('click',()=>activate(button.dataset.fitTab));
 doc.getElementById('fitRegion')?.addEventListener('change',sync);
 root.addEventListener('hobunji-clothing-fit-assets-refreshed',sync);
 // The optional behind author creates its UI after core startup. Move its existing canvases after construction.
 function movePatch(){
   const section=doc.getElementById('behindSpritePatchSection'),source=doc.getElementById('behindPatchSourcePreview');
   const pair=source?.parentElement?.parentElement,preview=doc.getElementById('fitWorkspacePreview');
   if(section&&pair&&preview&&pair.parentElement===section){
     pair.id='behindPatchWorkspace';preview.insertBefore(pair,preview.querySelector('.threeToolbar'));
   }
 }
 root.addEventListener('hobunji-clothing-fit-patch-ready',()=>{movePatch();sync();});
 movePatch();
 activate(initialTab(api.getMode()),true);
 return Object.freeze({activate,sync,getActive:()=>active});
}
const exported=Object.freeze({specs,initialTab,mount});
if(typeof module==='object'&&module.exports)module.exports=exported;else root.HobunjiFitWorkspaces=exported;
})(typeof globalThis==='object'?globalThis:this);
