'use strict';

/**
 * tests/panel.test.js — ``content.js`` face à un service worker et un pont
 * BOUCHONS : les réponses du serveur arrivent quand le test le décide.
 *
 * ``smoke.test.js`` démarre le panneau SANS objet ``chrome`` (la voie
 * dégradée). Ici ``chrome`` existe avant le chargement, pour rejouer ce qui
 * dépend de l'ORDRE des réponses : changer de titre pendant qu'une fiche est
 * en route, cliquer deux fois, perdre un message.
 */
const test = require('node:test');
const assert = require('node:assert');

const ORIGIN = 'https://www.tradingview.com';

function makeElement(tag) {
  const attributes = {};
  const element = {
    tagName: String(tag || 'div').toUpperCase(),
    children: [], style: {}, dataset: {}, innerHTML: '', textContent: '',
    offsetLeft: 0, offsetTop: 0, listeners: {}, attributes: attributes,
    appendChild: function (child) { element.children.push(child); return child; },
    setAttribute: function (name, value) { attributes[name] = String(value); },
    getAttribute: function (name) { return name in attributes ? attributes[name] : null; },
    addEventListener: function (type, fn) {
      (element.listeners[type] = element.listeners[type] || []).push(fn);
    },
    removeEventListener: function () {},
    querySelector: function () { return null; },
    querySelectorAll: function () { return []; },
    attachShadow: function () {
      element.shadowRoot = makeElement('#shadow');
      return element.shadowRoot;
    },
    remove: function () {}
  };
  return element;
}

const pageListeners = {};
const versLePont = [];
global.window = {
  addEventListener: function (type, fn) {
    (pageListeners[type] = pageListeners[type] || []).push(fn);
  },
  postMessage: function (message) { versLePont.push(message); },
  location: { origin: ORIGIN }
};
global.document = {
  documentElement: makeElement('html'), body: makeElement('body'), title: '',
  visibilityState: 'visible', createElement: makeElement,
  addEventListener: function () {},
  querySelector: function () { return null; },
  querySelectorAll: function () { return []; }
};
global.location = { origin: ORIGIN };

/* ------------------------------------------------------------------ */
/* Le service worker bouchon                                           */
/* ------------------------------------------------------------------ */

const stockage = { token: 'jeton-1', fee_profile: 'kraken_spot', scalp_auto: true,
                   ads_auto_close: false };
const ecouteurs = { message: [], storage: [] };
let appels = [];            /* les appels HTTP demandés par le panneau */
let messages = [];          /* tout le reste (notify, ws:subscribe...) */
let serveur = {};           /* 'GET /brief' -> fonction(appel) -> données */

function copie(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)); }

/** Un appel reste EN VOL tant que ni ``rend`` ni ``refuse`` n'est appelé. */
function nouvelAppel(message, cb) {
  const [chemin, requete] = message.path.split('?');
  const appel = {
    route: message.method + ' ' + chemin, chemin: chemin, corps: copie(message.body),
    query: Object.fromEntries(new URLSearchParams(requete || '')),
    rend: function (data) { cb({ ok: true, status: 200, data: copie(data) }); },
    refuse: function (status, detail) {
      cb({ ok: false, status: status, error: 'HTTP ' + status, detail: copie(detail) || '' });
    }
  };
  appels.push(appel);
  const route = serveur[appel.route];
  if (route) { Promise.resolve().then(function () { route(appel); }); }
}

global.chrome = {
  runtime: {
    lastError: null,
    onMessage: { addListener: function (fn) { ecouteurs.message.push(fn); } },
    getURL: function (file) { return 'chrome-extension://bouchon/' + file; },
    sendMessage: function (message, cb) {
      if (message.type === 'api') { nouvelAppel(message, cb); return; }
      messages.push(copie(message));
      Promise.resolve().then(function () { cb({ ok: true }); });
    }
  },
  storage: {
    local: {
      get: function (defaults, cb) {
        const out = copie(defaults);
        Object.keys(out).forEach(function (key) {
          if (key in stockage) { out[key] = copie(stockage[key]); }
        });
        Promise.resolve().then(function () { cb(out); });
      },
      set: function (patch, cb) {
        const changes = {};
        Object.keys(patch).forEach(function (key) {
          if (JSON.stringify(stockage[key]) === JSON.stringify(patch[key])) { return; }
          changes[key] = { oldValue: copie(stockage[key]), newValue: copie(patch[key]) };
          stockage[key] = copie(patch[key]);
        });
        Promise.resolve().then(function () {
          if (Object.keys(changes).length) {
            ecouteurs.storage.forEach(function (fn) { fn(changes, 'local'); });
          }
          if (cb) { cb(); }
        });
      }
    },
    onChanged: { addListener: function (fn) { ecouteurs.storage.push(fn); } }
  }
};

