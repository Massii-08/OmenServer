'use strict';

/**
 * tests/sw.test.js — le VRAI ``sw.js``, dans un bac à sable (``node:vm``).
 *
 * ``chrome``, ``WebSocket``, ``fetch`` et l'horloge sont des doubles : aucun
 * réseau, et une heure simulée passe en quelques millisecondes. ``monde()``
 * garde ce qui survit au sommeil du service worker (les deux stockages, les
 * alarmes) ; ``reveil()`` recharge le script comme Chrome le fait, variables
 * et minuteurs perdus.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const SOURCES = {};
function source(file) {
  if (!SOURCES[file]) { SOURCES[file] = fs.readFileSync(path.join(ROOT, file), 'utf8'); }
  return SOURCES[file];
}

const SECONDE = 1000;
const MINUTE = 60 * SECONDE;
const OMEN = 'https://exemple.invalid';

function copie(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)); }

/* Le serveur de ``/ws/paper``, réduit à son protocole : il accepte la
   connexion, lit le premier message, puis salue ou ferme en 1008. */
const SERVEUR = {
  accepte: function (socket) {
    socket.ouvre(50);
    socket.surMessage = function () {
      socket.recoit({ type: 'brief_changed', payload: { connected: true } }, 50);
    };
  },
  refuse: function (socket) {
    socket.ouvre(50);
    socket.surMessage = function () { socket.ferme(1008, 50); };
  },
  injoignable: function (socket) { socket.ferme(1006, 50); },
  coupeAvantDeRepondre: function (socket) { socket.ouvre(50); socket.ferme(1006, 100); }
};

