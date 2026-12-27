'use strict';

/**
 * tests/frappe.test.js — la frappe dans les champs du panneau : touches gardées,
 * virgule décimale, texte et curseur à travers les rendus, pré-contrôle différé.
 * Banc repris de ``these.test.js``.
 */
const test = require('node:test');
const assert = require('node:assert');

function makeElement(tag) {
  const element = {
    tagName: String(tag || 'div').toUpperCase(),
    children: [], style: {}, dataset: {}, innerHTML: '', listeners: {}, attributes: {},
    appendChild: function (child) { element.children.push(child); return child; },
    setAttribute: function (name, value) { element.attributes[name] = String(value); },
    getAttribute: function (name) {
      return Object.prototype.hasOwnProperty.call(element.attributes, name)
        ? element.attributes[name] : null;
    },
    addEventListener: function (type, fn) {
      element.listeners[type] = element.listeners[type] || [];
      element.listeners[type].push(fn);
    },
    querySelector: function () { return null; },
    querySelectorAll: function () { return []; },
    attachShadow: function () {
      element.shadowRoot = makeElement('#shadow');
      return element.shadowRoot;
    }
  };
  return element;
}

const documentStub = {
  documentElement: makeElement('html'),
  body: makeElement('body'),
  title: '',
  createElement: makeElement,
  addEventListener: function () { return undefined; },
  querySelector: function () { return null; },
  querySelectorAll: function () { return []; }
};

const posted = [];
const windowListeners = [];
global.window = {
  addEventListener: function (type, fn) { if (type === 'message') { windowListeners.push(fn); } },
  postMessage: function (message) { posted.push(message); },
  location: { origin: 'https://www.tradingview.com' }
};
global.document = documentStub;
global.location = global.window.location;

const i18n = require('../lib/i18n.js');
require('../lib/symbols.js');
require('../lib/alerts.js');
const apiLib = require('../lib/api.js');
require('../lib/draw.js');
require('../lib/outage.js');

const sent = [];
/* Réglable : rend les données (ou une promesse) du pré-contrôle. */
let precheckReply = () => ({ qty: 10 });
const createApi = apiLib.createApi;
apiLib.createApi = function () {
  return createApi({
    send: function (message) {
      sent.push(message);
      if (message.path === '/precheck') {
        return Promise.resolve(precheckReply(message)).then((data) => ({ ok: true, data: data }));
      }
      return Promise.resolve({ ok: true, data: {} });
    }
  });
};

const coach = require('../content.js');

function wait(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms || 0); });
}
const DEBOUNCE = 400;   /* au-delà des 300 ms du minuteur */

function shadow() { return documentStub.body.children[0].shadowRoot; }
function calls(path) { return sent.filter((m) => m.path === path); }
function draws() { return posted.filter((m) => m.type === 'draw:apply'); }

function click(action) {
  const target = { getAttribute: (name) => (name === 'data-omen-act' ? action : null) };
  shadow().listeners.click[0]({ target: target });
}

function fieldStub(name, extra) {
  return Object.assign({
    tagName: 'INPUT', value: '',
    getAttribute: (attr) => (attr === 'data-omen-field' ? name : null)
  }, extra || {});
}

function type(name, value, eventType) {
  const kind = eventType || 'input';
  shadow().listeners[kind][0]({ type: kind, target: fieldStub(name, { value: value }) });
}

function bridge(data) {
  windowListeners[0]({
    source: global.window, origin: global.window.location.origin,
    data: Object.assign({ omen: true, to: 'content', nonce: coach.state.nonce }, data)
  });
}

/* Achat en renfort, ticket ouvert et premier pré-contrôle passé. */
async function openBuy() {
  await wait();
  Object.assign(coach.state, {
    symbol: 'AAPL', mode: 'swing', price: 100, server_ok: true, ticket: null,
    alert_draft: null, brief: { position: { side: 'long' } }
  });
  precheckReply = () => ({ qty: 10 });
  click('buy');
  await wait(DEBOUNCE);
  sent.length = 0;
  posted.length = 0;
}

