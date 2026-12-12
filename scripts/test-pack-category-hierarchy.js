'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const game = fs.readFileSync('docs/game.js','utf8'); // Execute the shipping selection owner and category predicates.
const html = fs.readFileSync('docs/index.html','utf8'); // Uses the real authored group membership, ordering and startup state.
const start = game.indexOf('      function bindPackCategoryTabs(');
const end = game.indexOf('      bindPackCategoryTabs(document',start);
assert(start >= 0 && end > start);
const bind = vm.runInNewContext(game.slice(start,end)+'\nbindPackCategoryTabs');
function parseButtons(pattern,group) {
  return Array.from(html.matchAll(pattern),match=>{
    const attrs = match[0], active = attrs.includes(' active"'); // Mirror only the real button properties required by bindPackCategoryTabs.
    const classes = new Set(active ? ['active'] : []);
    return {dataset:group?{packGroup:match[1]}:{cat:match[1],packParent:match[2]},
      hidden:/\shidden(?:\s|>)/.test(attrs), attrs:{}, classList:{toggle(name,value){if(value)classes.add(name);else classes.delete(name);},contains:name=>classes.has(name)},
      getAttribute(key){return this.attrs[key] ?? null;}, setAttribute(key,value){this.attrs[key]=value;}, addEventListener(_,callback){this.click=callback;}};
  });
}
const groups=parseButtons(/<button[^>]*data-pack-group="([^"]+)"[^>]*>/g,true);
const filters=parseButtons(/<button[^>]*data-cat="([^"]+)" data-pack-parent="([^"]+)"[^>]*>/g,false);
const selections=[]; // Records the exact existing Pack filter invoked by each selection.
bind({querySelectorAll:selector=>selector==='.inv-cat-group'?groups:filters},cat=>selections.push(cat));
const visible=()=>filters.filter(button=>!button.hidden).map(button=>button.dataset.cat);
const choose=id=>groups.find(button=>button.dataset.packGroup===id).click();
const filter=id=>filters.find(button=>button.dataset.cat===id);
assert.deepEqual(visible(),['all'],'Initial All view shows only its matching subcategory');
choose('equipment');
assert.deepEqual(visible(),['equipment','weapon','trinket','clothing','tool']);
assert.equal(selections.at(-1),'equipment');
const beforeRepeat=selections.length;
choose('equipment');
assert.equal(selections.length,beforeRepeat,'Reselecting active aggregate avoids rebuilding the grid');
filter('trinket').click();
assert.equal(selections.at(-1),'trinket');
assert.equal(filter('trinket').attrs['aria-pressed'],'true');
assert.equal(groups.find(button=>button.dataset.packGroup==='equipment').attrs['aria-pressed'],'true');
choose('foodFarm');
assert.deepEqual(visible(),['foodFarm','food','crop','seed','processed','fish','livestock']);
assert.equal(selections.at(-1),'foodFarm');
filter('trinket').click();
assert.equal(selections.at(-1),'foodFarm','Hidden filters cannot be activated accidentally');
choose('resources');
assert.deepEqual(visible(),['resources','material','ore','reagent','dye']);
choose('misc');
assert.deepEqual(visible(),['misc','furniture','plans','other']);
choose('recent');
assert.deepEqual(visible(),['recent']);
assert.equal(selections.at(-1),'recent');
choose('all');
assert.deepEqual(visible(),['all']);
assert.equal(selections.at(-1),'all');
assert.equal(filters.filter(button=>button.classList.contains('active')).length,1,'Only one actual filter may be selected');
console.log('Pack broad and specific category selection passed');