function monde(options) {
  const conf = options || {};
  const w = {
    now: 1800000000000,
    local: Object.assign({ api_base: OMEN, token: 'jeton-1', fee_profile: 'tv_paper' }, conf.local),
    session: {},
    serveur: conf.serveur || SERVEUR.accepte,
    sockets: [],
    recus: [],              /* {tab, message} reçus par les onglets */
    notifications: [],
    requetes: [],
    onglets: {},            /* id -> true : les onglets TradingView ouverts */
    vivant: false
  };
  let suivant = 1;
  let minuteurs = new Map();
  let ecouteurs = {};

  function poser(fn, ms) {
    const id = suivant; suivant += 1;
    minuteurs.set(id, { at: w.now + (ms || 0), fn: fn });
    return id;
  }

  function evenement(nom) {
    return { addListener: function (fn) { (ecouteurs[nom] = ecouteurs[nom] || []).push(fn); } };
  }
  function emettre(nom, ...args) {
    return (ecouteurs[nom] || []).slice().map(function (fn) { return fn(...args); });
  }

  /* Un stockage de Chrome : réponse asynchrone, à rappel ou à promesse, et
     ``onChanged`` seulement pour les valeurs qui changent vraiment. */
  function zone(nom) {
    const lire = function (keys) {
      const data = w[nom];
      if (keys === null || keys === undefined) { return copie(data); }
      if (typeof keys === 'string') { return keys in data ? { [keys]: copie(data[keys]) } : {}; }
      if (Array.isArray(keys)) {
        return keys.reduce(function (out, key) {
          if (key in data) { out[key] = copie(data[key]); }
          return out;
        }, {});
      }
      const out = copie(keys);
      Object.keys(keys).forEach(function (key) { if (key in data) { out[key] = copie(data[key]); } });
      return out;
    };
    const rendre = function (value, cb) {
      const promise = Promise.resolve(value);
      if (typeof cb === 'function') { promise.then(cb); return undefined; }
      return promise;
    };
    return {
      get: function (keys, cb) {
        if (typeof keys === 'function') { return rendre(lire(null), keys); }
        return rendre(lire(keys), cb);
      },
      set: function (patch, cb) { w.ecrire(patch, nom); return rendre(undefined, cb); },
      remove: function (keys, cb) {
        [].concat(keys).forEach(function (key) { delete w[nom][key]; });
        return rendre(undefined, cb);
      }
    };
  }

  /** Une écriture, d'où qu'elle vienne (page d'options comprise). */
  w.ecrire = function (patch, nom) {
    const area = nom || 'local';
    const changes = {};
    Object.keys(patch).forEach(function (key) {
      const before = w[area][key];
      if (JSON.stringify(before) === JSON.stringify(patch[key])) { return; }
      changes[key] = { oldValue: copie(before), newValue: copie(patch[key]) };
      w[area][key] = copie(patch[key]);
    });
    if (!Object.keys(changes).length) { return; }
    /* Un stockage qui change réveille le service worker, comme un message. */
    if (!w.vivant) { w.reveil(); }
    poser(function () { emettre('storage', changes, area); }, 0);
  };

  class FauxSocket {
    constructor(url) {
      this.url = url; this.readyState = 0; this.envois = []; this.at = w.now;
      this.surMessage = null;
      w.sockets.push(this);
      w.serveur(this);
    }
    ouvre(ms) {
      poser(() => {
        if (this.readyState !== 0) { return; }
        this.readyState = 1;
        if (this.onopen) { this.onopen({}); }
      }, ms);
    }
    recoit(payload, ms) {
      poser(() => {
        if (this.readyState === 1 && this.onmessage) {
          this.onmessage({ data: JSON.stringify(payload) });
        }
      }, ms || 0);
    }
    ferme(code, ms) {
      poser(() => {
        if (this.readyState === 3) { return; }
        this.readyState = 3;
        if (this.onclose) { this.onclose({ code: code, reason: '' }); }
      }, ms || 0);
    }
    send(text) {
      this.envois.push(JSON.parse(text));
      if (this.surMessage) { this.surMessage(JSON.parse(text)); }
    }
    close() {
      if (this.readyState >= 2) { return; }
      this.readyState = 2;
      this.ferme(1005, 20);
    }
  }

  /** Chrome (re)lance le service worker : nouveau contexte, rien en mémoire. */
  w.reveil = function () {
    minuteurs = new Map();
    ecouteurs = {};
    w.vivant = true;
    const chrome = {
      storage: { local: zone('local'), session: zone('session'), onChanged: evenement('storage') },
      runtime: {
        lastError: null, openOptionsPage: function () {},
        onMessage: evenement('message'), onInstalled: evenement('installed')
      },
      tabs: {
        onRemoved: evenement('removed'),
        sendMessage: function (id, message, cb) {
          const present = w.onglets[id] === true;
          if (present) { w.recus.push({ tab: id, message: copie(message) }); }
          /* Les deux erreurs du vrai Chrome (159). Le panneau ne répond jamais à un
             message : même bien reçu, l'envoi se termine par une erreur. */
          poser(function () {
            chrome.runtime.lastError = { message: present
              ? 'The message port closed before a response was received.'
              : 'Could not establish connection. Receiving end does not exist.' };
            if (cb) { cb(); }
            chrome.runtime.lastError = null;
          }, 0);
        }
      },
      notifications: {
        create: function (id, notification, cb) {
          w.notifications.push(Object.assign({ id: id }, copie(notification)));
          if (cb) { cb(id); }
        }
      },
      alarms: { create: function () {}, onAlarm: evenement('alarm') }
    };
    const contexte = vm.createContext({
      chrome: chrome,
      WebSocket: FauxSocket,
      console: { debug: function () {} },
      Date: { now: function () { return w.now; } },
      setTimeout: poser,
      clearTimeout: function (id) { minuteurs.delete(id); },
      fetch: function (url, init) {
        w.requetes.push({ url: url, init: init });
        return Promise.resolve({
          ok: true, status: 200, text: function () { return Promise.resolve('{}'); }
        });
      },
      importScripts: function (...files) {
        files.forEach(function (file) { vm.runInContext(source(file), contexte); });
      }
    });
    vm.runInContext(source('sw.js'), contexte);
    w.contexte = contexte;
  };

  /** Chrome tue le worker : ses sockets tombent, ses minuteurs disparaissent. */
  w.sommeil = function () {
    minuteurs = new Map();
    ecouteurs = {};
    w.vivant = false;
    w.sockets.forEach(function (socket) { socket.readyState = 3; });
  };

  w.pause = function () { return new Promise(function (resolve) { setImmediate(resolve); }); };

  /** Avance l'horloge de ``ms``, minuteur après minuteur. */
  w.avance = async function (ms) {
    const fin = w.now + ms;
    for (;;) {
      await w.pause();
      let prochain = null;
      minuteurs.forEach(function (timer, id) {
        if (timer.at <= fin && (prochain === null || timer.at < prochain.at)) {
          prochain = { id: id, at: timer.at, fn: timer.fn };
        }
      });
      if (prochain === null) { break; }
      minuteurs.delete(prochain.id);
      w.now = Math.max(w.now, prochain.at);
      prochain.fn();
    }
    w.now = fin;
    await w.pause();
  };

  /** L'alarme d'une minute, qui réveille le worker s'il dort. */
  w.alarme = function () {
    if (!w.vivant) { w.reveil(); }
    emettre('alarm', { name: 'omen-keepalive' });
  };

  /** Un message d'un onglet (ou d'une page) au worker ; rend la réponse. */
  w.message = async function (message, tabId) {
    if (!w.vivant) { w.reveil(); }
    let reponse;
    emettre('message', message, tabId === undefined ? {} : { tab: { id: tabId } },
            function (value) { reponse = copie(value); });
    await w.avance(0);
    return reponse;
  };

  w.ongletFerme = function (tabId) { delete w.onglets[tabId]; emettre('removed', tabId); };
  w.omen = function () {
    return w.sockets.filter(function (socket) { return /\/ws\/paper$/.test(socket.url); });
  };
  w.binance = function () {
    return w.sockets.filter(function (socket) { return /binance/.test(socket.url); });
  };
  w.vivants = function () {
    return w.omen().filter(function (socket) { return socket.readyState <= 1; });
  };
  w.jetonsPresentes = function () {
    return w.omen().map(function (socket) { return (socket.envois[0] || {}).token || null; });
  };
  return w;
}

