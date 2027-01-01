'use strict';
const assert = require('node:assert/strict'); // Execute the actual modal and purchase authority together.
const fs = require('node:fs'); // Read shipped modules.
const vm = require('node:vm'); // Browser-free regression harness.
const events = new Map(); // Keyboard and controller events delivered through the public panel contract.
let document; // Supplies activeElement to the lightweight DOM focus implementation.
class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase(); this.children = []; this.attributes = {}; this.style = {};
    this.parentElement = null; this.listeners = {}; this.hidden = false; this.disabled = false;
    this.clientWidth = 360; this.offsetHeight = 1800; this.className = '';
    this.classList = {
      contains: value => this.className.split(' ').includes(value),
      add: value => { if (!this.classList.contains(value)) this.className += ' ' + value; },
      toggle: (value, enabled) => { this.className = this.className.split(' ').filter(item => item !== value).join(' '); if (enabled) this.classList.add(value); },
    };
  }
  appendChild(child) { child.parentElement = this; this.children.push(child); return child; }
  append(...children) { children.forEach(child => this.appendChild(child)); }
  replaceChildren(...children) { for (const child of this.children) child.parentElement = null; this.children = []; this.append(...children); }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this); this.parentElement = null; }
  setAttribute(key, value) { this.attributes[key] = value; }
  removeAttribute(key) { delete this.attributes[key]; }
  addEventListener(type, callback) { (this.listeners[type] ||= []).push(callback); }
  dispatchEvent(event) { for (const callback of this.listeners[event.type] || []) callback(event); return !event.defaultPrevented; }
  matches(selector) { return selector[0] === '.' ? this.className.split(' ').includes(selector.slice(1)) : this.tagName === selector.toUpperCase(); }
  querySelectorAll(selector) { return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  focus() { document.activeElement = this; }
  click() { if (!this.disabled) this.onclick?.(); }
}
document = { currentScript: { src: 'https://game.test/js/town-proposals.js' }, body: new Element('body'), head: new Element('head'), createElement: tag => new Element(tag), addEventListener(type, fn) { events.set(type, fn); } };
const window = { addEventListener(type, fn) { events.set(type, fn); }, location: { pathname: '/index.html' } }; // Only actual browser boundaries are stubbed.
const context = vm.createContext({ window, document, console, URL, Image: class {}, ResizeObserver: class { observe() {} disconnect() {} } }); // No fake feature implementation.
for (const file of ['docs/config/modular-weapons.js', 'docs/js/modular-weapons.js', 'docs/js/town-mine.js', 'docs/js/town-proposals.js']) vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
const inventory = {}, mine = window.TownMine, proposals = window.TownProposals; // Live resources change after opening to test purchase-time validation.
let saves = 0, blocked = false; // Verify modal input ownership and exactly-once persistence.
mine.init({ inventory, woodItemKeys: ['pineLog', 'shadewoodLog'], save() { saves++; } });
proposals.init({ inventory, ITEM_DEFS: {}, showToast() {}, setInteractionBlocked(value) { blocked = value; } });
assert.equal(proposals.makeInteractable().onAction('wrong').ok, false);
assert.equal(proposals.makeInteractable().onAction('obj_town_proposals').ok, true);
const root = document.body.children[0]; // The reader's event contract is what ControllerUI dispatches.
const press = action => root.dispatchEvent({ type: 'hobunji-controller-panel-action', detail: { action }, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } }); // A/B/LB/RB semantic actions.
const acceptButton = () => root.querySelector('.proposal-accept'); // Re-query after each real render.
assert.equal(blocked, true);
assert.equal(acceptButton().disabled, true);
assert.equal(root.querySelectorAll('.proposal-cost').length, 4);
assert(root.querySelectorAll('.proposal-cost').every(row => row.style.color === '#ab1919'));
press('confirm'); assert.equal(root.querySelector('.proposal-confirm'), null, 'unaffordable A never opens a purchase');
assert.equal(saves, 0);
Object.assign(inventory, { gold: 2000, stone: 200, pineLog: 40, shadewoodLog: 60, bar_tinBronze: 29 });
press('next');
assert.equal(acceptButton().disabled, true);
assert.equal(root.querySelectorAll('.proposal-cost').filter(row => row.style.color === '#156c33').length, 3, 'fractions are independently colored');
inventory.bar_tinBronze = 30;
press('previous');
assert.equal(acceptButton().disabled, false);
acceptButton().click(); assert(root.querySelector('.proposal-confirm'));
assert.equal(saves, 0, 'accepting a letter only asks for confirmation');
press('cancel'); assert.equal(root.querySelector('.proposal-confirm'), null); assert.equal(root.hidden, false);
acceptButton().click(); root.querySelector('.proposal-confirm-actions').children[1].click();
assert.equal(root.querySelector('.proposal-confirm'), null, 'clickable No cancels without closing the letter');
press('confirm'); inventory.gold = 0; press('confirm');
assert.equal(mine.hasImprovement('foundry'), false, 'confirmation rechecks a changed inventory');
assert.equal(inventory.stone, 200); assert.equal(saves, 0);
inventory.gold = 2000;
press('next'); press('confirm');
root.querySelector('.proposal-confirm-actions').children[0].click();
assert.equal(mine.hasImprovement('foundry'), true);
assert.equal(saves, 1);
assert.equal(inventory.gold, 0); assert.equal(inventory.pineLog, 0); assert.equal(inventory.shadewoodLog, 0);
assert.equal(inventory.stone, 0); assert.equal(inventory.bar_tinBronze, 0);
assert.equal(acceptButton().disabled, true);
press('confirm'); assert.equal(saves, 1, 'repeated A cannot buy an accepted proposal twice');
assert.equal(mine.getTownValue(), 3);
const saved = mine.serialize(); // Existing save authority, including compatibility with the smithy's old purchases.
mine.restore(saved); proposals.close(); proposals.open();
assert.equal(acceptButton().disabled, true);
press('cancel'); assert.equal(root.hidden, true); assert.equal(blocked, false);
mine.restore({}); Object.assign(inventory, { gold: 2000, stone: 200, pineLog: 100, bar_tinBronze: 30 });
const frame = { pad: {}, pressed: new Set(), isDown: () => true }; // Opening interaction still holds the player's remapped A/confirm input.
window.ControllerInput = { frame: () => frame };
window.InputBindings = { getCurrentBindings: () => ({ controller: { uiConfirm: 'Button2' } }) };
proposals.open(); press('confirm');
assert.equal(root.querySelector('.proposal-confirm'), null, 'held opening interaction does not also accept a letter');
frame.pressed.add('Button2'); press('confirm');
assert(root.querySelector('.proposal-confirm'), 'a fresh mapped confirm press opens the question');
press('confirm');
assert.equal(mine.hasImprovement('foundry'), true, 'controller A confirms the purchase');
assert.equal(saves, 2);
press('cancel'); assert.equal(blocked, false);
// Mail mode uses the same reader but cannot purchase or unpause the underlying Pack.
const menu = new Element('div'); menu.inert = false;
document.getElementById = id => id === 'menuPanel' ? menu : null;
document.querySelectorAll = () => [];
const read = [];
blocked = true; // The actual Pack is paused before the letter is opened.
const keydown = (key, shiftKey=false) => {
  const event={key,shiftKey,stopped:false,prevented:false,stopImmediatePropagation(){this.stopped=true;},preventDefault(){this.prevented=true;}};
  events.get('keydown')(event); return event;
};
const mail = [{id:'a',title:'First letter',from:'A',body:'One'},{id:'b',title:'Second letter',from:'B',body:'Two'}];
assert.equal(proposals.openMail(mail, 'b', id => read.push(id)), true);
assert.equal(menu.inert, true);
assert.equal(root.querySelector('.proposal-accept'), null);
assert.equal(root.querySelectorAll('.proposal-cost').length, 0);
assert.equal(root.querySelector('h2').textContent, 'Second letter');
assert.equal(read.join(','), 'b');
assert.equal(keydown('i').stopped,true,'Inventory shortcut cannot close the underlying Pack');
assert.equal(keydown('m').stopped,true,'Map shortcut cannot switch the underlying Pack');
assert.equal(keydown('Tab').prevented,true,'keyboard fallback keeps focus inside the reader');
assert(root.querySelectorAll('button').includes(document.activeElement));
assert.equal(keydown('Tab',true).stopped,true);
press('confirm'); assert.equal(saves, 2, 'mail never purchases a proposal');
press('previous'); assert.equal(read.join(','), 'b,a');
press('cancel'); assert.equal(menu.inert, false); assert.equal(root.hidden, true);
assert.equal(blocked, true, 'mail must not release the existing Pack pause');
assert.equal(keydown('i').stopped,false,'closed reader no longer owns shortcuts');
// Reading from Orders may remove the unread row before the reader closes.
const orderOpener = new Element('button');
orderOpener.closest = selector => selector === '#invOrdersSection' ? menu : null;
orderOpener.isConnected = true;
let orderFocusRestored = 0;
window.OrdersPanel = { focusSelection: () => { orderFocusRestored++; return true; } };
orderOpener.focus();
assert.equal(proposals.openMail(mail, 'a', () => { orderOpener.isConnected = false; }), true);
press('cancel');
assert.equal(orderFocusRestored, 1, 'closing a newly read letter restores focus to the current Orders selection');
assert.equal(menu.inert, false);
blocked = false; // Simulate the player closing the Pack before visiting the proposal desk.
proposals.open(); assert.equal(root.querySelector('h2').textContent, 'A Foundry for Hobunji Hollow');
proposals.close();
// Schedule uses exactly the same paper but only calls the duel reservation authority.
let reservation=null, signCalls=0;
const scheduleRows=[{index:0,time:'15:15',fighters:['Oddclaw','Sloomi'],status:'Upcoming',signable:true},{index:1,time:'16:00',fighters:['Taku’a','Nashkha'],status:'Upcoming',signable:true}];
window.FestivalDuels={
  nearBoard:()=>true,canOpenBoard:()=>!blocked,
  boardData:()=>({rows:scheduleRows,next:0,canSign:!reservation,signup:reservation}),
  signUp(index){signCalls++;reservation={after:index,opponentName:'Namu’i',time:'16:45',ready:false,done:false};return {ok:true,message:'Signed up'};},
  cancelSignup(){reservation=null;return {ok:true,message:'Withdrawn'};}
};
frame.pressed.clear();
assert(proposals.openDuelSchedule());assert(blocked);
assert.equal(root.querySelector('h2').textContent,'Evening sparring programme');
assert(acceptButton().textContent.includes('15:15'));
press('confirm');press('confirm');assert.equal(signCalls,0,'repeated held confirm cannot sign up');
press('next');assert(acceptButton().textContent.includes('16:00'));
frame.pressed.add('Button2');press('confirm');assert.equal(signCalls,1);assert.equal(reservation.after,1);
assert.equal(root.querySelectorAll('.proposal-cost').length,0);assert.equal(saves,2,'schedule must not purchase a foundry');
acceptButton().click();assert.equal(reservation,null);
press('cancel');assert.equal(blocked,false);assert.equal(root.hidden,true);
proposals.open();assert.equal(root.querySelector('h2').textContent,'A Foundry for Hobunji Hollow');proposals.close();
console.log('Town proposal, mail and duel schedule reader modes passed');
