#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const window = { FarmExpansion:{bounds:{minCol:-4,cols:8,rows:5}} };
const context = vm.createContext({ window, console });
vm.runInContext(fs.readFileSync('docs/js/farm-buildings.js','utf8'), context);
const api = window.FarmBuildings;
const types = {GRASS:'grass',WEEDS:'weeds',ROCK:'rock',SHRUB:'shrub',TILLED:'tilled',PATH:'path'};
const grid = Array.from({length:5},()=>Object.fromEntries(Array.from({length:12},(_,i)=>[i-4,{type:'path'}])));
const nursery = {id:'nursery',kind:'barn',tier:'nursery',nursery:true,stage:'built',col:4,row:0,w:3,h:2};
const list = [nursery], objects = new Map();
let saves=0, rejected=true, owner=true;
api.init({COLS:8,ROWS:5,TileType:types,worldObjects:objects,getGrid:()=>grid,getFarmBuildings:()=>list,
  getHousePieceRects:()=>[],hasFarmPermission:()=>owner,markTileDirty(){},saveFarmLayout(){saves++;return !rejected;}});
api.spawnEntry = entry => {
  entry._worldObj = {id:entry.id};
  for(let r=entry.row;r<entry.row+entry.h;r++) for(let c=entry.col;c<entry.col+entry.w;c++) objects.set(c+','+r,entry._worldObj);
};
assert.equal(api.ensureTutorialBarn().ok,false,'protected paths must not be overwritten');
assert.equal(saves,0);
for(let r=1;r<4;r++) for(let c=-4;c<0;c++) grid[r][c].type='weeds';
grid[1][-4].dewPile='blue';
assert.equal(api.ensureTutorialBarn().ok,false,'dew pile blocks placement');
delete grid[1][-4].dewPile;
assert.equal(api.ensureTutorialBarn().ok,false,'save rejected');
assert.equal(saves,1); assert.equal(list.length,1); assert.equal(objects.size,0);
assert.equal(grid[1][-4].type,'weeds','rollback restores clearing');
rejected=false;
const result=api.ensureTutorialBarn();
assert.equal(result.ok,true); assert.equal(result.created,true);
assert.equal(result.entry.col,-4); assert.equal(result.entry.tier,'small'); assert.equal(result.entry.stage,'built');
assert.equal(list.length,2); assert.equal(objects.size,12); assert.equal(saves,2);
assert.equal(api.ensureTutorialBarn().entry,result.entry); assert.equal(list.length,2); assert.equal(saves,2);
owner=false; assert.equal(api.ensureTutorialBarn().ok,false);
console.log('Tutorial barn grant: nursery excluded, free completed building, negative coordinates, blocked terrain, save rollback, duplicate prevention and ownership passed.');
