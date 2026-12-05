// Exercise real mail registration, queue ownership and reader callbacks without WebGL.
'use strict';
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const owned = new Set(), definitions = new Map();
let onRead, selected;
const window = {
  __hobunjiPlayerProfile: { characterId:'c', worldId:'w' },
  KeyItemSystem: {
    defineMany(items) { items.forEach(item => definitions.set(item.id, item)); },
    has(id) { return owned.has(id); },
    grant(id) { const granted = !owned.has(id); owned.add(id); return {ok:true, granted}; },
    revoke(id) { return {ok:true, removed:owned.delete(id)}; },
  },
  TownProposals: { openMail(letters,id,callback) { assert.equal(letters.length, 2); selected=id; onRead=callback; return true; } },
};
const document = { addEventListener(){}, createElement(){return {};}, head:{appendChild(){}} };
vm.runInNewContext(fs.readFileSync('docs/js/mail-delivery.js','utf8'),{window,document});
const mail = window.MailDelivery;
assert.equal(mail.register({id:'bad space',title:'Bad',from:'X',body:'Text'}),false);
for (const id of ['first','second']) assert.equal(mail.register({id,title:id,from:'A',body:'Hello'}),true);
assert.equal(mail.register({id:'first',title:'Other',from:'X',body:'Text'}),false);
assert.equal(mail.send('unknown').ok,false);
assert.equal(mail.send('first').queued,true);
assert.equal(mail.send('first').queued,false);
assert.equal(definitions.get('mail-pending:first').hidden,true);
assert.equal(definitions.get('mail-read:first').hidden,true);
assert.equal(mail.open('first'),false);
owned.add('mail:first'); owned.add('mail:second');
assert.equal(mail.send('first').queued,false);
assert.equal(definitions.get('mail:first').isUnread(),true);
assert.equal(mail.open('first'),true); assert.equal(selected,'first');
onRead('first');
assert.equal(definitions.get('mail:first').isUnread(),false);
assert.equal(definitions.get('mail:second').isUnread(),true);
onRead('second');
assert.equal(mail.snapshot().unread.length,0);
assert.equal(mail.received().length,2,'Read letters remain in the key item collection');
console.log('mail delivery ownership and unread state passed');