/* Le champ a le focus pendant ``act`` puis un rendu ; rend le champ neuf. */
function rerender(name, raw, act) {
  const root = shadow();
  const before = fieldStub(name, { value: raw, selectionStart: 2, selectionEnd: 2 });
  let focused = false;
  const after = fieldStub(name, { value: 'DU_HTML', focus: () => { focused = true; } });
  root.activeElement = before;
  root.querySelector = (sel) => (sel === '[data-omen-field="' + name + '"]' ? after : null);
  try {
    (act || coach.render)();
  } finally {
    root.activeElement = null;
    root.querySelector = () => null;
  }
  after.focused = focused;
  return after;
}

function inputValue(name) {
  const found = shadow().innerHTML.match(
    new RegExp('data-omen-field="' + name + '" value="([^"]*)"'));
  return found && found[1];
}

/* Une demande sans réponse garderait le processus en vie. */
const held = [];
test.after(function () {
  coach.stopTimers();
  held.forEach((one) => one.resolve({}));
});

test('keydown, keypress et keyup ne sortent pas d’un champ', async () => {
  await openBuy();
  for (const kind of ['keydown', 'keypress', 'keyup']) {
    let stopped = 0;
    const press = (target) => (shadow().listeners[kind] || []).forEach((fn) => fn(
      { type: kind, key: '7', target: target, stopPropagation: () => { stopped += 1; } }));
    press(fieldStub('stop'));
    press(fieldStub('thesis'));
    assert.strictEqual(stopped, 2, kind);
    press({ getAttribute: () => null });
    assert.strictEqual(stopped, 2, kind + ' hors champ');
  }
});

test('typedNum', () => {
  const cases = [
    ['73,5', 73.5], ['73.5', 73.5], ['1 234,50', 1234.5], ['1\u00a0234,50', 1234.5],
    ['1\u202f234', 1234], ["1'234.5", 1234.5], ['1’234.5', 1234.5],
    ['1.234,5', 1234.5], ['1,234.5', 1234.5], ['73,', 73],
    ['', null], ['   ', null],
    ['abc', undefined], ['7x', undefined], ['0x10', undefined],
    ['1,2,3', undefined], ['-', undefined]
  ];
  for (const [raw, expected] of cases) {
    assert.strictEqual(coach.typedNum(raw), expected, JSON.stringify(raw));
  }
});

test('« 73,5 » dans le stop part tel quel à la confirmation', async () => {
  await openBuy();
  type('stop', '73,5');
  await wait(DEBOUNCE);
  click('confirm');
  assert.strictEqual(calls('/orders')[0].body.stop_loss, 73.5);
  await wait();
});

test('texte et curseur gardés au retour du pré-contrôle (stop et cible)', async () => {
  for (const name of ['stop', 'target']) {
    await openBuy();
    type(name, '73,5');
    const root = shadow();
    const before = fieldStub(name, { value: '73,5', selectionStart: 2, selectionEnd: 2 });
    let after = null;
    root.activeElement = before;
    root.querySelector = (sel) => {
      if (sel !== '[data-omen-field="' + name + '"]') { return null; }
      after = fieldStub(name, { value: 'DU_HTML', focus: () => {} });
      return after;
    };
    try {
      await wait(DEBOUNCE);
    } finally {
      root.activeElement = null;
      root.querySelector = () => null;
    }
    assert.strictEqual(calls('/precheck').length, 1, name);
    assert.deepStrictEqual(
      [after.value, after.selectionStart, after.selectionEnd], ['73,5', 2, 2], name);
  }
});

test('prix d’alerte : texte gardé, sans pré-contrôle', async () => {
  await openBuy();
  coach.state.alert_draft = { price: 100, op: 'above', status: '' };
  type('alert_price', '73,5');
  assert.strictEqual(coach.state.alert_draft.price, 73.5);
  const after = rerender('alert_price', '73,5');
  assert.deepStrictEqual([after.value, after.selectionStart, after.focused], ['73,5', 2, true]);
  await wait(DEBOUNCE);
  assert.strictEqual(calls('/precheck').length, 0);
});