/** ``minutes`` minutes de vie, une alarme par minute. */
async function minutes(w, combien, options) {
  for (let i = 0; i < combien; i += 1) {
    await w.avance(MINUTE);
    w.alarme();
    if (options && options.dort) { await w.avance(5 * SECONDE); w.sommeil(); }
  }
}

/* ------------------------------------------------------------------ */
/* Jeton refusé                                                        */
/* ------------------------------------------------------------------ */

test('un jeton refusé n’est représenté qu’une fois toutes les 5 minutes', async () => {
  const w = monde({ serveur: SERVEUR.refuse });
  w.reveil();
  await minutes(w, 60);
  const n = w.omen().length;
  assert.ok(n <= 13, 'au plus 13 connexions en une heure, vu ' + n);
  assert.ok(n >= 10, 'on ne renonce pas pour toujours, vu ' + n);
});

test('l’attente après un refus survit au sommeil du service worker', async () => {
  const w = monde({ serveur: SERVEUR.refuse });
  w.reveil();
  await minutes(w, 60, { dort: true });
  const n = w.omen().length;
  assert.ok(n <= 13, 'au plus 13 connexions en une heure, vu ' + n);
  assert.ok(n >= 10, 'on ne renonce pas pour toujours, vu ' + n);
});

test('après un refus, un onglet qui s’abonne ne représente pas le jeton', async () => {
  const w = monde({ serveur: SERVEUR.refuse });
  w.reveil();
  await w.avance(10 * SECONDE);
  w.onglets[7] = true;
  await w.message({ type: 'ws:subscribe' }, 7);
  await w.avance(10 * SECONDE);
  assert.strictEqual(w.omen().length, 1);
});

test('un nouveau jeton écrit par la page d’options reconnecte tout de suite', async () => {
  for (const dort of [false, true]) {
    const w = monde({ serveur: SERVEUR.refuse });
    w.reveil();
    await w.avance(10 * SECONDE);
    if (dort) { w.sommeil(); }
    const avant = w.omen().length;
    w.serveur = SERVEUR.accepte;
    w.ecrire({ token: 'jeton-2' });
    await w.avance(500);
    const nouveaux = w.jetonsPresentes().slice(avant);
    assert.deepStrictEqual(nouveaux, ['jeton-2'], dort ? 'worker endormi' : 'worker éveillé');
    await w.avance(MINUTE);
    assert.strictEqual(w.vivants().length, 1);
  }
});

