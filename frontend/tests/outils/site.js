'use strict';
/**
 * Ouvre une vraie page du site (index.html ou login.html) dans un faux navigateur :
 * mêmes scripts, même ordre. Le réseau, l'horloge et les boîtes de dialogue sont
 * pilotés par le test.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Document, Element, Evenement, Cible } = require('./document.js');

const RACINE = path.join(__dirname, '..', '..');
const lire = f => fs.readFileSync(path.join(RACINE, f), 'utf8');

const VARIABLES_CSS = Object.fromEntries([...lire('css/style.css').matchAll(/^:root\s*\{([\s\S]*?)\n\}/gm)]
    .flatMap(bloc => [...bloc[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(m => [m[1], m[2].trim()])));

/** Horloge manuelle : rien ne se déclenche tant que le test n'avance pas. */
class Horloge {
    constructor() { this.maintenant = 0; this.taches = new Map(); this.numero = 0; }
    poser(fn, delai, periode, args) {
        this.taches.set(++this.numero, { a: this.maintenant + Math.max(0, Number(delai) || 0), fn, periode, args });
        return this.numero;
    }
    annuler(id) { this.taches.delete(id); }
    periodiques() { return [...this.taches.values()].filter(t => t.periode !== null).length; }
    async avancer(ms) {
        const fin = this.maintenant + ms;
        await souffler();
        for (;;) {
            const suivante = [...this.taches].filter(([, t]) => t.a <= fin).sort((x, y) => x[1].a - y[1].a || x[0] - y[0])[0];
            if (!suivante) break;
            const [id, t] = suivante;
            this.maintenant = Math.max(this.maintenant, t.a);
            if (t.periode === null) this.taches.delete(id); else t.a = this.maintenant + Math.max(1, t.periode);
            t.fn(...(t.args || []));
            await souffler();
        }
        this.maintenant = fin;
    }
}

/** Laisse finir les promesses en cours. */
async function souffler() { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)); }

function creerReponse(valeur) {
    const v = valeur && typeof valeur === 'object' && 'corps' in valeur && 'statut' in valeur ? valeur : { statut: 200, corps: valeur };
    const texte = typeof v.corps === 'string' ? v.corps : JSON.stringify(v.corps === undefined ? {} : v.corps);
    return {
        ok: v.statut >= 200 && v.statut < 300, status: v.statut, statusText: '',
        headers: { get: () => null },
        json: async () => JSON.parse(texte), text: async () => texte,
        blob: async () => ({ size: texte.length }),
    };
}

/** Réponses réalistes des routes que toutes les pages interrogent. */
const BASE = {
    'GET /api/monitoring/stats': {
        cpu: { percent: 12, count: 12, freq_current: 800 }, memory: { total_gb: 15, used_gb: 3.4, available_gb: 11.6, percent: 22.7 },
        disk: { total_gb: 1382, used_gb: 234.5, free_gb: 1147.5, percent: 17, disks: [] }, temperature: { cpu_temp: 48, available: true },
        network: { bytes_sent_mb: 1.5, bytes_recv_mb: 2.5 },
    },
    'GET /api/monitoring/system': { hostname: 'omen', os: 'Linux 7', python_version: '3.14.0', boot_time: '2026-12-26T06:00:00', uptime_hours: 20 },
    'GET /api/nodes': [],
    'GET /api/diagnostic': { overall: 'ok', ok: 1, warnings: 0, criticals: 0, checks: [{ level: 'ok', name: 'CPU', value: '12 %', message: 'Normal' }] },
};

/** Réponse d'erreur, au format de FastAPI. */
const refus = (statut, detail = 'refus de test') => ({ statut, corps: { detail } });

/**
 * @param {object} o
 * @param {string} [o.page]      'index.html' (défaut) ou 'login.html'
 * @param {object} [o.compte]    compte connecté ; null = personne
 * @param {object} [o.api]       { 'GET /api/x/{}': valeur | refus() | fonction } — {} = un segment libre
 * @param {*}      [o.defaut]    réponse aux adresses non prévues (défaut : {})
 * @param {boolean} [o.base]     false = ne pas répondre aux routes communes (BASE)
 * @param {string} [o.langue]    'fr' (défaut), 'en', 'it'
 */