['i18n', 'symbols', 'alerts', 'api', 'draw', 'bars', 'guards', 'ledger', 'sizing',
 'outage', 'note', 'idle', 'price_axis', 'watchlist'].forEach(function (name) {
  require('../lib/' + name + '.js');
});
const coach = require('../content.js');
const state = coach.state;

/* ------------------------------------------------------------------ */
/* Raccourcis                                                          */
/* ------------------------------------------------------------------ */

/** Laisse passer les réponses déjà en route. */
async function repos() {
  for (let i = 0; i < 5; i += 1) {
    await new Promise(function (resolve) { setImmediate(resolve); });
  }
}

function pont(payload) {
  pageListeners.message[0]({
    source: global.window, origin: ORIGIN,
    data: Object.assign({ omen: true, to: 'content', nonce: state.nonce }, payload)
  });
}
function titre(tvSymbol, resolution) {
  pont({ type: 'tv:symbol', tv_symbol: tvSymbol, resolution: resolution || '60' });
}
function tick(price, bid, ask) {
  pont({ type: 'tv:tick', price: price, bid: bid === undefined ? null : bid,
         ask: ask === undefined ? null : ask, ts: Date.now() });
}

const racine = function () { return global.document.body.children[0].shadowRoot; };
/** Un clic sur un bouton du panneau (délégation par ``data-act``). */
function clic(attributs) {
  const bouton = {
    getAttribute: function (name) { return name in attributs ? attributs[name] : null; },
    parentNode: null
  };
  racine().listeners.click[0]({ target: bouton, preventDefault: function () {},
                                stopPropagation: function () {} });
}
function pousse(message) { ecouteurs.message.forEach(function (fn) { fn(copie(message)); }); }
function faits(route) {
  return appels.filter(function (appel) { return route.test(appel.route); });
}

function fiche(symbol, plus) {
  return Object.assign({
    symbol: symbol, quote: { price: 1, fx_to_chf: 1 }, alerts: [], news: [], calendar: [],
    ideas: [], hypotheses: [], degraded: [], fees: { round_trip_pct: 0.52 },
    defaults: { equity_chf: 100000, risk_pct: 1 }, ta: {}
  }, plus);
}

/** Repart d'un panneau sans titre, sans appel en vol ni alerte tirée. */
async function remise(routes) {
  serveur = {};
  appels.forEach(function (appel) { appel.refuse(499, 'abandonné par le test'); });
  await repos();
  coach.markServer(true);
  titre('INCONNU:RIEN');
  await repos();
  state.fired = {};
  state.toasts = [];
  state.scalp = { open: false, handle: null, guards: [], result: null, queued: 0, status: '' };
  stockage.scalp_queue = [];
  appels = [];
  messages = [];
  versLePont.length = 0;
  serveur = Object.assign({
    'POST /focus': function (appel) { appel.rend({ ok: true }); },
    'GET /scalps': function (appel) { appel.rend({ items: [] }); }
  }, routes);
}

test.after(function () {
  coach.stopTimers();
  appels.forEach(function (appel) { appel.refuse(499, 'fin des tests'); });
});

test('le panneau démarre avec ses réglages et s’abonne à la poussée', async () => {
  await repos();
  assert.strictEqual(state.settings.fee_profile, 'kraken_spot');
  assert.deepStrictEqual(messages.filter(function (m) { return m.type === 'ws:subscribe'; }).length, 1);
});

/* ------------------------------------------------------------------ */
/* Changer de titre pendant qu'une réponse est en route                 */
/* ------------------------------------------------------------------ */

const ALERTE_EUR = { id: 'a-eur', symbol: 'EURUSD=X', op: 'above', price: 1.2, status: 'armed' };

