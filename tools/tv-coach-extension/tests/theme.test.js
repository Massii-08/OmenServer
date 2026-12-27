'use strict';

/**
 * tests/theme.test.js — le thème macro obligatoire à l'ouverture d'un achat.
 * Même chargement que ``smoke.test.js`` (DOM bouchon, sans ``chrome``), avec en
 * plus un faux service worker qui note les requêtes parties.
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
const createApi = apiLib.createApi;
apiLib.createApi = function () {
  return createApi({
    send: function (message) {
      sent.push(message);
      return Promise.resolve({ ok: true, data: {} });
    }
  });
};

const coach = require('../content.js');

function wait(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms || 0); });
}

function shadow() { return documentStub.body.children[0].shadowRoot; }

function orders() { return sent.filter(function (m) { return m.path === '/orders'; }); }

function click(action) {
  const target = { getAttribute: (name) => (name === 'data-omen-act' ? action : null) };
  shadow().listeners.click[0]({ target: target });
}

function themeSelect(value) {
  const select = {
    value: value,
    blurred: false,
    getAttribute: (name) => (name === 'data-omen-field' ? 'macro_theme' : null),
    blur: function () { select.blurred = true; }
  };
  return select;
}

function choose(value) {
  const select = themeSelect(value);
  shadow().listeners.input[0]({ type: 'input', target: select });
  shadow().listeners.change[0]({ type: 'change', target: select });
  return select;
}

function reset() {
  Object.assign(coach.state, {
    symbol: 'AAPL', mode: 'swing', price: 100, brief: null, server_ok: true, ticket: null
  });
  sent.length = 0;
}

function payloadFor(side, theme, position) {
  return coach.buildOrderPayload({
    symbol: 'AAPL', settings: {},
    brief: position ? { position: position } : null,
    ticket: { side: side, qty: 1, macro_theme: theme }
  }, false);
}

test.after(function () { coach.stopTimers(); });

test('la liste de l’extension est celle du serveur, dans l’ordre', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '../../../backend/bots/paper/models.py'), 'utf8');
  const block = source.match(/^MACRO_THEMES = \(([\s\S]*?)\)/m);
  assert.ok(block, 'MACRO_THEMES introuvable');
  const server = block[1].match(/"[a-z]+"/g).map((s) => s.slice(1, -1));
  assert.deepStrictEqual(coach.MACRO_THEMES, server);
});

test('chaque thème a son libellé dans les trois langues', () => {
  const keys = ['ticket.theme', 'ticket.theme_none', 'ticket.theme_required']
    .concat((coach.MACRO_THEMES || ['fed']).map((code) => 'theme.' + code));
  for (const lang of i18n.LANGS) {
    for (const key of keys) {
      assert.ok(i18n.STRINGS[lang][key], lang + ' : ' + key + ' manque');
    }
  }
});

test('needsTheme : seul un achat qui ouvre (ou fait face à un découvert)', () => {
  const need = (side, brief) => coach.needsTheme({ ticket: { side: side }, brief: brief });
  assert.strictEqual(need('buy', { position: null }), true, 'aucune ligne');
  assert.strictEqual(need('buy', { position: { side: 'long' } }), false, 'ligne achetée');
  assert.strictEqual(need('buy', { position: { side: 'short' } }), true, 'découvert');
  assert.strictEqual(need('sell', { position: null }), false, 'vente');
  assert.strictEqual(need('buy', null), true, 'fiche absente');
});

test('buildOrderPayload n’envoie le thème qu’à l’ouverture et s’il est choisi', () => {
  assert.strictEqual(payloadFor('buy', 'fed').macro_theme, 'fed');
  assert.ok(!('macro_theme' in payloadFor('buy', 'fed', { side: 'long' })), 'renfort');
  assert.ok(!('macro_theme' in payloadFor('sell', 'fed')), 'vente');
  assert.ok(!('macro_theme' in payloadFor('buy', '')), 'choix vide');
});

test('confirmer un achat sans thème ne part pas ; avec « fed », il part', async () => {
  await wait();
  reset();
  click('buy');
  assert.strictEqual(coach.state.ticket.macro_theme, '');
  let html = shadow().innerHTML;
  assert.ok(html.indexOf('<select data-omen-field="macro_theme"><option value="">')
            !== -1, 'menu vide absent');

  click('confirm');
  await wait();
  assert.strictEqual(orders().length, 0, 'une requête est partie sans thème');
  assert.strictEqual(coach.state.ticket.status,
                     i18n.STRINGS.fr['ticket.theme_required']);
  assert.ok(shadow().innerHTML.indexOf('Choisis un th') !== -1);

  const select = choose('fed');
  assert.strictEqual(coach.state.ticket.macro_theme, 'fed');
  assert.ok(select.blurred, 'le menu doit rendre la main après le choix');
  assert.strictEqual(coach.state.ticket.status, '', 'l’avertissement reste affiché');
  html = shadow().innerHTML;
  assert.ok(html.indexOf('<option value="fed" selected>') !== -1,
            'le choix ne survit pas au rendu');

  await wait(400);   /* fin du pré-contrôle : avant, rien ne part */
  click('confirm');
  assert.strictEqual(orders().length, 1);
  assert.strictEqual(orders()[0].body.macro_theme, 'fed');
  await wait();
});

