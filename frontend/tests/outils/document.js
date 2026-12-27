'use strict';
/**
 * Faux document HTML, sans dépendance, pour tester les vrais scripts du site.
 *
 * Fidèle là où les tests en ont besoin : analyse du HTML (balises, attributs avec
 * ou sans guillemets, entités, <textarea>), sélecteurs, propagation des événements
 * et gestionnaires écrits dans le HTML (onclick="…"). Il ne met rien en page.
 */

const VIDES = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const TEXTE_BRUT = new Set(['script', 'style']);
const TEXTE_DECODE = new Set(['textarea', 'title']);
const ENTITES = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', times: '×', middot: '·',
    hellip: '…', rarr: '→', larr: '←', mdash: '—', ndash: '–', bull: '•', euro: '€',
};

function decoder(texte) {
    return texte.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));|&(amp|lt|gt|quot)(?![a-z0-9=])/gi, (tout, hexa, dec, nom, court) => {
        if (hexa) return String.fromCodePoint(parseInt(hexa, 16));
        if (dec) return String.fromCodePoint(Number(dec));
        return ENTITES[nom || court] !== undefined ? ENTITES[nom || court] : tout;
    });
}

const encoder = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ─── Sélecteurs ─────────────────────────────────────────────────────

const JETON = /\s*([>+~])\s*|(\s+)|\*|([#.]?)([\w-]+|\\.)+|\[\s*([\w-]+)\s*(?:([~^$*|]?=)\s*(?:"((?:\\.|[^"])*)"|'((?:\\.|[^'])*)'|([^\]\s]*)))?\s*\]|:not\(([^)]*)\)|:([\w-]+)(?:\(([^)]*)\))?/y;

function compiler(selecteur) {
    return String(selecteur).split(/,(?![^[(]*[\])])/).map(brut => {
        const s = brut.trim();
        const etapes = [{ lien: null, tests: [] }];
        JETON.lastIndex = 0;
        while (JETON.lastIndex < s.length) {
            const debut = JETON.lastIndex;
            const m = JETON.exec(s);
            if (!m || JETON.lastIndex === debut) throw new Error(`Sélecteur non géré : ${selecteur}`);
            const texte = m[0];
            const tests = etapes[etapes.length - 1].tests;
            if (m[1] || m[2]) etapes.push({ lien: m[1] || ' ', tests: [] });
            else if (texte === '*') tests.push(() => true);
            else if (texte[0] === '#') tests.push(e => e.id === texte.slice(1));
            else if (texte[0] === '.') tests.push(e => e.classList.contains(texte.slice(1)));
            else if (texte[0] === '[') {
                const v = [m[7], m[8], m[9]].find(x => x !== undefined);
                const attendu = v === undefined ? undefined : v.replace(/\\(.)/g, '$1');
                tests.push(e => {
                    const reel = e.getAttribute(m[5]);
                    if (reel === null) return false;
                    if (!m[6]) return true;
                    if (m[6] === '=') return reel === attendu;
                    if (m[6] === '^=') return reel.startsWith(attendu);
                    if (m[6] === '$=') return reel.endsWith(attendu);
                    if (m[6] === '*=') return reel.includes(attendu);
                    return reel.split(/\s+/).includes(attendu);
                });
            } else if (texte.startsWith(':not(')) {
                const sauf = compiler(m[10]);
                tests.push(e => !correspond(e, sauf));
            } else if (texte[0] === ':') {
                const pseudo = {
                    checked: e => !!e.checked, disabled: e => !!e.disabled, enabled: e => !e.disabled,
                    'first-child': e => e.parentNode.children[0] === e,
                    'last-child': e => e.parentNode.children.at(-1) === e,
                }[m[11]];
                if (!pseudo) throw new Error(`Pseudo-classe non gérée : ${selecteur}`);
                tests.push(pseudo);
            } else tests.push(e => e.localName === texte.toLowerCase());
        }
        return etapes;
    });
}

function correspond(element, compile) {
    const remonter = (e, etapes, i) => {
        if (!etapes[i].tests.every(t => t(e))) return false;
        if (i === 0) return true;
        const lien = etapes[i].lien;
        for (let p = lien === '+' || lien === '~' ? e.previousElementSibling : e.parentElement; p;
            p = lien === '+' || lien === '~' ? p.previousElementSibling : p.parentElement) {
            if (remonter(p, etapes, i - 1)) return true;
            if (lien === '>' || lien === '+') return false;
        }
        return false;
    };
    return compile.some(etapes => remonter(element, etapes, etapes.length - 1));
}

// ─── Événements ─────────────────────────────────────────────────────

class Cible {
    constructor() { this._ecoutes = []; }

    addEventListener(type, fn, options) {
        const capture = options === true || !!(options && options.capture);
        if (!fn || this._ecoutes.some(e => e.type === type && e.fn === fn && e.capture === capture)) return;
        this._ecoutes.push({ type, fn, capture, once: !!(options && options.once) });
    }

    removeEventListener(type, fn, options) {
        const capture = options === true || !!(options && options.capture);
        this._ecoutes = this._ecoutes.filter(e => !(e.type === type && e.fn === fn && e.capture === capture));
    }

    /** Descente (capture), puis cible et remontée, comme dans un navigateur. */
    dispatchEvent(evt) {
        const chemin = [];
        for (let n = this; n; n = n.parentNode || (n.defaultView !== undefined ? n.defaultView : null)) chemin.push(n);
        evt.target = evt.target || this;
        const appeler = (n, capture) => {
            if (evt._stop) return;
            evt.currentTarget = n;
            for (const e of [...n._ecoutes]) {
                if (e.type !== evt.type || e.capture !== capture) continue;
                if (e.once) n._ecoutes = n._ecoutes.filter(x => x !== e);
                if (typeof e.fn === 'function') e.fn.call(n, evt); else e.fn.handleEvent(evt);
                if (evt._stopNet) return;
            }
            if (capture) return;
            const direct = n['on' + evt.type];
            if (typeof direct === 'function') { if (direct.call(n, evt) === false) evt.preventDefault(); }
        };
        [...chemin].reverse().forEach(n => appeler(n, true));
        (evt.bubbles ? chemin : [this]).forEach(n => appeler(n, false));
        return !evt.defaultPrevented;
    }
}

class Evenement {
    constructor(type, options = {}) {
        this.type = type;
        this.bubbles = !!options.bubbles;
        this.defaultPrevented = false;
        Object.keys(options).forEach(k => { if (k !== 'bubbles') this[k] = options[k]; });
    }
    preventDefault() { this.defaultPrevented = true; }
    stopPropagation() { this._stop = true; }
    stopImmediatePropagation() { this._stop = this._stopNet = true; }
}

// ─── Nœuds ──────────────────────────────────────────────────────────

class Noeud extends Cible {
    constructor(doc) { super(); this.ownerDocument = doc; this.parentNode = null; this.childNodes = []; }
    /** Dans un message d'échec : court, jamais toute la page (le test se figerait). */
    [Symbol.for('nodejs.util.inspect.custom')]() { return `<${this.nodeName || 'document'}${this.id ? ' #' + this.id : ''}>`; }

    get parentElement() { return this.parentNode instanceof Element ? this.parentNode : null; }
    get firstChild() { return this.childNodes[0] || null; }
    get lastChild() { return this.childNodes.at(-1) || null; }
    get children() { return this.childNodes.filter(n => n instanceof Element); }
    get childElementCount() { return this.children.length; }
    get firstElementChild() { return this.children[0] || null; }
    get lastElementChild() { return this.children.at(-1) || null; }
    get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === this.ownerDocument; }
    get nextSibling() { return this._voisin(1, this.parentNode && this.parentNode.childNodes); }
    get nextElementSibling() { return this._voisin(1, this.parentNode && this.parentNode.children); }
    get previousElementSibling() { return this._voisin(-1, this.parentNode && this.parentNode.children); }
    _voisin(pas, liste) { return (liste && liste[liste.indexOf(this) + pas]) || null; }

    contains(autre) { for (let n = autre; n; n = n.parentNode) if (n === this) return true; return false; }

    insertBefore(noeud, repere) {
        const liste = noeud instanceof Fragment ? [...noeud.childNodes] : [noeud];
        liste.forEach(n => {
            if (n.parentNode) n.parentNode.childNodes = n.parentNode.childNodes.filter(x => x !== n);
            n.parentNode = this;
            const i = repere ? this.childNodes.indexOf(repere) : -1;
            if (i < 0) this.childNodes.push(n); else this.childNodes.splice(i, 0, n);
        });
        return noeud;
    }
    appendChild(noeud) { return this.insertBefore(noeud, null); }
    append(...liste) { liste.forEach(n => this.appendChild(this._noeud(n))); }
    prepend(...liste) { const p = this.firstChild; liste.forEach(n => this.insertBefore(this._noeud(n), p)); }
    replaceChildren(...liste) { this._vider(); this.append(...liste); }
    _noeud(n) { return n instanceof Noeud ? n : new Texte(this.ownerDocument, String(n)); }
    _vider() { this.childNodes.forEach(n => { n.parentNode = null; }); this.childNodes = []; }
    removeChild(n) { this.childNodes = this.childNodes.filter(x => x !== n); n.parentNode = null; return n; }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    replaceWith(...liste) { const p = this.parentNode; liste.forEach(n => p.insertBefore(this._noeud(n), this)); this.remove(); }

    get textContent() { return this.childNodes.map(n => n.textContent).join(''); }
    set textContent(v) { this._vider(); if (v !== null && v !== undefined && String(v) !== '') this.appendChild(new Texte(this.ownerDocument, String(v))); }
    get innerText() { return this.textContent; }
    set innerText(v) { this.textContent = v; }

    /** Tous les éléments descendants, dans l'ordre du document. */
    tous() { return this.children.flatMap(e => [e, ...e.tous()]); }
    querySelectorAll(s) { const c = compiler(s); return this.tous().filter(e => correspond(e, c)); }
    querySelector(s) { return this.querySelectorAll(s)[0] || null; }
    getElementsByClassName(c) { return this.tous().filter(e => e.classList.contains(c)); }
    getElementsByTagName(t) { return this.tous().filter(e => t === '*' || e.localName === t.toLowerCase()); }
}

class Texte extends Noeud {
    constructor(doc, data) { super(doc); this.nodeType = 3; this.nodeName = '#text'; this.data = data; }
    get textContent() { return this.data; }
    set textContent(v) { this.data = String(v); }
    get nodeValue() { return this.data; }
    set nodeValue(v) { this.data = String(v); }
}

class Fragment extends Noeud { constructor(doc) { super(doc); this.nodeType = 11; } }

function creerStyle(element) {
    const lire = () => Object.fromEntries((element.getAttribute('style') || '').split(/;(?![^(]*\))/)
        .map(d => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()]).filter(([k]) => k));
    const ecrire = regles => element.setAttribute('style', Object.entries(regles).map(([k, v]) => `${k}:${v}`).join(';'));
    const css = nom => nom.startsWith('--') ? nom : nom.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
    const poser = (nom, valeur) => {
        const r = lire();
        if (valeur === '' || valeur === null || valeur === undefined) delete r[css(nom)]; else r[css(nom)] = String(valeur);
        ecrire(r);
    };
    const methodes = {
        setProperty: poser, removeProperty: nom => poser(nom, ''), getPropertyValue: nom => lire()[nom] || '',
    };
    return new Proxy({}, {
        get: (_, nom) => typeof nom !== 'string' ? undefined
            : methodes[nom] || (nom === 'cssText' ? element.getAttribute('style') || '' : lire()[css(nom)] || ''),
        set: (_, nom, valeur) => { if (nom === 'cssText') element.setAttribute('style', valeur); else poser(nom, valeur); return true; },
    });
}