test('une alerte du titre quitté ne part jamais sur le prix du suivant', async () => {
  await remise({
    'GET /brief': function (appel) {
      /* La fiche du second titre n'arrive pas : c'est la fenêtre du test. */
      if (appel.query.symbol === 'EURUSD=X') {
        appel.rend(fiche('EURUSD=X', { alerts: [ALERTE_EUR] }));
      }
    }
  });
  titre('FX:EURUSD');
  await repos();
  assert.strictEqual(state.alerts.length, 1);
  tick(1.16);

  titre('COINBASE:BTCUSD');
  tick(77203);
  await repos();
  assert.deepStrictEqual(faits(/fire$/).map(function (a) { return a.route; }), [],
                         'l’alerte EURUSD a été tirée au prix du bitcoin');
  assert.deepStrictEqual(messages.filter(function (m) { return m.type === 'notify'; }), []);

  /* Même chose sur un titre que l'Omen ne suit pas (aucune fiche ne viendra). */
  titre('FX:EURUSD');
  await repos();
  titre('WTF:XYZ');
  tick(500);
  await repos();
  assert.strictEqual(faits(/fire$/).length, 0);
});

test('l’alerte du titre affiché part toujours, une seule fois', async () => {
  await remise({
    'GET /brief': function (appel) {
      appel.rend(fiche(appel.query.symbol, { alerts: [ALERTE_EUR] }));
    },
    'POST /alerts/a-eur/fire': function (appel) { appel.rend({ ok: true }); }
  });
  titre('FX:EURUSD');
  await repos();
  tick(1.16);
  tick(1.21);
  tick(1.22);
  await repos();
  assert.strictEqual(faits(/fire$/).length, 1);
  assert.strictEqual(faits(/fire$/)[0].corps.price, 1.21);
});

test('les alertes d’un titre que le serveur renomme restent affichées', async () => {
  /* Roche : ``SIX:ROG`` chez TradingView, ``RO.SW`` dans les fiches de l'Omen. */
  const alerte = { id: 'a-ro', symbol: 'RO.SW', op: 'above', price: 300, status: 'armed' };
  await remise({
    'GET /brief': function (appel) { appel.rend(fiche('RO.SW', { alerts: [alerte] })); },
    'POST /alerts': function (appel) { appel.rend({ alert: alerte, alerts: [alerte] }); }
  });
  titre('SIX:ROG');
  await repos();
  assert.deepStrictEqual(state.alerts.map(function (a) { return a.id; }), ['a-ro']);
  tick(290);
  state.alert_draft = { price: 300, op: 'above', status: '' };
  coach.createAlert();
  await repos();
  assert.deepStrictEqual(state.alerts.map(function (a) { return a.id; }), ['a-ro']);
});

test('changer de titre pendant une fiche en route demande bien celle du nouveau', async () => {
  await remise();
  titre('NASDAQ:AAPL');
  await repos();
  const premiere = faits(/GET \/brief/)[0];
  assert.strictEqual(premiere.query.symbol, 'AAPL');

  titre('NYSE:KO');                         /* la fiche d'Apple est encore en route */
  await repos();
  const demandes = faits(/GET \/brief/).map(function (a) { return a.query.symbol; });
  assert.deepStrictEqual(demandes, ['AAPL', 'KO'], 'la fiche de KO n’a pas été demandée');

  /* Les réponses arrivent dans le désordre : celle d'Apple en dernier. */
  faits(/GET \/brief/)[1].rend(fiche('KO'));
  await repos();
  premiere.rend(fiche('AAPL'));
  await repos();
  assert.strictEqual(state.brief && state.brief.symbol, 'KO');
  assert.strictEqual(state.brief_symbol, 'KO');
});

test('la fiche d’un titre quitté n’est jamais rangée sous le nouveau', async () => {
  await remise();
  titre('NASDAQ:AAPL');
  await repos();
  const premiere = faits(/GET \/brief/)[0];
  titre('NYSE:KO');
  premiere.rend(fiche('AAPL'));
  await repos();
  assert.strictEqual(state.brief, null, 'le panneau de KO affiche la fiche d’Apple');
});

test('une seule fiche en route par titre, même si la sonde et la minuterie se croisent', async () => {
  await remise();
  titre('NASDAQ:AAPL');
  coach.refreshBrief(true);
  coach.refreshBrief(true);
  await repos();
  assert.strictEqual(faits(/GET \/brief/).length, 1);
  faits(/GET \/brief/)[0].rend(fiche('AAPL'));
  await repos();
  coach.refreshBrief(true);
  await repos();
  assert.strictEqual(faits(/GET \/brief/).length, 2);
});