test('ligne déplacée ou Alt+clic pendant la saisie : la nouvelle valeur', async () => {
  await openBuy();
  type('stop', '73,5');
  let after = rerender('stop', '73,5', () => bridge({ type: 'tv:line_moved', key: 'stop', price: 91 }));
  assert.strictEqual(after.value, 'DU_HTML');
  assert.strictEqual(after.focused, true);
  assert.strictEqual(inputValue('stop'), '91.0000');

  coach.state.alert_draft = { price: 100, op: 'above', status: '' };
  type('alert_price', '73,5');
  after = rerender('alert_price', '73,5', () => bridge({ type: 'tv:alt_click', last_price: 55 }));
  assert.strictEqual(after.value, 'DU_HTML');
  assert.strictEqual(after.focused, true);
  await wait(DEBOUNCE);
});

test('nouveau ticket (autre titre) : aucun ancien texte repris', async () => {
  await openBuy();
  type('stop', '73,5');
  const after = rerender('stop', '73,5', () => {
    coach.state.ticket = Object.assign({}, coach.state.ticket);
    coach.render();
  });
  assert.strictEqual(after.value, 'DU_HTML');
  await wait(DEBOUNCE);
});

test('stop effacé : reste vide et part null', async () => {
  await openBuy();
  type('stop', '');
  await wait(DEBOUNCE);
  coach.render();
  assert.strictEqual(inputValue('stop'), '');
  click('confirm');
  assert.strictEqual(calls('/orders')[0].body.stop_loss, null);
  await wait();
});

test('texte illisible : la dernière valeur lisible reste', async () => {
  await openBuy();
  type('stop', '73');
  await wait(DEBOUNCE);
  type('stop', '73x');
  assert.strictEqual(coach.state.ticket.stop, 73);
  assert.strictEqual(rerender('stop', '73x').value, '73x');
  await wait(DEBOUNCE);
  assert.strictEqual(calls('/precheck').length, 1);
});

test('change sans nouvelle valeur : ni pré-contrôle ni message effacé', async () => {
  await openBuy();
  type('stop', '73,5');
  await wait(DEBOUNCE);
  sent.length = 0;
  posted.length = 0;
  coach.state.ticket.status = 'MESSAGE';
  type('stop', '73,5', 'change');
  await wait(DEBOUNCE);
  assert.strictEqual(calls('/precheck').length, 0);
  assert.strictEqual(draws().length, 0);
  assert.strictEqual(coach.state.ticket.status, 'MESSAGE');
});

test('frappes rapprochées : un pré-contrôle, un dessin, valeur finale', async () => {
  await openBuy();
  for (const raw of ['7', '73', '73,', '73,5']) { type('stop', raw); }
  assert.strictEqual(draws().length, 0, 'dessin avant le délai');
  await wait(DEBOUNCE);
  assert.strictEqual(calls('/precheck').length, 1);
  assert.strictEqual(calls('/precheck')[0].body.stop, 73.5);
  assert.strictEqual(draws().length, 1);
  const prices = draws()[0].commands.map((c) => c.price);
  assert.ok(prices.indexOf(73.5) !== -1, JSON.stringify(draws()[0].commands));
});

test('ticket fermé avant le délai : ni dessin ni message', async () => {
  await openBuy();
  type('stop', '73,5');
  click('cancel');
  posted.length = 0;
  await wait(DEBOUNCE);
  assert.strictEqual(calls('/precheck').length, 0);
  assert.strictEqual(posted.length, 0);
});