test('un nouveau jeton venu du bouton « Connecter » reconnecte tout de suite', async () => {
  const w = monde({ serveur: SERVEUR.refuse });
  w.reveil();
  await w.avance(10 * SECONDE);
  const avant = w.omen().length;
  w.serveur = SERVEUR.accepte;
  const reponse = await w.message({ type: 'token', token: 'jeton-2', lang: 'fr', api_base: OMEN });
  assert.deepStrictEqual(reponse, { ok: true });
  await w.avance(500);
  assert.deepStrictEqual(w.jetonsPresentes().slice(avant), ['jeton-2']);
});

test('un clic avec le MÊME jeton est un geste explicite : on réessaie', async () => {
  const w = monde({ serveur: SERVEUR.refuse });
  w.reveil();
  await w.avance(10 * SECONDE);
  const avant = w.omen().length;
  w.serveur = SERVEUR.accepte;
  await w.message({ type: 'token', token: 'jeton-1', api_base: OMEN });
  await w.avance(500);
  assert.deepStrictEqual(w.jetonsPresentes().slice(avant), ['jeton-1']);
});

/* ------------------------------------------------------------------ */
/* Coupure réseau                                                      */
/* ------------------------------------------------------------------ */

/** Les secondes entre deux tentatives successives. */
function ecarts(sockets) {
  const out = [];
  for (let i = 1; i < sockets.length; i += 1) {
    out.push(Math.round((sockets[i].at - sockets[i - 1].at) / SECONDE));
  }
  return out;
}

test('une coupure réseau garde la reprise progressive de 1 à 30 s', async () => {
  const w = monde({ serveur: SERVEUR.injoignable });
  w.reveil();
  await w.avance(100 * SECONDE);
  assert.deepStrictEqual(ecarts(w.omen()).slice(0, 7), [1, 2, 4, 8, 16, 30, 30]);
});

test('l’attente ne repart de 1 s qu’au premier message du serveur', async () => {
  const w = monde({ serveur: SERVEUR.coupeAvantDeRepondre });
  w.reveil();
  await w.avance(100 * SECONDE);
  assert.deepStrictEqual(ecarts(w.omen()).slice(0, 6), [1, 2, 4, 8, 16, 30]);

  /* Acceptée pour de bon, puis coupée : on repart de 1 s. */
  w.serveur = SERVEUR.accepte;
  await w.avance(40 * SECONDE);
  assert.strictEqual(w.vivants().length, 1);
  w.serveur = SERVEUR.injoignable;
  const avant = w.omen().length;
  w.vivants()[0].ferme(1006, 0);
  await w.avance(8 * SECONDE);
  assert.deepStrictEqual(ecarts(w.omen().slice(avant - 1)).slice(1), [2, 4]);
});

/* ------------------------------------------------------------------ */
/* Une seule connexion à la fois                                       */
/* ------------------------------------------------------------------ */

test('au réveil par l’alarme, une seule connexion est ouverte', async () => {
  const w = monde();
  w.alarme();
  await w.avance(5 * SECONDE);
  assert.strictEqual(w.vivants().length, 1);
});

test('au réveil par un onglet, une seule connexion est ouverte', async () => {
  const w = monde();
  w.onglets[7] = true;
  await w.message({ type: 'ws:subscribe' }, 7);
  await w.avance(5 * SECONDE);
  assert.strictEqual(w.vivants().length, 1);
});

test('« Connecter » pendant une connexion vivante n’en laisse qu’une', async () => {
  const w = monde();
  w.reveil();
  await w.avance(5 * SECONDE);
  assert.strictEqual(w.vivants().length, 1);
  await w.message({ type: 'token', token: 'jeton-2', api_base: OMEN });
  await w.avance(10 * SECONDE);
  assert.strictEqual(w.vivants().length, 1);
  assert.strictEqual(w.vivants()[0].envois[0].token, 'jeton-2');
});

test('sans jeton, aucune connexion', async () => {
  const w = monde({ local: { token: '' } });
  w.reveil();
  await minutes(w, 3);
  assert.strictEqual(w.omen().length, 0);
});

/* ------------------------------------------------------------------ */
/* Ce que le serveur pousse                                            */
/* ------------------------------------------------------------------ */

/* Les formes EXACTES de ``paper_ws.emit`` : ``convergence.maybe_fire`` pour la
   menace, ``newswatch`` pour l'alerte de prix. */