test('un jeton neuf redemande la fiche sans attendre le refus de l’ancien', async () => {
  await remise();
  titre('NASDAQ:AAPL');
  await repos();
  const ancienne = faits(/GET \/brief/)[0];
  global.chrome.storage.local.set({ token: 'jeton-' + Date.now() });
  await repos();
  assert.strictEqual(faits(/GET \/brief/).length, 2, 'la fiche n’est pas redemandée');
  faits(/GET \/brief/)[1].rend(fiche('AAPL'));
  await repos();
  ancienne.refuse(401, 'Token expiré');
  await repos();
  assert.strictEqual(state.brief && state.brief.symbol, 'AAPL');
  assert.ok(!('token_expired' in state.banners), 'le bandeau « session expirée » est revenu');
});

/* ------------------------------------------------------------------ */
/* Messages poussés par le serveur                                     */
/* ------------------------------------------------------------------ */

test('une alerte poussée par le serveur dit laquelle', async () => {
  await remise();
  /* La forme exacte de ``newswatch`` : le texte est sous ``message``. */
  pousse({ type: 'ws', payload: { type: 'alert', symbol: 'KO', payload: {
    id: 'a1', op: 'above', price: 70, current_price: 70.4,
    message: 'KO est passé au-dessus de 70' } } });
  assert.deepStrictEqual(state.toasts.map(function (x) { return x.text; }),
                         ['KO est passé au-dessus de 70']);
});

/* ------------------------------------------------------------------ */
/* Un scalp appartient au titre sur lequel il a été ouvert              */
/* ------------------------------------------------------------------ */

const ACT = function (action) { return { 'data-omen-act': action }; };
const ROUTES_SCALP = {
  'GET /brief': function (appel) { appel.rend(fiche(appel.query.symbol)); },
  'POST /precheck': function (appel) { appel.rend({ qty: 2, warnings: [] }); },
  'POST /scalps': function (appel) { appel.rend({ id: 's1' }); }
};
const prixPris = function () {
  return state.scalp.handle.samples.map(function (point) { return point[1]; });
};

/** Un achat de 2 Apple à 200, ouvert depuis le graphique 1 minute. */
async function scalpApple() {
  await remise(ROUTES_SCALP);
  titre('NASDAQ:AAPL', '1');
  await repos();
  tick(200);
  state.ticket.qty = 2;
  clic(ACT('scalp-buy'));
  assert.strictEqual(state.scalp.open, true);
  tick(201);
}

test('un scalp n’enregistre jamais le prix d’un autre graphique', async () => {
  await scalpApple();
  titre('COINBASE:BTCUSD', '1');
  await repos();
  tick(77203, 77200, 77206);
  tick(77210, 77207, 77213);
  assert.deepStrictEqual(prixPris(), [200, 201], 'le bitcoin est entré dans le scalp d’Apple');

  titre('NASDAQ:AAPL', '1');
  await repos();
  tick(202);
  assert.deepStrictEqual(prixPris(), [200, 201, 202], 'de retour sur Apple, le suivi reprend');
});

test('fermer un scalp depuis un autre graphique est refusé, et le panneau dit pourquoi', async () => {
  await scalpApple();
  titre('COINBASE:BTCUSD', '1');
  await repos();
  tick(77203, 77200, 77206);
  assert.match(racine().innerHTML, /Scalp ouvert sur NASDAQ:AAPL/);

  clic(ACT('scalp-close'));
  await repos();
  assert.deepStrictEqual(faits(/POST \/scalps$/).map(function (a) {
    return [a.corps.symbol, a.corps.exit.price];
  }), [], 'le scalp d’Apple a été vendu au prix du bitcoin');
  assert.strictEqual(state.scalp.open, true);
  assert.match(state.toasts.map(function (x) { return x.text; }).join(), /Scalp ouvert sur NASDAQ:AAPL/);

  /* De retour sur Apple, mais son prix n'est pas encore arrivé. */
  titre('NASDAQ:AAPL', '1');
  await repos();
  clic(ACT('scalp-close'));
  await repos();
  assert.strictEqual(state.scalp.open, true, 'fermé sans aucun prix');

  tick(202);
  clic(ACT('scalp-close'));
  await repos();
  assert.strictEqual(state.scalp.open, false);
  const envoye = faits(/POST \/scalps$/)[0].corps;
  assert.deepStrictEqual([envoye.symbol, envoye.tv_symbol, envoye.exit.price],
                         ['AAPL', 'NASDAQ:AAPL', 202]);
  assert.deepStrictEqual(envoye.samples.map(function (point) { return point[1]; }),
                         [200, 201, 202, 202]);
});