test('une valeur hors liste est ignorée, sans pré-check ni prix', () => {
  reset();
  click('buy');
  const stop = coach.state.ticket.stop;
  choose('n’importe quoi');
  assert.strictEqual(coach.state.ticket.macro_theme, '');
  assert.strictEqual(coach.state.ticket.stop, stop);
  coach.state.ticket = null;   /* le titre a changé, menu encore ouvert */
  assert.ok(choose('fed').blurred, 'le panneau resterait figé');
});

test('ni renfort, ni vente, ni scalp n’affichent le menu', () => {
  reset();
  coach.state.brief = { position: { side: 'long' } };
  click('buy');
  assert.ok(shadow().innerHTML.indexOf('macro_theme') === -1, 'renfort');
  coach.state.brief = null;
  click('sell');
  assert.ok(shadow().innerHTML.indexOf('macro_theme') === -1, 'vente');
  click('buy');
  coach.state.mode = 'scalp';
  coach.render();
  assert.ok(shadow().innerHTML.indexOf('macro_theme') === -1, 'scalp');
  coach.state.mode = 'swing';
});

test('le panneau n’est pas reconstruit tant que le menu est actif', async () => {
  reset();
  click('buy');
  await wait(1000);   /* le pré-check différé repeindrait et fausserait l'essai */
  const root = shadow();
  const before = root.innerHTML;
  root.activeElement = themeSelect('');
  try {
    /* Pas dans le ticket : le pré-check différé l'écraserait. */
    coach.state.brief = { news: [{ title: 'repeint' }] };
    coach.render();
    assert.strictEqual(root.innerHTML, before, 'le menu ouvert se refermerait');
  } finally {
    root.activeElement = null;
  }
  await wait(1100);   /* la boucle d'une seconde rattrape le rendu en attente */
  assert.ok(root.innerHTML.indexOf('repeint') !== -1, 'rendu en attente perdu');
});

test('la demande d’ouverture est celle que la suite Python envoie au serveur', () => {
  const state = {
    symbol: 'NESN.SW',
    settings: { fee_profile: 'yuh' },
    brief: { position: null },
    ticket: { side: 'buy', qty: 10, stop: 95, target: 112,
              thesis: 'Rebond sur support, résultats solides.', macro_theme: 'taux' }
  };
  const expected = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'ordre_extension.json'), 'utf8'));
  assert.deepStrictEqual(coach.buildOrderPayload(state, false), expected);
});