const MENACE = {
  type: 'threat', symbol: null, ts: '2026-12-27T10:00:00+00:00',
  payload: { factors: ['vix'], n_items: 4, llm: true, ts: '2026-12-27T10:00:00+00:00',
             digest: 'CONVERGENCE\nLe VIX dépasse 30 et les futures décrochent.' }
};
const ALERTE = {
  type: 'alert', symbol: 'KO', ts: '2026-12-27T10:00:00+00:00',
  payload: { id: 'a1', op: 'above', price: 70, current_price: 70.4,
             message: 'KO est passé au-dessus de 70' }
};

test('une menace et une alerte poussées arrivent avec leur texte', async () => {
  const w = monde();
  w.reveil();
  await w.avance(SECONDE);
  w.vivants()[0].recoit(MENACE);
  w.vivants()[0].recoit(ALERTE);
  await w.avance(SECONDE);
  assert.strictEqual(w.notifications.length, 2);
  assert.match(w.notifications[0].message, /VIX dépasse 30/);
  assert.match(w.notifications[1].message, /KO est passé au-dessus de 70/);
});

/** Le nombre de poussées ``type`` arrivées dans un onglet. */
function poussees(w, tab, type) {
  return w.recus.filter(function (r) {
    return r.tab === tab && r.message.type === 'ws' && r.message.payload.type === type;
  }).length;
}

test('un onglet reçoit toutes les poussées, pas seulement la première', async () => {
  const w = monde();
  w.onglets[7] = true;
  await w.message({ type: 'ws:subscribe' }, 7);
  await w.message({ type: 'btc:scalp', on: true }, 7);
  await w.avance(5 * SECONDE);
  for (let i = 0; i < 3; i += 1) {
    w.vivants()[0].recoit(ALERTE);
    await w.avance(SECONDE);
  }
  assert.strictEqual(poussees(w, 7, 'alert'), 3);
  w.sommeil();
  w.alarme();
  await w.avance(5 * SECONDE);
  w.vivants()[0].recoit(MENACE);
  await w.avance(SECONDE);
  assert.strictEqual(poussees(w, 7, 'threat'), 1);
  assert.strictEqual(w.binance().length, 2, 'le prix du Bitcoin n’arrive plus');
});

test('un onglet parti vers un autre site n’est plus appelé', async () => {
  const w = monde();
  w.onglets[7] = true;
  await w.message({ type: 'ws:subscribe' }, 7);
  await w.avance(5 * SECONDE);
  delete w.onglets[7];                     /* même onglet, plus de panneau */
  w.vivants()[0].recoit(ALERTE);
  await w.avance(SECONDE);
  assert.deepStrictEqual(Object.keys(w.contexte.subscribers), []);
});

/* ------------------------------------------------------------------ */
/* Le sommeil du service worker                                        */
/* ------------------------------------------------------------------ */

const FICHE_CHANGEE = { type: 'brief_changed', symbol: null, payload: { reason: 'order' } };

test('après un sommeil, les onglets ouverts reçoivent encore les poussées', async () => {
  const w = monde();
  w.onglets[7] = true;
  w.onglets[8] = true;
  await w.message({ type: 'ws:subscribe' }, 7);
  await w.message({ type: 'ws:subscribe' }, 8);
  await w.avance(5 * SECONDE);
  w.sommeil();
  w.recus.length = 0;

  await w.avance(MINUTE);
  w.alarme();
  await w.avance(5 * SECONDE);
  w.vivants()[0].recoit(FICHE_CHANGEE);
  await w.avance(SECONDE);
  const touches = w.recus.filter(function (r) {
    return r.message.type === 'ws' && r.message.payload.payload.reason === 'order';
  }).map(function (r) { return r.tab; }).sort();
  assert.deepStrictEqual(touches, [7, 8]);
});

test('après un sommeil, un onglet fermé n’est plus appelé', async () => {
  const w = monde();
  w.onglets[7] = true;
  await w.message({ type: 'ws:subscribe' }, 7);
  await w.avance(5 * SECONDE);
  w.ongletFerme(7);
  await w.avance(SECONDE);
  w.sommeil();
  w.alarme();
  await w.avance(5 * SECONDE);
  assert.deepStrictEqual(Object.keys(w.contexte.subscribers), []);
});

