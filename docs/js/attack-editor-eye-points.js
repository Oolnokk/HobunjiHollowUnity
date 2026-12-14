// Eye authoring uses the existing attack editor's species/gender preview.
(()=>{
'use strict';
const $=id=>document.getElementById(id);
let last=null,panel=null,side='left',context=null;const pending=new Map(); // Save a new pair only after both eye centers have been explicitly picked.
function avatar(){let a=null;context?.bodyRoot?.traverse(o=>{if(!a&&o.userData?.neckRig?.available&&o.userData?.sourceCanvas)a=o;});return a;}
function identity(){return [$('avatarSpecies')?.value,$('avatarGender')?.value];}
function draw(){
 const a=avatar(),src=a?.userData?.sourceCanvas;if(!src||!src.width||!src.height)return;last=a;
 const canvas=$('eyePointCanvas'),w=src.width,h=src.height;canvas.width=w;canvas.height=h;const c=canvas.getContext('2d');c.drawImage(src,0,0);
 const store=window.HobunjiPortraitEyePoints,p=store.pixelsFor(...identity(),a.userData.neckRig,src),draft=pending.get(store.keyFor(...identity()));if(p&&draft)for(const k of ['left','right'])if(draft[k])p[k]={x:draft[k].u*w,y:draft[k].v*h};
 if(p){for(const name of ['left','right']){const q=p[name];if(!q)continue;c.strokeStyle=name==='left'?'#00e5ff':'#ffcc55';c.lineWidth=Math.max(1,w/160);c.beginPath();c.arc(q.x,q.y,Math.max(2,w*.018),0,Math.PI*2);c.stroke();c.fillStyle=c.strokeStyle;c.fillText(name[0].toUpperCase(),q.x+3,q.y-3);}}
 const sides=store.sidesFor(identity()[0]);if(!sides.includes(side))side=sides[0];$('eyeSide').value=side;$('eyeSide').options[0].disabled=!sides.includes('left');
 $('eyePointStatus').textContent=identity().join(' / ')+' · '+(p?.authored?(sides.length===1?'Authored right eye only':'Authored pair'):draft?'Incomplete eye coordinates':'Provisional head-bounds estimate')+' · tap '+side+' eye';
}
function pick(e){
 const a=avatar(),src=a?.userData?.sourceCanvas;if(!src)return;
 const canvas=$('eyePointCanvas'),rect=canvas.getBoundingClientRect(),store=window.HobunjiPortraitEyePoints,p=store.pixelsFor(...identity(),a.userData.neckRig,src);
 if(!p||!rect.width||!rect.height)return;
 const sides=store.sidesFor(identity()[0]);if(!sides.includes(side))side=sides[0];const next=Object.fromEntries(sides.filter(k=>p[k]).map(k=>[k,{u:p[k].x/src.width,v:p[k].y/src.height}]));
 next[side]={u:Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width)),v:Math.max(0,Math.min(1,(e.clientY-rect.top)/rect.height))};
 const key=store.keyFor(...identity());if(store.get(...identity()))store.set(...identity(),next);else{const draft=pending.get(key)||{};draft[side]=next[side];if(sides.every(k=>draft[k])){store.set(...identity(),draft);pending.delete(key);}else pending.set(key,draft);}side=sides.length===1?sides[0]:side==='left'?'right':'left';$('eyeSide').value=side;draw();
}
function boot(){
 context=window.HobunjiAttackEditorToolContext;const anchor=$('avatarSpecies')?.closest('.compactGrid');if(!context?.bodyRoot||!anchor||!window.HobunjiPortraitEyePoints)return false;
 panel=document.createElement('details');panel.className='advancedDetails';panel.innerHTML='<summary>Portrait eye coordinates</summary><p id="eyePointStatus"></p><canvas id="eyePointCanvas" style="width:100%;max-width:340px;display:block;touch-action:none;image-rendering:pixelated;background:#222"></canvas><label>Pick eye <select id="eyeSide"><option value="left">Left (source image)</option><option value="right">Right (source image)</option></select></label><div class="row"><button type="button" id="eyePointReset">Reset pair</button><button type="button" id="eyePointCopy">Copy eye table</button></div><small>Tap each available eye center on the source portrait. Rakako’an have only the right eye. Anchors follow live neck deformation. Browser drafts apply locally; copy the table to commit the shared coordinates.</small>';
 anchor.insertAdjacentElement('afterend',panel);
 $('eyePointCanvas').addEventListener('pointerdown',pick);$('eyeSide').onchange=()=>{side=$('eyeSide').value;draw();};$('eyePointReset').onclick=()=>{const store=window.HobunjiPortraitEyePoints;pending.delete(store.keyFor(...identity()));store.clear(...identity());draw();};
 $('eyePointCopy').onclick=async()=>{const value=JSON.stringify(window.HobunjiPortraitEyePoints.table(),null,2);try{await navigator.clipboard.writeText(value);}catch(_){const area=document.createElement('textarea');area.value=value;document.body.appendChild(area);area.select();document.execCommand('copy');area.remove();}$('eyePointStatus').textContent='Copied eye table. Paste into POINTS in config/portrait-eye-points.js.';};
 panel.addEventListener('toggle',()=>{if(panel.open)draw();});for(const id of ['avatarSpecies','avatarGender'])$(id)?.addEventListener('change',()=>setTimeout(draw,100));setInterval(()=>{if(panel.open&&avatar()!==last)draw();},250);return true;
}
const timer=setInterval(()=>{if(boot())clearInterval(timer);},100);
})();