const COULEUR = /^(#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(rgb|hsl)a?\([\d\s.,%/deg-]+\)|transparent|black|white|red|green|blue|gray|grey)$/i;

/** Contexte 2D qui refuse, comme un vrai, une couleur invalide dans un dégradé. */
function creerContexte2d(canvas) {
    const appels = canvas.appels = [];
    const degrade = () => ({ addColorStop: (_, c) => {
        if (!COULEUR.test(String(c).trim())) throw new SyntaxError(`addColorStop : « ${c} » n'est pas une couleur`);
    } });
    const etat = { canvas, createLinearGradient: degrade, createRadialGradient: degrade, measureText: t => ({ width: String(t).length * 6 }) };
    return new Proxy(etat, {
        get: (o, nom) => nom in o ? o[nom] : (...args) => { appels.push([nom, ...args]); },
        set: (o, nom, v) => { o[nom] = v; return true; },
    });
}

class Element extends Noeud {
    constructor(doc, balise) {
        super(doc);
        this.nodeType = 1;
        this.localName = balise.toLowerCase();
        this.attributs = new Map();
        this.style = creerStyle(this);
        this.scrollTop = this.scrollLeft = 0;
        const nomData = k => 'data-' + k.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
        this.dataset = new Proxy({}, {
            get: (_, k) => typeof k === 'string' && this.hasAttribute(nomData(k)) ? this.getAttribute(nomData(k)) : undefined,
            set: (_, k, v) => { this.setAttribute(nomData(k), v); return true; },
            deleteProperty: (_, k) => { this.removeAttribute(nomData(k)); return true; },
            has: (_, k) => this.hasAttribute(nomData(k)),
        });
        const classes = () => (this.getAttribute('class') || '').split(/\s+/).filter(Boolean);
        this.classList = {
            contains: c => classes().includes(c),
            add: (...cs) => this.setAttribute('class', [...new Set([...classes(), ...cs])].join(' ')),
            remove: (...cs) => this.setAttribute('class', classes().filter(c => !cs.includes(c)).join(' ')),
            toggle: (c, force) => {
                const mettre = force === undefined ? !classes().includes(c) : !!force;
                this.classList[mettre ? 'add' : 'remove'](c);
                return mettre;
            },
        };
    }

    get tagName() { return this.localName.toUpperCase(); }
    get nodeName() { return this.tagName; }
    getAttribute(n) { return this.attributs.has(n) ? this.attributs.get(n) : null; }
    setAttribute(n, v) { this.attributs.set(n, String(v)); if (/^on/.test(n)) this[n] = undefined; }
    removeAttribute(n) { this.attributs.delete(n); }
    hasAttribute(n) { return this.attributs.has(n); }
    toggleAttribute(n, force) { if (force === undefined ? !this.hasAttribute(n) : force) this.setAttribute(n, ''); else this.removeAttribute(n); }

    get value() {
        if (this._valeur !== undefined) return this._valeur;
        if (this.localName === 'textarea') return this.textContent;
        if (this.localName === 'select') { const o = this.selectedOptions[0]; return o ? o.value : ''; }
        if (this.localName === 'option') return this.hasAttribute('value') ? this.getAttribute('value') : this.textContent.trim();
        const v = this.getAttribute('value');
        return v === null ? (/^(checkbox|radio)$/.test(this.type) ? 'on' : '') : v;
    }
    set value(v) {
        if (this.localName === 'select') { this.options.forEach(o => { o.selected = o.value === String(v); }); return; }
        this._valeur = v === null || v === undefined ? '' : String(v);
    }
    get options() { return this.querySelectorAll('option'); }
    get selectedOptions() { const o = this.options; const c = o.filter(x => x.selected); return c.length ? c.slice(-1) : o.slice(0, 1); }
    get selectedIndex() { return this.options.indexOf(this.selectedOptions[0]); }
    set selectedIndex(i) { this.options.forEach((o, k) => { o.selected = k === i; }); }
    get type() { return this.getAttribute('type') || (this.localName === 'button' ? 'submit' : this.localName === 'input' ? 'text' : ''); }
    set type(v) { this.setAttribute('type', v); }

    get innerHTML() { return this.childNodes.map(serialiser).join(''); }
    set innerHTML(html) { this._vider(); analyser(this.ownerDocument, String(html), this); }
    get outerHTML() { return serialiser(this); }
    set outerHTML(html) { const f = new Fragment(this.ownerDocument); analyser(this.ownerDocument, String(html), f); this.replaceWith(...f.childNodes); }
    insertAdjacentHTML(ou, html) {
        const f = new Fragment(this.ownerDocument);
        analyser(this.ownerDocument, String(html), f);
        if (ou === 'beforeend') this.appendChild(f);
        else if (ou === 'afterbegin') this.insertBefore(f, this.firstChild);
        else if (ou === 'beforebegin') this.parentNode.insertBefore(f, this);
        else this.parentNode.insertBefore(f, this.nextSibling);
    }

    matches(s) { return correspond(this, compiler(s)); }
    closest(s) { const c = compiler(s); for (let e = this; e; e = e.parentElement) if (correspond(e, c)) return e; return null; }

    click() {
        if (this.disabled) return;
        if (this.localName === 'input' && this.type === 'checkbox') this.checked = !this.checked;
        if (this.localName === 'input' && this.type === 'radio') {
            this.ownerDocument.querySelectorAll('input').filter(r => r.type === 'radio' && r.name === this.name).forEach(r => { r.checked = false; });
            this.checked = true;
        }
        const suite = this.dispatchEvent(new Evenement('click', { bubbles: true, button: 0 }));
        if (this.localName === 'input' && /^(checkbox|radio)$/.test(this.type)) this.emettre('change');
        const formulaire = suite && this.localName === 'button' && this.type === 'submit' && this.closest('form');
        if (formulaire) formulaire.emettre('submit');
    }
    emettre(type, options) { return this.dispatchEvent(new Evenement(type, { bubbles: true, ...options })); }

    focus() { this.ownerDocument.activeElement = this; }
    blur() { this.ownerDocument.activeElement = this.ownerDocument.body; }
    select() {}
    setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; }
    scrollIntoView() {}
    scrollTo() {}
    getBoundingClientRect() { return { top: 0, left: 0, right: 600, bottom: 200, width: 600, height: 200, x: 0, y: 0 }; }
    getClientRects() { return [this.getBoundingClientRect()]; }
    get viewBox() {
        const [x, y, width, height] = (this.getAttribute('viewBox') || '0 0 0 0').split(/[\s,]+/).map(Number);
        return { baseVal: { x, y, width, height } };
    }
    animate() { return { cancel() {}, finish() {}, finished: Promise.resolve() }; }
    getContext() { return this._contexte || (this._contexte = creerContexte2d(this)); }
    getAnimations() { return []; }
    setPointerCapture() {}
}