function ouvrir(o = {}) {
    const compte = o.compte === undefined ? { id: 1, username: 'essai', role: 'admin', is_admin: true, allowed_modules: null } : o.compte;
    const horloge = new Horloge();
    const appels = [];
    const api = { 'GET /api/auth/me': compte, ...(o.base === false ? {} : BASE), ...(o.api || {}) };
    const stockage = new Map();
    if (compte) { stockage.set('omenserver_token', 'jeton-essai'); stockage.set('omenserver_user', JSON.stringify(compte)); }
    if (o.langue) stockage.set('omen-lang', o.langue);
    const html = lire(o.page || 'index.html');

    const fenetre = new Cible();
    const contexte = vm.createContext(fenetre);
    const compiler = code => vm.runInContext(`(function (event) {${code}\n})`, contexte);
    const document = new Document(html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/^[\s\S]*<body[^>]*>|<\/body>[\s\S]*$/g, ''), compiler);
    document.defaultView = fenetre;

    const trouver = (methode, url) => {
        const chemin = url.split('?')[0];
        for (const [cle, valeur] of Object.entries(api).reverse()) {
            const [m, motif] = cle.split(' ');
            const re = new RegExp('^' + motif.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{\}/g, '[^/]+') + '$');
            if ((m === methode || m === '*') && re.test(chemin)) return { valeur };
        }
        return { valeur: o.defaut };
    };
    const fetch = async (url, options = {}) => {
        const methode = (options.method || 'GET').toUpperCase();
        let corps = options.body;
        try { corps = JSON.parse(options.body); } catch (_) { /* formulaire ou vide */ }
        const appel = { methode, url: String(url), corps, options };
        appels.push(appel);
        let { valeur } = trouver(methode, appel.url);
        if (typeof valeur === 'function') valeur = await valeur(appel);
        if (valeur instanceof Error) throw valeur;
        return creerReponse(valeur);
    };

    const navigations = [];
    const adresse = { origin: 'http://essai.local', protocol: 'http:', host: 'essai.local', hostname: 'essai.local', pathname: '/', search: '', hash: '' };
    const location = {
        ...adresse, reload: () => navigations.push('(recharger)'), replace: u => navigations.push(u), assign: u => navigations.push(u),
        get href() { return adresse.origin + adresse.pathname; }, set href(u) { navigations.push(u); },
    };
    const history = {
        state: null, entrees: [],
        pushState(etat) { this.state = etat; this.entrees.push(etat); }, replaceState(etat) { this.state = etat; },
    };
    const dialogues = { confirm: () => true, prompt: () => null, alert: () => undefined, messages: [], ...(o.dialogues || {}) };
    const dire = genre => (texte, defaut) => { dialogues.messages.push(String(texte)); return dialogues[genre](String(texte), defaut); };
    const prises = [];
    class WebSocket {
        constructor(url) { this.url = url; this.readyState = 0; this.envois = []; prises.push(this); }
        send(m) { this.envois.push(m); }
        close() { this.readyState = 3; }
    }
    Object.assign(WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
    const presse = [];
    const muet = () => {};

    Object.assign(fenetre, {
        window: fenetre, self: fenetre, document, location, history, fetch, WebSocket, Element, HTMLElement: Element,
        localStorage: {
            getItem: k => stockage.has(k) ? stockage.get(k) : null, setItem: (k, v) => { stockage.set(k, String(v)); },
            removeItem: k => { stockage.delete(k); },
        },
        sessionStorage: { getItem: () => null, setItem: muet, removeItem: muet },
        navigator: { userAgent: 'essai', language: 'fr-FR', onLine: true, clipboard: { writeText: async t => { presse.push(t); } } },
        console: { log: muet, info: muet, warn: muet, debug: muet, error: muet },
        setTimeout: (fn, d, ...a) => horloge.poser(fn, d, null, a), setInterval: (fn, d, ...a) => horloge.poser(fn, d, Number(d) || 0, a),
        clearTimeout: id => horloge.annuler(id), clearInterval: id => horloge.annuler(id),
        requestAnimationFrame: fn => horloge.poser(() => fn(horloge.maintenant), 16, null),
        cancelAnimationFrame: id => horloge.annuler(id),
        performance: { now: () => horloge.maintenant },
        getComputedStyle: e => ({ display: 'block', getPropertyValue: n => (e.style && e.style.getPropertyValue(n)) || VARIABLES_CSS[n] || '' }),
        matchMedia: () => ({ matches: false, addEventListener: muet, removeEventListener: muet, addListener: muet }),
        IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
        ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
        MutationObserver: class { observe() {} disconnect() {} },
        confirm: dire('confirm'), prompt: dire('prompt'), alert: dire('alert'),
        CSS: { escape: s => String(s).replace(/[^\w-]/g, c => '\\' + c) },
        URL: class extends URL { static createObjectURL() { return 'blob:essai'; } static revokeObjectURL() {} },
        URLSearchParams, Blob, FormData, Response, TextDecoder, TextEncoder, AbortController, Event: Evenement, CustomEvent: Evenement, KeyboardEvent: Evenement,
        Image: class { constructor() { return document.createElement('img'); } }, open: muet, scrollTo: muet, devicePixelRatio: 2,
        innerWidth: 1280, innerHeight: 800, getSelection: () => ({ removeAllRanges: muet, addRange: muet, toString: () => '' }),
    });

    for (const m of html.matchAll(/<script(?:\s+src="([^"?]+)[^"]*")?[^>]*>([\s\S]*?)<\/script>/g)) {
        const fichier = m[1] ? m[1].replace(/^\//, '') : `${o.page || 'index.html'} (script en ligne)`;
        new vm.Script(m[1] ? lire(fichier) : m[2], { filename: fichier }).runInContext(contexte);
    }

    const site = {
        document, fenetre, horloge, appels, api, stockage, navigations, history, dialogues, prises, presse, souffler,
        /** Objet global de la page, même déclaré avec `const`. */
        lire: nom => vm.runInContext(nom, contexte),
        id: i => document.getElementById(i),
        contenu: () => document.getElementById('module-content'),
        /** Textes des notifications affichées. */
        toasts: () => { const c = document.getElementById('toast-container'); return c ? c.children.map(t => t.textContent.trim()) : []; },
        /** Appels d'écriture (tout sauf GET). */
        ecritures: () => appels.filter(a => a.methode !== 'GET'),
        /** Bouton dont le texte ou le onclick contient `motif`. */
        bouton: (motif, racine = document) => racine.tous().find(e => /^(button|a|span|div|label)$/.test(e.localName)
            && ((e.getAttribute('onclick') || '').includes(motif) || (e.localName === 'button' && e.textContent.trim() === motif))),
    };
    return site;
}

module.exports = { ouvrir, refus, souffler, lire, RACINE };