test('après un sommeil, le flux Bitcoin reprend pour l’onglet qui le demande', async () => {
  const w = monde();
  w.onglets[7] = true;
  await w.message({ type: 'ws:subscribe' }, 7);
  await w.message({ type: 'btc:scalp', on: true }, 7);
  await w.avance(5 * SECONDE);
  assert.strictEqual(w.binance().length, 1);
  w.sommeil();
  await w.avance(MINUTE);
  w.alarme();
  await w.avance(5 * SECONDE);
  assert.strictEqual(w.binance().length, 2, 'le flux Bitcoin n’a pas repris');
});

test('un onglet réveille le service worker sans faire oublier les autres', async () => {
  const w = monde();
  w.onglets[7] = true;
  w.onglets[8] = true;
  await w.message({ type: 'ws:subscribe' }, 7);
  await w.avance(5 * SECONDE);
  w.sommeil();
  await w.message({ type: 'ws:subscribe' }, 8);
  await w.avance(5 * SECONDE);
  w.sommeil();
  w.alarme();
  await w.avance(5 * SECONDE);
  assert.deepStrictEqual(Object.keys(w.contexte.subscribers).sort(), ['7', '8']);
});

/* ------------------------------------------------------------------ */
/* Appels HTTP                                                         */
/* ------------------------------------------------------------------ */

test('le jeton ne part que vers l’adresse réglée', async () => {
  const w = monde();
  w.reveil();
  for (const chemin of ['/brief?symbol=KO', 'https://ailleurs.invalid/api/paper/brief',
                        'HTTP://ailleurs.invalid/x', '//ailleurs.invalid/x']) {
    await w.message({ type: 'api', path: chemin, method: 'GET' }, 7);
  }
  assert.strictEqual(w.requetes.length, 4);
  assert.strictEqual(w.requetes[0].url, OMEN + '/api/paper/brief?symbol=KO');
  assert.strictEqual(w.requetes[0].init.headers.Authorization, 'Bearer jeton-1');
  const origines = w.requetes.map(function (r) { return new URL(r.url).origin; });
  assert.deepStrictEqual(origines, [OMEN, OMEN, OMEN, OMEN]);
});

/* ------------------------------------------------------------------ */
/* Une alerte = une notification                                       */
/* ------------------------------------------------------------------ */

const VUE_PAR_UN_ONGLET = { type: 'notify', id: 'alert-a1', title: 'Alertes',
                            message: 'KO au-dessus de 70' };

test('deux onglets sur le même titre ne notifient l’alerte qu’une fois', async () => {
  const w = monde();
  w.sommeil();                                  /* les deux messages le réveillent */
  await Promise.all([w.message(VUE_PAR_UN_ONGLET, 7), w.message(VUE_PAR_UN_ONGLET, 8)]);
  await w.avance(SECONDE);
  assert.strictEqual(w.notifications.length, 1);

  await w.message(Object.assign({}, VUE_PAR_UN_ONGLET, { id: 'alert-a2' }), 7);
  await w.message({ type: 'notify', title: 'Bilan', message: 'fini' }, 7);
  await w.message({ type: 'notify', title: 'Bilan', message: 'fini' }, 7);
  await w.avance(SECONDE);
  assert.strictEqual(w.notifications.length, 4, 'une autre alerte et un bilan passent toujours');
});

test('l’alerte vue par le serveur puis par un onglet ne sonne qu’une fois, même après un sommeil', async () => {
  const w = monde();
  w.reveil();
  await w.avance(SECONDE);
  w.vivants()[0].recoit(ALERTE);
  await w.avance(SECONDE);
  assert.strictEqual(w.notifications.length, 1);
  w.sommeil();
  await w.avance(35 * SECONDE);
  await w.message(VUE_PAR_UN_ONGLET, 7);
  await w.avance(SECONDE);
  assert.strictEqual(w.notifications.length, 1, 'le réveil a fait oublier l’alerte déjà montrée');

  await w.avance(MINUTE);
  await w.message(VUE_PAR_UN_ONGLET, 7);
  await w.avance(SECONDE);
  assert.strictEqual(w.notifications.length, 2, 'au-delà d’une minute, elle repasse');
});