test('juste après un changement de graphique, le pont n’annonce pas le prix du précédent', () => {
  /* Le titre d'onglet, d'où vient le prix, suit le graphique avec un retard. */
  const vm = require('node:vm');
  const envois = [];
  let horloge = 1000;
  let battement = null;
  let symbole = 'COINBASE:BTCUSD';
  let pastille = { textContent: '77,200.00' };
  const page = {
    TradingViewApi: { activeChart: function () {
      return { symbol: function () { return symbole; }, resolution: function () { return '1'; } };
    } },
    addEventListener: function () {},
    postMessage: function (message) { envois.push(message); }
  };
  const document_ = {
    title: 'BTCUSD 77,203.00 ▲ +0.5%', body: makeElement('body'),
    documentElement: Object.assign(makeElement('html'), { dataset: { omenNonce: 'n1' } }),
    addEventListener: function () {}, querySelector: function () { return pastille; },
    querySelectorAll: function () { return []; }
  };
  document_.documentElement.setAttribute('data-omen-nonce', 'n1');
  const Horloge = class extends Date { static now() { return horloge; } };
  vm.runInNewContext(require('node:fs').readFileSync(require.resolve('../bridge.js'), 'utf8'), {
    window: page, document: document_, location: { origin: ORIGIN }, Date: Horloge,
    console: { log: function () {}, debug: function () {}, warn: function () {} },
    setTimeout: function () {}, setInterval: function (fn) { battement = fn; return 1; },
    clearInterval: function () {}
  });
  const releve = function () {
    envois.length = 0;
    horloge += 1000;
    battement();
    return envois.filter(function (m) { return m.type === 'tv:tick'; })[0];
  };
  const prix = function () { return releve().price; };
  assert.strictEqual(prix(), 77203);
  assert.strictEqual(releve().bid, 77200);
  pastille = { textContent: '202.05' };          /* le nouveau graphique a ses pastilles */
  symbole = 'NASDAQ:AAPL';                       /* le titre d'onglet n'a pas encore bougé */
  assert.strictEqual(prix(), null, 'le prix du bitcoin est annoncé pour Apple');
  document_.title = 'AAPL';                      /* ni quand il n'a pas encore de prix */
  assert.strictEqual(prix(), null, 'le dernier prix du bitcoin est resservi pour Apple');
  document_.title = 'AAPL 202.10 ▲ +0.1%';
  assert.strictEqual(prix(), 202.1);
  assert.strictEqual(releve().bid, 202.05, 'le bid du bitcoin est resservi pour Apple');

  /* Même nom court sur deux places : après trois secondes, on fait confiance au titre. */
  symbole = 'BITSTAMP:AAPL';
  assert.deepStrictEqual([prix(), prix(), prix(), prix()].slice(-1), [202.1]);
});

/* ------------------------------------------------------------------ */
/* Un seul envoi à la fois par bouton                                   */
/* ------------------------------------------------------------------ */

async function ticketApple(routes) {
  await remise(Object.assign({}, ROUTES_SCALP, routes));
  titre('NASDAQ:AAPL', '60');
  await repos();
  tick(200);
  clic(ACT('buy'));
  await new Promise(function (r) { setTimeout(r, 350); });   /* fin du calcul de quantité (PR 32) */
  await repos();
  state.ticket.qty = 3;
  state.ticket.macro_theme = 'fed';                       /* obligatoire à l'ouverture */
}
const boutonActif = function (action) {
  const html = racine().innerHTML.match(new RegExp('<button[^>]*data-omen-act="' + action + '"[^>]*>'));
  assert.ok(html, 'bouton ' + action + ' absent');
  return html[0].indexOf(' disabled') === -1;
};