test('réponses dans le désordre : la dernière demande gagne', async () => {
  await openBuy();
  const pending = [];
  precheckReply = () => new Promise((resolve, reject) => { pending.push({ resolve, reject }); });
  type('stop', '7');
  await wait(DEBOUNCE);
  type('stop', '73');
  await wait(DEBOUNCE);
  type('stop', '73,5');
  await wait(DEBOUNCE);
  assert.strictEqual(pending.length, 3);
  pending[2].resolve({ qty: 3 });
  await wait();
  pending[0].resolve({ qty: 999 });
  pending[1].reject(new Error('trop tard'));
  await wait();
  assert.strictEqual(coach.state.ticket.qty, 3);
  assert.strictEqual(coach.state.ticket.status, '');
});

/* ---- Pas d'ordre tant que la quantité affichée n'est pas à jour. ---- */

/* Pré-contrôles en attente : chacun se résout ou échoue à la main. */
function holdPrechecks() {
  const pending = [];
  precheckReply = () => new Promise((resolve, reject) => {
    pending.push({ resolve, reject });
    held.push({ resolve });
  });
  return pending;
}

function blocked(label) {
  coach.state.ticket.status = '';
  click('confirm');
  click('confirm-forced');
  assert.strictEqual(calls('/orders').length, 0, label);
  assert.strictEqual(coach.state.ticket.status, i18n.t('ticket.computing', 'fr'), label);
}

test('clic pendant le minuteur puis la demande : rien ne part', async () => {
  await openBuy();
  const pending = holdPrechecks();
  type('stop', '73,5');
  blocked('minuteur');
  await wait(DEBOUNCE);
  blocked('demande en vol');
  pending[0].resolve({ qty: 7 });
  await wait();
  click('confirm');
  assert.strictEqual(calls('/orders')[0].body.qty, 7);
  await wait();
});

test('« Passer quand même » après la réponse : nouvelle quantité', async () => {
  await openBuy();
  precheckReply = () => ({ qty: 4 });
  type('stop', '73,5');
  await wait(DEBOUNCE);
  click('confirm-forced');
  assert.strictEqual(calls('/orders')[0].body.qty, 4);
  assert.strictEqual(calls('/orders')[0].body.confirmed, true);
  await wait();
});

test('ligne déplacée puis clic : bloqué', async () => {
  await openBuy();
  bridge({ type: 'tv:line_moved', key: 'stop', price: 91 });
  blocked('ligne déplacée');
  await wait(DEBOUNCE);
  click('confirm');
  assert.strictEqual(calls('/orders').length, 1);
  await wait();
});

test('recalcul en échec : le clic suivant part', async () => {
  await openBuy();
  const pending = holdPrechecks();
  type('stop', '73,5');
  await wait(DEBOUNCE);
  pending[0].reject(new Error('panne'));
  await wait();
  click('confirm');
  assert.strictEqual(calls('/orders').length, 1);
  await wait();
});

test('réponse périmée : toujours bloqué', async () => {
  await openBuy();
  const pending = holdPrechecks();
  type('stop', '7');
  await wait(DEBOUNCE);
  type('stop', '73');
  await wait(DEBOUNCE);
  pending[0].resolve({ qty: 999 });
  await wait();
  blocked('périmée');
  pending[1].resolve({ qty: 3 });
  await wait();
});

test('la demande d’un ancien ticket ne bloque pas le nouveau', async () => {
  await openBuy();
  holdPrechecks();
  type('stop', '73,5');
  await wait(DEBOUNCE);
  coach.state.ticket = Object.assign({}, coach.state.ticket);
  click('confirm');
  assert.strictEqual(calls('/orders').length, 1);
  await wait();
});

test('plus de 20 s sans réponse : débloqué', async () => {
  await openBuy();
  holdPrechecks();
  type('stop', '73,5');
  await wait(DEBOUNCE);
  const now = Date.now;
  const later = (ms) => { const at = now() + ms; Date.now = () => at; };
  try {
    later(15000);
    blocked('15 s');
    later(21000);
    click('confirm');
    assert.strictEqual(calls('/orders').length, 1);
  } finally {
    Date.now = now;
  }
  await wait();
});