['offsetWidth', 'clientWidth', 'scrollWidth'].forEach(p => Object.defineProperty(Element.prototype, p, { get: () => 600 }));
['offsetHeight', 'clientHeight', 'scrollHeight'].forEach(p => Object.defineProperty(Element.prototype, p, { get: () => 200 }));
['offsetTop', 'offsetLeft'].forEach(p => Object.defineProperty(Element.prototype, p, { get: () => 0 }));
// Propriétés texte et booléennes reflétées par un attribut.
Object.entries({ id: 'id', className: 'class', title: 'title', href: 'href', src: 'src', name: 'name', placeholder: 'placeholder', download: 'download', htmlFor: 'for', alt: 'alt' })
    .forEach(([prop, attr]) => Object.defineProperty(Element.prototype, prop, {
        get() { return this.getAttribute(attr) || ''; }, set(v) { this.setAttribute(attr, v); },
    }));
['disabled', 'hidden', 'checked', 'selected', 'readOnly', 'multiple', 'open'].forEach(p => Object.defineProperty(Element.prototype, p, {
    get() { return this.hasAttribute(p.toLowerCase()); }, set(v) { this.toggleAttribute(p.toLowerCase(), !!v); },
}));
// onclick="…" : compilé à la demande dans la page, comme le fait un navigateur.
['click', 'change', 'input', 'submit', 'keydown', 'keyup', 'mousedown', 'mouseenter', 'mouseleave', 'load', 'error', 'blur', 'focus'].forEach(t => {
    const attr = 'on' + t;
    Object.defineProperty(Element.prototype, attr, {
        get() {
            if (this['_' + attr] !== undefined) return this['_' + attr];
            const code = this.getAttribute(attr);
            return code === null ? null : this.ownerDocument.compiler(code);
        },
        set(fn) { this['_' + attr] = fn; },
    });
});