test('un double clic n’envoie qu’un ordre, et le bouton revient après la réponse', async () => {
  await ticketApple();
  clic(ACT('confirm'));
  clic(ACT('confirm'));
  await repos();
  const ordres = function () { return faits(/POST \/orders$/); };
  assert.strictEqual(ordres().length, 1, 'le double clic a envoyé deux ordres');
  assert.strictEqual(boutonActif('confirm'), false);

  ordres()[0].refuse(400, 'Capital insuffisant');          /* une erreur le libère */
  await repos();
  assert.strictEqual(boutonActif('confirm'), true);
  clic(ACT('confirm'));
  await repos();
  assert.strictEqual(ordres().length, 2);

  ordres()[1].rend({ needs_confirm: true, warnings: ['spread'] });   /* une réponse aussi */
  await repos();
  assert.strictEqual(boutonActif('confirm-forced'), true);
  clic(ACT('confirm-forced'));
  clic(ACT('confirm-forced'));
  await repos();
  assert.strictEqual(ordres().length, 3);
  assert.strictEqual(ordres()[2].corps.confirmed, true);
});

test('un double clic ne pose qu’une question au coach, même en changeant de titre', async () => {
  await ticketApple();
  const questions = function () { return faits(/POST \/coach\/ask$/); };
  clic(ACT('ask'));
  clic(ACT('ask'));
  await repos();
  assert.strictEqual(questions().length, 1, 'le double clic a payé deux réponses');
  assert.strictEqual(boutonActif('ask'), false);
  titre('NYSE:KO', '60');
  await repos();
  assert.match(racine().innerHTML, /Le coach réfléchit/);
  clic(ACT('ask'));
  await repos();
  assert.strictEqual(questions().length, 1);

  questions()[0].refuse(502, 'muet');
  await repos();
  assert.strictEqual(boutonActif('ask'), true);
  clic(ACT('ask'));
  await repos();
  assert.strictEqual(questions().length, 2);
  questions()[1].rend({ answer: 'Attends.' });
  await repos();
  assert.strictEqual(state.advice.text, 'Attends.');
  assert.strictEqual(boutonActif('ask'), true);
});

test('sans réponse du tout, les deux boutons reviennent au bout de deux minutes', async (t) => {
  await ticketApple();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  clic(ACT('confirm'));
  clic(ACT('ask'));
  await repos();
  t.mock.timers.tick(119000);
  await repos();
  assert.deepStrictEqual([boutonActif('confirm'), boutonActif('ask')], [false, false]);
  t.mock.timers.tick(1000);
  await repos();
  assert.deepStrictEqual([boutonActif('confirm'), boutonActif('ask')], [true, true]);
  /* L'ordre est peut-être passé : le panneau ne dit pas « refusé ». */
  assert.match(racine().innerHTML, /vérifie ton portefeuille avant de renvoyer/);
});

/* ------------------------------------------------------------------ */
/* Une alerte = un signalement                                         */
/* ------------------------------------------------------------------ */

test('une alerte déjà poussée par le serveur ne resonne pas au tick suivant', async () => {
  const alerte = { id: 'a1', symbol: 'KO', op: 'above', price: 70, status: 'armed' };
  const poussee = { type: 'ws', payload: { type: 'alert', symbol: 'KO', payload: {
    id: 'a1', op: 'above', price: 70, current_price: 70.4,
    message: 'KO est passé au-dessus de 70' } } };
  const signalements = function () {
    return [messages.filter(function (m) { return m.type === 'notify'; }).length,
            state.toasts.length, faits(/fire$/).length];
  };
  const routes = {
    'GET /brief': function (appel) { appel.rend(fiche('KO', { alerts: [alerte] })); },
    'POST /alerts/a1/fire': function (appel) { appel.rend({ ok: true }); }
  };
  await remise(routes);
  titre('NYSE:KO');
  await repos();
  tick(69.9);
  pousse(poussee);
  tick(70.4);
  await repos();
  assert.deepStrictEqual(signalements(), [0, 1, 0]);

  /* Dans l'autre sens : l'onglet l'a vue le premier. */
  await remise(routes);
  titre('NYSE:KO');
  await repos();
  tick(69.9);
  tick(70.4);
  pousse(poussee);
  await repos();
  assert.deepStrictEqual(signalements(), [1, 1, 1]);
  assert.strictEqual(messages.filter(function (m) { return m.type === 'notify'; })[0].id,
                     'alert-a1');
});
