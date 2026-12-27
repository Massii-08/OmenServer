'use strict';

/**
 * tests/these.test.js — « Pourquoi ce trade ? » : la thèse, et la justification
 * exigée quand le serveur donne deux avertissements. Banc repris de
 * ``theme.test.js``, avec une réponse ``/orders`` réglable.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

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

global.window = {
  addEventListener: function () { return undefined; },
  postMessage: function () { return undefined; },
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
let ordersReply = {};
const createApi = apiLib.createApi;
apiLib.createApi = function () {
  return createApi({
    send: function (message) {
      sent.push(message);
      return Promise.resolve({ ok: true, data: message.path === '/orders' ? ordersReply : {} });
    }
  });
};

const coach = require('../content.js');

const LONG = 'Rebond sur support après de bons résultats.';

function wait(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms || 0); });
}

function shadow() { return documentStub.body.children[0].shadowRoot; }

function orders() { return sent.filter(function (m) { return m.path === '/orders'; }); }

function click(action) {
  const target = { getAttribute: (name) => (name === 'data-omen-act' ? action : null) };
  shadow().listeners.click[0]({ target: target });
}

function fieldStub(name, extra) {
  return Object.assign({
    tagName: 'TEXTAREA', value: '',
    getAttribute: (attr) => (attr === 'data-omen-field' ? name : null)
  }, extra || {});
}

function type(name, value) {
  shadow().listeners.input[0]({ type: 'input', target: fieldStub(name, { value: value }) });
}

function reset() {
  Object.assign(coach.state, {
    symbol: 'AAPL', mode: 'swing', price: 100, brief: null, server_ok: true, ticket: null
  });
  sent.length = 0;
  ordersReply = {};
}

/* Achat en renfort : pas de thème à choisir. */
function openBuy() {
  reset();
  coach.state.brief = { position: { side: 'long' } };
  click('buy');
}

function shown() { return shadow().innerHTML.indexOf('data-omen-field="thesis"') !== -1; }

function words(code) { return i18n.STRINGS.fr['warn.' + code].replace(/\.$/, ''); }

test.after(function () { coach.stopTimers(); });

test('champ montré à l’achat et au renfort, ni à la vente ni en scalp', async () => {
  await wait();
  reset();
  click('buy');
  assert.ok(shown(), 'achat');
  const html = shadow().innerHTML;
  assert.ok(html.indexOf('"macro_theme"') < html.indexOf('data-omen-field="thesis"'));
  openBuy();
  assert.ok(shown(), 'renfort');
  reset();
  click('sell');
  assert.ok(!shown(), 'vente');
  click('buy');
  coach.state.mode = 'scalp';
  coach.render();
  assert.ok(!shown(), 'scalp');
  coach.state.mode = 'swing';
});

test('le libellé, l’aide et les avertissements existent dans les trois langues', () => {
  const keys = ['ticket.thesis', 'ticket.thesis_hint', 'ticket.justify', 'warn.no_thesis',
                'warn.no_stop', 'warn.risk_high', 'warn.reward_risk_below_1',
                'warn.oversize'];
  for (const lang of i18n.LANGS) {
    for (const key of keys) {
      assert.ok(i18n.STRINGS[lang][key], lang + ' : ' + key + ' manque');
    }
  }
});

test('le texte part brut dans l’état, survit à render(), échappé, puis part', async () => {
  openBuy();
  const stop = coach.state.ticket.stop;
  type('thesis', 'Support <100> tenu ');
  assert.strictEqual(coach.state.ticket.thesis, 'Support <100> tenu ');
  assert.strictEqual(coach.state.ticket.stop, stop);
  coach.render();
  assert.ok(shadow().innerHTML.indexOf('>Support &lt;100&gt; tenu </textarea>') !== -1);
  await wait(400);   /* fin du pré-contrôle : avant, rien ne part */
  click('confirm');
  assert.strictEqual(orders()[0].body.thesis, 'Support <100> tenu ');
  await wait();
  coach.state.ticket = null;
  type('thesis', 'sans ticket');   /* ne doit pas lever */
});

test('focus, curseur et défilement rendus après render()', () => {
  openBuy();
  const root = shadow();
  for (const name of ['thesis', 'note']) {
    const before = fieldStub(name, { selectionStart: 3, selectionEnd: 7, scrollTop: 12 });
    let options = null;
    const after = fieldStub(name, { focus: (o) => { options = o; } });
    root.activeElement = before;
    root.querySelector = (sel) => (sel === '[data-omen-field="' + name + '"]' ? after : null);
    try {
      coach.render();
    } finally {
      root.activeElement = null;
      root.querySelector = () => null;
    }
    assert.deepStrictEqual(options, { preventScroll: true }, name);
    assert.deepStrictEqual(
      [after.selectionStart, after.selectionEnd, after.scrollTop], [3, 7, 12], name);
  }
  /* DOM sans ces méthodes : le rendu passe quand même. */
  root.activeElement = fieldStub('thesis');
  try { coach.render(); } finally { root.activeElement = null; }
});

