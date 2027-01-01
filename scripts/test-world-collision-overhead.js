'use strict';
// A door lintel stops things at its height but never a heightless "can I stand on this tile" query.
const assert=require('node:assert/strict');
const api=require('../docs/js/world-collision.js')||globalThis.WorldCollision;
api.registerCollider({area:'a',id:'lintel',role:'solid',overhead:true,bounds:{minX:0,maxX:1,minY:2.4,maxY:3.6,minZ:0,maxZ:1}});
assert.equal(api.blocksBox('a',.5,.5,.2),false);
assert.deepEqual(api.explain('a',.5,.5,.2),[]);
assert.equal(api.blocksBox('a',.5,.5,.2,.6),false,'walking under it');
assert.equal(api.blocksBox('a',.5,.5,.2,3),true,'a shot at its height');
console.log('ok test-world-collision-overhead');
