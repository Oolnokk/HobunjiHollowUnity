/* Standalone editor: state is private to this document and exported as a numeric patch. */
(() => {
'use strict';
const $=id=>document.getElementById(id);
const M=window.BalanceMath;
const clone=x=>JSON.parse(JSON.stringify(x));
const make=(tag,text,cls)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;};
const append=(parent,...children)=>{parent.append(...children);return parent;};
const paths={core:'../../architecture/combat-build-values.json',support:'../../architecture/combat-build-support-values.json',pairs:'foundry-pairs.json'};
const tabs=[['mastery','Masteries'],['combined','Combined hit'],['trinket','Trinkets'],['companion','Companion'],['weapon','Weapons'],['perk','Perks'],['data','Other data']];
let base,draft,edits={},overrides={},settings,initialSettings,tab='mastery',groupIndex=0,editRank=1,shared=false,metric='all',query='',dataSection='resources',pending=false;
const fmt=x=>Number.isFinite(x)?Number(x.toFixed(4)).toLocaleString('en-US',{maximumFractionDigits:4}):'—';
const readable=s=>String(s).replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[_:]/g,' · ');
const status=(msg,error=false)=>{$('status').textContent=msg;$('status').className=error?'error':'muted';};
const safeKey=k=>typeof k==='string'&&!['__proto__','prototype','constructor'].includes(k);
function lookup(root,path){let x=root;for(const k of path){if(!safeKey(k)||!Object.hasOwn(x||{},k))throw Error('Unknown field '+path.join('.'));x=x[k];}return x;}
function set(root,path,n){const parent=lookup(root,path.slice(0,-1));parent[path.at(-1)]=n;}
function editable(path){
  if(path[1]==='reforgeRanks'&&path.at(-1)==='rank')return false;
  return path[0]==='core'&&!['baseline','scope','sources','attunementMaxima','weaponEnvelopes','masteryGroups'].includes(path[1]) ||
    path[0]==='support'&&!['baseline','note','sources','modularDonors'].includes(path[1]);
}
function validateNumber(path,n){
  if(!editable(path)||!Number.isFinite(n)||typeof lookup(base,path)!=='number'||Math.abs(n)>1e7)throw Error('Invalid numeric field.');
  const k=path.at(-1);
  if(k==='attunementCost'&&(!Number.isInteger(n)||n<1||n>11))throw Error('Attunement cost must be an integer 1–11.');
  if(k==='maxRank'&&(!Number.isInteger(n)||n<0||n>99))throw Error('Rank cap must be an integer 0–99.');
  if(k==='tier'&&(!Number.isInteger(n)||n<1||n>4))throw Error('Combat tier must be an integer 1–4.');
  if(path.includes('perkRanks')&&(!Number.isInteger(n)||n<0||n>99))throw Error('Bonus rank must be an integer 0–99.');
  if((path.includes('trinketDefinitions')&&(path.includes('stats')||path.includes('companion'))||path.includes('weaponShapes')||path.includes('metalProfiles')||k==='multiplier')&&n<=0)throw Error('Multiplier must be positive.');
}
function change(path,n){
  validateNumber(path,n);const key=JSON.stringify(path),original=lookup(base,path);
  set(draft,path,n);if(n===original)delete edits[key];else edits[key]=n;changed();
}
function changed(){ $('changes').textContent=Object.keys(edits).length+' shared edits · '+Object.keys(overrides).length+' rank overrides'; schedule(); }
function schedule(){if(pending)return;pending=true;requestAnimationFrame(()=>{pending=false;renderResults();});}
function inputNumber(parent,label,value,onChange,{min,max,step='any',baseline,detail}={}){
  const row=make('label',undefined,'field'),caption=make('span',label);
  if(baseline!==undefined)caption.append(make('small','Baseline: '+fmt(baseline)));
  if(detail)caption.append(make('small',detail));
  const i=make('input');i.type='number';i.step=step;i.value=String(value);if(min!==undefined)i.min=min;if(max!==undefined)i.max=max;
  i.setAttribute('aria-label',label);
  i.addEventListener('change',()=>{try{if(i.value.trim()===''||!i.checkValidity())throw Error('Enter a valid number for '+label);const n=Number(i.value);onChange(n);i.defaultValue=i.value;status('Draft updated.');}catch(e){i.value=i.defaultValue;status(e.message,true);}});
  i.defaultValue=i.value;row.append(caption,i);parent.append(row);return i;
}
function select(parent,label,values,value,callback){
  const l=make('label',label+' '),s=make('select');s.setAttribute('aria-label',label);
  for(const entry of values){const [v,t]=Array.isArray(entry)?entry:[entry,readable(entry)];const o=make('option',t);o.value=String(v);s.append(o);}
  s.value=String(value);s.addEventListener('change',()=>callback(s.value));l.append(s);parent.append(l);return s;
}
function check(parent,label,k,rerender=false){
  const l=make('label'),i=make('input');i.type='checkbox';i.checked=!!settings[k];i.addEventListener('change',()=>{settings[k]=i.checked;rerender?render():schedule();});l.append(i,document.createTextNode(label));parent.append(l);
}
function settingSelect(parent,label,k,values,convert=x=>x,rerender=false){return select(parent,label,values,settings[k],x=>{settings[k]=convert(x);rerender?render():schedule();});}
function tabsUI(){const n=$('tabs');n.replaceChildren();for(const [id,label] of tabs){const b=make('button',label);b.setAttribute('aria-selected',String(id===tab));b.addEventListener('click',()=>{tab=id;query='';render();});n.append(b);}}
function groupPicker(c,combined=false){
  const groups=draft.core.masteryGroups.map((g,i)=>[i,g]).filter(([,g])=>!combined||g.owner==='player'&&g.attack!=='blinkDodge');
  if(!groups.some(([i])=>i===groupIndex))groupIndex=groups[0][0];
  select(c,'Attack',groups.map(([i,g])=>[i,g.owner+' · '+readable(g.attack)+' · '+g.type]),groupIndex,x=>{groupIndex=Number(x);render();});
  settingSelect(c,'Mastery rank','rank',[0,1,2,3,4,5],Number,true);check(c,'All lessons learned','lessons',true);
  settingSelect(c,'Immundanity','immundanity',[0,1,2,3,4,5,6],Number);
  if(!combined){settingSelect(c,'Quick condition stacks','conditionStacks',[[1,'Primary only (secondary configured)'],[2,'Normal condition'],[4,'Both conditions']],Number);settingSelect(c,'Target pre-hit state','targetPronePower',[[1,'Standing'],[1.75,'Temporary knockdown'],[2.5,'Zero Footing prone']],Number);}
}
function gearControls(c){settingSelect(c,'Attunement','budget',Array.from({length:12},(_,i)=>i),Number,true);check(c,'Allow duplicate copies','duplicates',true);}
function weaponControls(c){check(c,'Compatible modular pairs','modular');settingSelect(c,'Metal','metal',['all',...Object.keys(draft.core.metalProfiles)]);settingSelect(c,'Max reforge rank','reforge',draft.core.reforgeRanks.filter(r=>r.obtainable).map(r=>r.rank),Number);check(c,'Include lower reforge ranks','allReforges');}
function scenarioUI(){
  const panel=$('scenario');panel.replaceChildren(make('h2','Available build options'));const c=make('div',undefined,'controls');panel.append(c);
  if(tab==='mastery'||tab==='combined')groupPicker(c,tab==='combined');
  if(['trinket','companion','combined'].includes(tab))gearControls(c);
  if(tab==='trinket'||tab==='combined'){check(c,'Wearer below 35% Health','lowHealth');check(c,'Target prone','prone');}
  if(tab==='trinket'){check(c,'Ranged','ranged',true);check(c,'Heavy','heavy',true);check(c,'Quick','quick',true);check(c,'Defensive counter','defensive',true);const opts=M.trinketMetrics(draft.core,settings);if(metric!=='all'&&!opts.some(m=>m.id===metric))metric='all';select(c,'Objective',[['all','All accessory objectives'],...opts.map(m=>[m.id,m.label])],metric,x=>{metric=x;render();});}
  if(tab==='weapon'||tab==='combined')weaponControls(c);
  if(tab==='perk'||tab==='combined')settingSelect(c,'Combat points','perkBudget',Array.from({length:Math.min(100,draft.core.combatPerkMaxPoints)+1},(_,i)=>i),Number);
  if(tab==='companion'){
    const pets=[...new Set(draft.core.masteryGroups.filter(g=>g.owner!=='player').map(g=>g.owner))];
    settingSelect(c,'Species','species',pets,x=>x,true);
    const attacks=[...new Set(draft.core.masteryGroups.filter(g=>g.owner===settings.species).map(g=>g.attack))];if(!attacks.includes(settings.attack))settings.attack=attacks[0];
    settingSelect(c,'Attack','attack',attacks);settingSelect(c,'Training level','companionLevel',Array.from({length:31},(_,i)=>i),Number);
    check(c,'Sicced mark active','marked');settingSelect(c,'Formula rank','formulaRank',[1,2,3,4,5],Number);settingSelect(c,'Immundanity','immundanity',[0,1,2,3,4,5,6],Number);check(c,'Owner downed','ownerDowned');
  }
  if(tab==='data')panel.append(make('p','Other authored values are editable here for later review; the current solver does not evaluate all of these systems.','muted'));
}
function witness(side){
  const detail=make('details'),sum=make('summary','Build: '+(side.cost!==undefined?side.cost+' attunement · ':'')+(side.picks?.length||0)+' choices');detail.append(sum);
  if(!side.picks?.length)detail.append(make('p','No relevant selections.'));
  for(const p of side.picks||[]){const text=(p.rank?'Rank '+p.rank+' · ':'')+(p.count!==undefined?p.count+' × ':'')+p.label+(p.value!==undefined?' ('+fmt(p.value)+')':'');detail.append(make('div',text));}
  return detail;
}
function renderTable(parent,rows,originals){
  const table=make('table'),head=make('tr');for(const name of ['Effect','Min','Max','Baseline min–max'])head.append(make('th',name,name==='Effect'?'':'number'));table.append(append(make('thead'),head));
  const body=make('tbody');for(const r of rows){
    const o=originals.find(x=>x.id===r.id),tr=make('tr'),name=make('td',readable(r.label));const a=make('td',fmt(r.min.value),'number'),b=make('td',fmt(r.max.value),'number');
    if(o&&(Math.abs(r.min.value-o.min.value)>1e-7||Math.abs(r.max.value-o.max.value)>1e-7)){a.classList.add('good');b.classList.add('good');}
    const witnessCell=make('td',o?fmt(o.min.value)+' – '+fmt(o.max.value):'—','number');name.append(witness(r.min),witness(r.max));name.querySelectorAll('summary')[0].prepend('Min · ');name.querySelectorAll('summary')[1].prepend('Max · ');
    tr.append(name,a,b,witnessCell);body.append(tr);
  }table.append(body);parent.append(table);
}
function resultsFor(x,ov){
  const d=x.core,s=x.support,g=d.masteryGroups[groupIndex],p=x.pairs.pairs;
  if(tab==='mastery')return M.masteryRanges(d,g,settings,ov);
  if(tab==='combined')return M.combinedHealth(d,p,g,settings,ov);
  if(tab==='trinket'){const ms=M.trinketMetrics(d,settings).filter(m=>metric==='all'||m.id===metric);const rows=ms.map(m=>M.searchTrinkets(d,settings,m));return {rows,count:rows.reduce((n,r)=>n+r.count,0),scope:'Exact per-objective accessory allocations; each row is a separate build. Unused budget allowed; unrelated accessories omitted.'};}
  if(tab==='weapon')return {...M.weaponRanges(d,p,settings),scope:settings.modular?'Compatible authored pairs, all donors assumed unlocked; static shape/material/rank indices, not actual damage per second.':'Standalone shape/type envelope; the two damage tags are hypothetical, not all authored standalone weapons. Static indices, not actual damage per second.'};
  if(tab==='companion')return M.companionRanges(d,s,settings);
  if(tab==='perk')return {rows:M.perkRanges(d,settings),scope:'Purchased ranks only, with tier prerequisites and point budget. Bonus ranks from trinkets are separate.'};
  return {rows:[],scope:'These values have not yet been connected to a mathematical objective. Editing them stores a draft only.'};
}
function renderResults(){
  const panel=$('results');panel.replaceChildren();
  try{
    const result=resultsFor(draft,overrides),original=resultsFor(base,{});
    if(result.count!==undefined)panel.append(make('p',result.count.toLocaleString('en-US')+' relevant configurations'+(tab==='mastery'?' (solved rank by rank, without expanding all combinations)':''),'good'));
    if(result.budget!==undefined)panel.append(make('p','Training budget: '+result.budget+' · Sicced: '+fmt(result.mark)+'×','good'));
    if(result.power!==undefined)panel.append(make('p','Mastery power: '+fmt(result.power)+'×','muted'));
    if(result.scope)panel.append(make('p',result.scope,'muted'));
    if(tab==='mastery')panel.append(make('p','Additive coefficients and stat deltas. Rank rows are independent; conditional effects remain conditional. Knockdown seconds are summed with actual proc scaling. Other debuff durations and instant effects are listed separately rather than assumed to stack.','muted'));
    if(result.rows.length)renderTable(panel,result.rows,original.rows);else panel.append(make('p','No additive result in this selection.','muted'));
    if(result.nonAdditive?.length){const det=make('details');det.append(make('summary','Conditional debuffs / instant effects ('+result.nonAdditive.length+')'));for(const r of result.nonAdditive)det.append(make('div','Rank '+r.rank+' · '+r.label+' · '+JSON.stringify(r.debuff||r.instant)));panel.append(det);}
  }catch(e){panel.append(make('p',e.message,'error'));status('Calculation blocked: '+e.message,true);}
}
function numericLeaves(o,path,out=[]){if(typeof o==='number'){if(editable(path))out.push(path);}else if(o&&typeof o==='object'){for(const [k,v] of Object.entries(o))if(safeKey(k))numericLeaves(v,[...path,k],out);}return out;}
function fieldsFor(parent,paths,filter=''){
  const list=paths.filter(p=>p.join(' ').toLowerCase().includes(filter.toLowerCase()));const display=list.slice(0,350);
  for(const p of display)inputNumber(parent,readable(p.slice(2).join(' / ')),lookup(draft,p),n=>change(p,n),{baseline:lookup(base,p)});
  if(!list.length)parent.append(make('p','No matching numeric fields.','muted'));
  if(list.length>display.length)parent.append(make('p','Showing first '+display.length+' of '+list.length+' fields. Search to narrow the selection.','muted'));
}
function searchBox(panel,callback){const search=make('input');search.className='value-search';search.type='search';search.placeholder='Filter values…';search.value=query;search.setAttribute('aria-label','Filter values');search.addEventListener('input',()=>{query=search.value;callback();});panel.append(search);}
function masteryEditor(panel){
  const g=draft.core.masteryGroups[groupIndex];const controls=make('div',undefined,'controls');panel.append(controls);
  select(controls,'Edit rank',[1,2,3,4,5],editRank,x=>{editRank=Number(x);renderEditor();});
  const l=make('label'),c=make('input');c.type='checkbox';c.checked=shared;c.addEventListener('change',()=>{shared=c.checked;renderEditor();});l.append(c,document.createTextNode('Edit shared effect across every rank/attack'));controls.append(l);
  panel.append(make('p',shared?'Shared edits affect every occurrence of the same option ID. A rank-specific override takes precedence.':'Edits are specific to this attack, type, rank and option. Other ranks stay unchanged.','muted'));
  const row=g.ranks.find(r=>r.rank===editRank),container=make('div',undefined,'rank-options scroll');
  for(const id of row.options){
    const o=M.masteryOption(draft.core,g,editRank,id,overrides),b=base.core.masteryOptions[id],card=make('div',undefined,'option');card.append(make('h3',o.label+' · '+id));if(!settings.lessons&&!row.options.slice(0,2).includes(id))card.append(make('small','Lesson required; excluded from current calculation.'));
    for(const [f,obj] of Object.entries(o))if(obj&&typeof obj==='object')for(const [k,v] of Object.entries(obj))if(typeof v==='number'){
      const value=shared?draft.core.masteryOptions[id][f][k]:v;
      inputNumber(card,readable(f+' / '+k),value,n=>{
        if(shared){change(['core','masteryOptions',id,f,k],n);return;}
        if(!Number.isFinite(n)||Math.abs(n)>1e7)throw Error('Invalid mastery value.');
        const key=g.owner+'/'+g.attack+'/'+g.type+'/'+editRank+'/'+id;
        const data=overrides[key]||={};const field=data[f]||={};
        if(n===draft.core.masteryOptions[id][f][k])delete field[k];else field[k]=n;
        if(!Object.keys(field).length)delete data[f];if(!Object.keys(data).length)delete overrides[key];changed();
      },{baseline:b[f]?.[k]});
    }container.append(card);
  }
  panel.append(container);
}
function gearEditor(panel){
  const content=make('div',undefined,'scroll');
  const render=()=>{content.replaceChildren();const m=M.trinketMetrics(draft.core,settings).find(x=>x.id===metric);const relevant=t=>tab!=='trinket'||metric==='all'||Object.entries(m.keys).some(([ch,ks])=>ks.some(k=>Object.hasOwn(t.effects?.[ch]||{},k)));
    for(const t of Object.values(draft.core.trinketDefinitions).filter(t=>relevant(t)&&JSON.stringify(t).toLowerCase().includes(query.toLowerCase()))){
      const d=make('details');d.open=true;d.append(make('summary',t.displayName||t.id));
      inputNumber(d,'Available copies',Math.min(settings.duplicates?11:1,settings.stock[t.id]??11),n=>{if(!Number.isInteger(n)||n<0||n>11)throw Error('Copies must be 0–11.');settings.stock[t.id]=n;schedule();},{min:0,max:settings.duplicates?11:1,step:1});
      fieldsFor(d,numericLeaves(t,['core','trinketDefinitions',t.id]).filter(p=>p.includes('effects')||p.at(-1)==='attunementCost'));content.append(d);
    }
  };searchBox(panel,render);panel.append(content);render();
}
function genericEditor(panel){
  let list;
  if(tab==='weapon')list=['weaponShapes','metalProfiles','reforgeRanks'].flatMap(k=>numericLeaves(draft.core[k],['core',k]));
  else if(tab==='perk')list=numericLeaves(draft.core.combatPerks,['core','combatPerks']);
  else if(tab==='companion')list=[...numericLeaves(draft.core.companionTraining,['core','companionTraining']),...numericLeaves(draft.support.tactical,['support','tactical']),...numericLeaves(draft.core.enchantments.tuning,['core','enchantments','tuning'])];
  else{
    const sections=['resources','attackValues','enchantments','companionTraining','alchemy','clothing','armor','prayers','mount','fey','tactical','ranged'];
    select(panel,'Data group',sections,dataSection,x=>{dataSection=x;query='';renderEditor();});
    const root=Object.hasOwn(draft.core,dataSection)?'core':'support';list=numericLeaves(draft[root][dataSection],[root,dataSection]);
    panel.append(make('p','Data entry only in this tab. Changes to unevaluated fields do not affect the displayed extrema.','muted'));
  }
  const box=make('div',undefined,'scroll');const paint=()=>{box.replaceChildren();fieldsFor(box,list,query);};searchBox(panel,paint);panel.append(box);paint();
}
function renderEditor(){
  const panel=$('editor');panel.replaceChildren();
  if(tab==='mastery'||tab==='combined'){masteryEditor(panel);if(tab==='combined'){const d=make('details');d.append(make('summary','Edit gear availability and values'));gearEditor(d);panel.append(d);}}
  else if(tab==='trinket')gearEditor(panel);
  else {genericEditor(panel);if(tab==='companion'){const d=make('details');d.append(make('summary','Companion trinket availability and values'));gearEditor(d);panel.append(d);}}
}
function render(){tabsUI();scenarioUI();renderEditor();renderResults();changed();}
function exportDraft(){
  const data={schema:'hobunji.balance-draft.v1',baseline:base.core.baseline,edits:Object.entries(edits).map(([path,value])=>({path:JSON.parse(path),value})),overrides,settings,groupIndex};
  const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=make('a');a.href=url;a.download='hobunji-balance-draft.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);status('Draft exported. No game files changed.');
}
function importDraft(data){
  if(data.schema!=='hobunji.balance-draft.v1'||data.baseline!==base.core.baseline||!Array.isArray(data.edits))throw Error('Incompatible draft or baseline revision.');
  const next=clone(base),changes={};for(const {path,value} of data.edits){if(!Array.isArray(path))throw Error('Invalid path');validateNumber(path,value);set(next,path,value);if(value!==lookup(base,path))changes[JSON.stringify(path)]=value;}
  const ov=data.overrides||{},validKeys=new Set();for(const g of next.core.masteryGroups)for(const r of g.ranks)for(const id of r.options){const key=g.owner+'/'+g.attack+'/'+g.type+'/'+r.rank+'/'+id;validKeys.add(key);if(Object.hasOwn(ov,key))M.masteryOption(next.core,g,r.rank,id,ov);}
  if(Object.keys(ov).some(k=>!validKeys.has(k)))throw Error('Unknown mastery override.');
  const nextSettings=clone(initialSettings);for(const [k,v] of Object.entries(data.settings||{})){if(!Object.hasOwn(nextSettings,k)||k==='stock')continue;if(typeof v===typeof nextSettings[k])nextSettings[k]=v;}
  if(![1,2,4].includes(nextSettings.conditionStacks)||![1,1.75,2.5].includes(nextSettings.targetPronePower))throw Error('Invalid proc scenario');
  const bounds={budget:[0,11],rank:[0,5],immundanity:[0,6],formulaRank:[1,5],companionLevel:[0,30],perkBudget:[0,100],reforge:[1,24]};
  for(const [k,[lo,hi]] of Object.entries(bounds))if(!Number.isInteger(nextSettings[k])||nextSettings[k]<lo||nextSettings[k]>hi)throw Error('Invalid setting '+k);
  if(nextSettings.metal!=='all'&&!Object.hasOwn(next.core.metalProfiles,nextSettings.metal))throw Error('Unknown metal');
  for(const [id,n] of Object.entries(data.settings?.stock||{})){if(!Object.hasOwn(next.core.trinketDefinitions,id)||!Number.isInteger(n)||n<0||n>11)throw Error('Invalid stock '+id);nextSettings.stock[id]=n;}
  draft=next;edits=changes;overrides=clone(ov);settings=nextSettings;groupIndex=Number.isInteger(data.groupIndex)&&next.core.masteryGroups[data.groupIndex]?data.groupIndex:0;render();status('Draft imported.');
}
async function start(){
  try{
    base=Object.fromEntries(await Promise.all(Object.entries(paths).map(async([key,path])=>{const r=await fetch(path);if(!r.ok)throw Error('Could not load '+path+' ('+r.status+')');return [key,await r.json()];})));
    if(base.core.baseline!==base.support.baseline||base.pairs.baseline!==base.core.baseline)throw Error('Snapshot revision mismatch');
    draft=clone(base);initialSettings={budget:11,duplicates:true,stock:{},lowHealth:false,prone:false,ranged:false,heavy:false,quick:false,defensive:false,rank:5,lessons:true,conditionStacks:2,targetPronePower:1,immundanity:0,marked:true,formulaRank:5,companionLevel:30,ownerDowned:false,species:'gar-wolf',attack:'pounce',metal:'all',reforge:22,allReforges:false,modular:true,perkBudget:base.core.combatPerkMaxPoints};settings=clone(initialSettings);
    groupIndex=Math.max(0,draft.core.masteryGroups.findIndex(g=>g.owner==='player'&&g.attack==='swingCombo'&&g.type==='sharp'));
    $('export').addEventListener('click',exportDraft);$('import').addEventListener('click',()=>$('file').click());$('file').addEventListener('change',async()=>{try{const f=$('file').files[0];if(f)importDraft(JSON.parse(await f.text()));}catch(e){status(e.message,true);}finally{$('file').value='';}});
    $('reset').addEventListener('click',()=>{draft=clone(base);edits={};overrides={};settings=clone(initialSettings);render();status('All draft changes reset.');});
    render();status('Loaded baseline '+base.core.baseline.slice(0,12)+'. No game state loaded.');
  }catch(e){status(e.message,true);}
}
start();
})();