const encoderAttribut = s => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
function serialiser(n) {
    if (n instanceof Texte) return n.parentNode && TEXTE_BRUT.has(n.parentNode.localName) ? n.data : encoder(n.data);
    const attrs = [...n.attributs].map(([k, v]) => ` ${k}="${encoderAttribut(v)}"`).join('');
    return `<${n.localName}${attrs}>` + (VIDES.has(n.localName) ? '' : `${n.innerHTML}</${n.localName}>`);
}

/** Analyse `html` et accroche les nœuds obtenus sous `racine`. */
function analyser(doc, html, racine) {
    let courant = racine;
    let i = 0;
    if (TEXTE_DECODE.has(racine.localName)) { racine.appendChild(new Texte(doc, decoder(html))); return; }
    const texte = s => { if (s) courant.appendChild(new Texte(doc, s)); };
    while (i < html.length) {
        const chevron = html.indexOf('<', i);
        if (chevron < 0) { texte(decoder(html.slice(i))); break; }
        texte(decoder(html.slice(i, chevron)));
        i = chevron;
        if (html.startsWith('<!--', i)) { const f = html.indexOf('-->', i + 4); i = f < 0 ? html.length : f + 3; continue; }
        if (html[i + 1] === '!') { const f = html.indexOf('>', i); i = f < 0 ? html.length : f + 1; continue; }
        const fermeture = /^<\/([a-z][^\s/>]*)[^>]*>/i.exec(html.slice(i, i + 200));
        if (fermeture) {
            i += fermeture[0].length;
            for (let e = courant; e && e !== racine; e = e.parentNode) {
                if (e.localName === fermeture[1].toLowerCase()) { courant = e.parentNode; break; }
            }
            continue;
        }
        const ouverture = /^<([a-z][^\s/>]*)/i.exec(html.slice(i, i + 200));
        if (!ouverture) { texte('<'); i++; continue; }
        i += ouverture[0].length;
        const element = new Element(doc, ouverture[1]);
        const ATTRIBUT = /[\s/]*(?:([^\s/>=][^\s/>=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?)?/y;
        while (i < html.length && html[i] !== '>') {
            ATTRIBUT.lastIndex = i;
            const m = ATTRIBUT.exec(html);
            if (!m[0]) { i++; continue; }
            i = ATTRIBUT.lastIndex;
            const nom = m[1] && m[1].toLowerCase();
            if (nom && !element.attributs.has(nom)) element.attributs.set(nom, decoder([m[2], m[3], m[4]].find(v => v !== undefined) || ''));
        }
        i++;
        // Une option (ou une ligne de liste) ferme la précédente laissée ouverte.
        if (element.localName === courant.localName && /^(option|li)$/.test(element.localName)) courant = courant.parentNode;
        courant.appendChild(element);
        if (TEXTE_BRUT.has(element.localName) || TEXTE_DECODE.has(element.localName)) {
            const fin = html.toLowerCase().indexOf(`</${element.localName}`, i);
            const corps = html.slice(i, fin < 0 ? html.length : fin);
            // Un navigateur ignore un saut de ligne placé juste après <textarea>.
            const contenu = element.localName === 'textarea' ? corps.replace(/^\n/, '') : corps;
            if (contenu) element.appendChild(new Texte(doc, TEXTE_BRUT.has(element.localName) ? contenu : decoder(contenu)));
            i = fin < 0 ? html.length : html.indexOf('>', fin) + 1;
        } else if (!VIDES.has(element.localName)) courant = element;
    }
}

class Document extends Noeud {
    /** @param compilerCode transforme le texte d'un onclick="…" en fonction de la page */
    constructor(html, compilerCode) {
        super(null);
        this.ownerDocument = this;
        this.nodeType = 9;
        this.compiler = compilerCode;
        this.hidden = false;
        this.visibilityState = 'visible';
        this.defaultView = null;
        this.fonts = { ready: Promise.resolve(), load: () => Promise.resolve([]), addEventListener() {} };
        this.documentElement = this.createElement('html');
        this.head = this.createElement('head');
        this.body = this.createElement('body');
        this.appendChild(this.documentElement);
        this.documentElement.append(this.head, this.body);
        analyser(this, html, this.body);
        this.activeElement = this.body;
    }
    createElement(b) { return new Element(this, b); }
    createElementNS(_, b) { return new Element(this, b); }
    createTextNode(t) { return new Texte(this, String(t)); }
    createDocumentFragment() { return new Fragment(this); }
    createRange() { return { selectNodeContents() {}, setStart() {}, setEnd() {}, collapse() {} }; }
    getElementById(id) { return this.tous().find(e => e.id === id) || null; }
    execCommand() { return true; }
}

module.exports = { Document, Element, Evenement, Cible, decoder };
