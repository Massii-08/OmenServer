'use strict';

/**
 * tests/style.test.js — ``panel.css`` posée une fois sur la racine d'ombre,
 * au lieu d'une ``<link>`` recréée à chaque rendu (DOM bouchon de ``theme.test.js``).
 */
const test = require('node:test');
const assert = require('node:assert');

const URL_CSS = 'chrome-extension://abc/panel.css';

function makeElement(tag) {
  const element = {
    tagName: String(tag || 'div').toUpperCase(),
    children: [], style: {}, dataset: {}, innerHTML: '',
    appendChild: function (child) { element.children.push(child); return child; },
    setAttribute: function () { return undefined; },
    getAttribute: function () { return null; },
    addEventListener: function () { return undefined; },
    querySelector: function () { return null; },
    querySelectorAll: function () { return []; },
    attachShadow: function () {
      element.shadowRoot = makeElement('#shadow');
      if (adopted) { element.shadowRoot.adoptedStyleSheets = []; }
      return element.shadowRoot;
    }
  };
  return element;
}

let adopted = true;          /* la racine connaît-elle ``adoptedStyleSheets`` ? */
let refuseSheet = false;     /* ``replaceSync`` lève */
let answer = null;           /* ce que fait ``fetch`` */
const fetched = [];
const logs = [];

global.window = {
  addEventListener: function () { return undefined; },
  postMessage: function () { return undefined; },
  location: { origin: 'https://www.tradingview.com' }
};
global.location = global.window.location;
global.chrome = { runtime: { getURL: (file) => 'chrome-extension://abc/' + file } };
global.fetch = function (url) { fetched.push(url); return answer(); };
global.CSSStyleSheet = class {
  replaceSync(css) {
    if (refuseSheet) { throw new Error('feuille refusée'); }
    this.css = css;
  }
};
console.debug = function () { logs.push(Array.from(arguments).join(' ')); };

require('../lib/i18n.js');

function reply(ok, css) {
  return () => Promise.resolve({ ok: ok, status: ok ? 200 : 404,
                                 text: () => Promise.resolve(css) });
}

function wait() { return new Promise((resolve) => setTimeout(resolve, 0)); }

/** Un ``content.js`` neuf, monté ; ``before`` est le rendu fait avant la lecture. */
async function mount(options) {
  adopted = options.adopted !== false;
  refuseSheet = !!options.refuseSheet;
  fetched.length = 0;
  logs.length = 0;
  let deliver;
  const gate = new Promise((resolve) => { deliver = resolve; });
  answer = options.sync ? options.answer : () => gate.then(options.answer);
  global.document = {
    documentElement: makeElement('html'), body: makeElement('body'), title: '',
    createElement: makeElement,
    addEventListener: function () { return undefined; },
    querySelector: function () { return null; },
    querySelectorAll: function () { return []; }
  };
  delete require.cache[require.resolve('../content.js')];
  const coach = require('../content.js');
  await wait();
  const shadow = global.document.body.children[0].shadowRoot;
  const before = shadow.innerHTML;
  deliver();
  await wait();
  coach.stopTimers();
  coach.render();
  return { shadow: shadow, before: before, after: shadow.innerHTML };
}

const LINK = '<link rel="stylesheet" href="' + URL_CSS + '">';

test('la <link> tient jusqu’à la lecture, puis la feuille posée la remplace', async () => {
  const panel = await mount({ answer: reply(true, '.omen-wrap{color:red}') });
  assert.ok(panel.before.indexOf(LINK) !== -1, '<link> absente avant la lecture');
  assert.deepStrictEqual(fetched, [URL_CSS]);
  assert.strictEqual(panel.shadow.adoptedStyleSheets.length, 1);
  assert.strictEqual(panel.shadow.adoptedStyleSheets[0].css, '.omen-wrap{color:red}');
  assert.ok(panel.after.indexOf('omen-wrap') !== -1);
  assert.ok(!/<link|<style/.test(panel.after), panel.after.slice(0, 120));
});

const failures = {
  'lecture rejetée': { answer: () => Promise.reject(new Error('réseau')) },
  'fetch qui lève aussitôt': { sync: true, answer: () => { throw new Error('interdit'); } },
  'réponse non ok': { answer: reply(false, 'introuvable') },
  'texte vide': { answer: reply(true, '') },
  'texte fait d’espaces': { answer: reply(true, ' \n\t ') },
  'replaceSync qui lève': { refuseSheet: true, answer: reply(true, 'a{}') }
};

for (const name of Object.keys(failures)) {
  test(name + ' : la <link> reste', async () => {
    const panel = await mount(failures[name]);
    assert.deepStrictEqual(fetched, [URL_CSS], 'la feuille n’a pas été demandée');
    assert.deepStrictEqual(panel.shadow.adoptedStyleSheets, []);
    assert.ok(panel.after.indexOf(LINK) !== -1, '<link> perdue');
    assert.ok(logs.some((line) => line.indexOf('panel.css') !== -1), 'échec muet');
  });
}

test('sans adoptedStyleSheets : rien n’est lu et la <link> reste', async () => {
  const panel = await mount({ adopted: false, answer: reply(true, 'a{}') });
  assert.deepStrictEqual(fetched, []);
  assert.ok(panel.after.indexOf(LINK) !== -1);
});