test('confirm_justification : seulement confirmé, avec un texte', () => {
  const payload = (thesis, confirmed, side) => coach.buildOrderPayload(
    { symbol: 'AAPL', settings: {}, brief: null,
      ticket: { side: side || 'buy', qty: 1, thesis: thesis } }, confirmed);
  assert.ok(!('confirm_justification' in payload(LONG, false)));
  assert.ok(!('confirm_justification' in payload('   ', true)));
  assert.ok(!('confirm_justification' in payload(LONG, true, 'sell')));
  assert.strictEqual(payload('  ' + LONG + ' ', true).confirm_justification, LONG);
});

test('deux avertissements et un texte court : dire quoi écrire, ticket ouvert', async () => {
  openBuy();
  ordersReply = { needs_confirm: true, justification_required: true,
                  warnings: ['no_thesis', 'no_stop'] };
  type('thesis', '  trop court          ');
  await wait(400);   /* fin du pré-contrôle : avant, rien ne part */
  click('confirm');
  await wait();
  assert.ok(coach.state.ticket, 'ticket fermé');
  assert.strictEqual(coach.state.ticket.status, i18n.t('ticket.justify', 'fr', {
    codes: words('no_thesis') + ' · ' + words('no_stop'), n: 20
  }));
  assert.ok(shadow().innerHTML.indexOf('data-omen-act="confirm-forced"') !== -1);
});

test('avec un texte assez long, la deuxième demande porte la justification', async () => {
  openBuy();
  ordersReply = { needs_confirm: true, justification_required: true,
                  warnings: ['no_stop', 'oversize'] };
  await wait(400);   /* fin du pré-contrôle : avant, rien ne part */
  click('confirm');
  await wait();
  type('thesis', LONG);
  ordersReply = {};
  click('confirm-forced');
  await wait();
  assert.strictEqual(orders().length, 2);
  assert.ok(!('confirm_justification' in orders()[0].body));
  assert.strictEqual(orders()[1].body.confirmed, true);
  assert.strictEqual(orders()[1].body.confirm_justification, LONG);
  assert.strictEqual(coach.state.ticket, null);
});

test('un avertissement objet rend son message ; un code inconnu reste le code', async () => {
  openBuy();
  ordersReply = { needs_confirm: true, warnings: [
    { code: 'reward_risk_below_1', message: 'Ratio 0.50 sous 1' }, 'code_neuf'] };
  await wait(400);   /* fin du pré-contrôle : avant, rien ne part */
  click('confirm');
  await wait();
  assert.strictEqual(coach.state.ticket.status, i18n.t('ticket.needs_confirm', 'fr',
    { codes: 'Ratio 0.50 sous 1 · code_neuf' }));
});

test('une frappe dans un champ ne remonte pas jusqu’à TradingView', () => {
  let stopped = 0;
  const press = (target) => shadow().listeners.keydown[0](
    { key: 'a', target: target, stopPropagation: () => { stopped += 1; } });
  press(fieldStub('thesis'));
  press(fieldStub('note'));
  press(fieldStub('stop'));
  assert.strictEqual(stopped, 3);
  press({ getAttribute: () => null });
  assert.strictEqual(stopped, 3);
});

test('la longueur exigée est celle de paper_router.py', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '../../../backend/bots/paper_router.py'), 'utf8');
  const found = source.match(/^CONFIRM_JUSTIFICATION_MIN_LEN = (\d+)/m);
  assert.ok(found, 'constante introuvable');
  assert.strictEqual(coach.CONFIRM_JUSTIFICATION_MIN_LEN, Number(found[1]));
});

test('la demande confirmée est celle que la suite Python envoie au serveur', () => {
  const state = {
    symbol: 'NESN.SW',
    settings: { fee_profile: 'yuh' },
    brief: { position: null },
    ticket: { side: 'buy', qty: 40, stop: 90, target: 105,
              thesis: 'Rebond sur support, résultats solides.', macro_theme: 'taux' }
  };
  const expected = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'ordre_extension_confirme.json'), 'utf8'));
  assert.deepStrictEqual(coach.buildOrderPayload(state, true), expected);
});
