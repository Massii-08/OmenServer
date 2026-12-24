'use strict';
// UN NOM EMPLOYÉ MAIS DÉCLARÉ NULLE PART. Ni le parse, ni index.smoke.test.js (qui charge le fichier sans l'exécuter), ni les
// tests à bac à sable (ils injectent eux-mêmes les noms) ne le voient. 23/12 : une fusion a retiré `cooldownReady` de l'import
// de ./aura alors que le combat contre le creeper s'en servait. Chaque tick levait une ReferenceError avalée (carteE3 : 1948),
// le bot restait planté à 3 blocs : 4 morts en trois parties.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const KEYWORDS = new Set(('break case catch class const continue debugger default delete do else export extends false finally for function if import in instanceof '
  + 'let new null return static super switch this throw true try typeof var void while with yield async await of get set arguments undefined').split(' '));
const COMMONJS = new Set(['require', 'module', 'exports', '__dirname', '__filename']);
const BEFORE_REGEX = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'else', 'do', 'await', 'yield']);

/** Les mots et signes du code, sans commentaires, chaînes ni expressions régulières (le code des `${…}` est gardé). */
function tokens(src) {
  const out = [];
  const tpl = [];                                           // profondeur d'accolades de chaque `${` ouvert
  let i = 0; let depth = 0;
  const template = () => {                                  // dans un gabarit : jusqu'au prochain ${ ou à l'accent final
    for (; i < src.length; i++) {
      if (src[i] === '\\') { i++; continue; }
      if (src[i] === '`') { i++; out.push({ v: '`', s: true }); return; }
      if (src[i] === '$' && src[i + 1] === '{') { i += 2; tpl.push(depth++); out.push({ v: '${' }); return; }
    }
  };
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2) + 2; continue; }
    if (c === '"' || c === "'") { for (i++; src[i] !== c; i++) if (src[i] === '\\') i++; i++; out.push({ v: '"', s: true }); continue; }
    if (c === '`') { i++; template(); continue; }
    const w = /^[A-Za-z_$][\w$]*/.exec(src.slice(i, i + 80));
    if (w) { out.push({ v: w[0], id: true, i }); i += w[0].length; continue; }
    const n = /^(?:0[xob][\da-f]+|\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?)n?/i.exec(src.slice(i, i + 40));
    if (n) { out.push({ v: '0', s: true }); i += n[0].length; continue; }
    if (c === '/') {
      const p = out[out.length - 1];
      if (!p || (p.id ? BEFORE_REGEX.has(p.v) : !p.s && p.v !== ')' && p.v !== ']' && p.v !== '}')) {
        for (let set = false, j = i + 1; ; j++) {
          if (src[j] === '\\') { j++; continue; }
          if (src[j] === '[') set = true; else if (src[j] === ']') set = false;
          else if (src[j] === '/' && !set) { i = j + 1; break; }
        }
        while (/[a-z]/.test(src[i])) i++;
        out.push({ v: '/', s: true });
        continue;
      }
    }
    if (c === '{') depth++;
    if (c === '}') {
      depth--;
      if (tpl.length && tpl[tpl.length - 1] === depth) { tpl.pop(); i++; out.push({ v: '}' }); template(); continue; }
    }
    const op = src.startsWith('...', i) ? '...' : src.startsWith('=>', i) ? '=>' : src.startsWith('?.', i) && !/\d/.test(src[i + 2]) ? '?.' : c;
    out.push({ v: op });
    i += op.length;
  }
  return out;
}

const OPEN = { '(': ')', '[': ']', '{': '}', '${': '}' };
function closeOf(t, a) {
  let n = 0;
  for (let k = a; k < t.length; k++) {
    if (t[k].s || t[k].id) continue;
    if (OPEN[t[k].v]) n++; else if (t[k].v === ')' || t[k].v === ']' || t[k].v === '}') { if (--n === 0) return k; }
  }
  return t.length - 1;
}

/** Les noms employés que rien ne déclare dans le fichier, toutes portées confondues. → [{ name, line }] */
function undeclared(src) {
  const t = tokens(src);
  const known = new Set();
  const isId = (k) => !!t[k] && t[k].id && !KEYWORDS.has(t[k].v);
  const bind = (a, b) => { for (let k = a; k <= b; k++) if (isId(k) && !(t[k + 1] && t[k + 1].v === ':') && !(t[k - 1] && (t[k - 1].v === '.' || t[k - 1].v === '?.'))) known.add(t[k].v); };
  for (let k = 0; k < t.length; k++) {
    const v = t[k].v;
    if (t[k].id && (v === 'function' || v === 'class')) { const n = t[k + 1] && t[k + 1].v === '*' ? k + 2 : k + 1; if (isId(n)) known.add(t[n].v); continue; }
    if (t[k].id && (v === 'const' || v === 'let' || v === 'var')) {
      for (let a = k + 1; a < t.length;) {
        const e = OPEN[t[a].v] ? closeOf(t, a) : a;
        bind(a, e);
        let b = e + 1;                                      // sauter la valeur, jusqu'à la virgule du même niveau
        if (t[b] && t[b].v === '=') for (b++; b < t.length && ![',', ';', ')', '}'].includes(t[b].v); b++) if (!t[b].s && !t[b].id && OPEN[t[b].v]) b = closeOf(t, b);
        if (!t[b] || t[b].v !== ',') break;
        a = b + 1;
      }
      continue;
    }
    if (v === '=>' && isId(k - 1)) known.add(t[k - 1].v);
    if (v === '(' && !t[k].s) {
      const e = closeOf(t, k); const after = t[e + 1] && t[e + 1].v; const before = t[k - 1] && t[k - 1].v;
      if (after === '=>' || (after === '{' && !['if', 'while', 'for', 'switch', 'with'].includes(before))) bind(k + 1, e - 1);
    }
  }
  const out = []; const seen = new Set();
  for (let k = 0; k < t.length; k++) {
    const name = t[k].v;
    if (!isId(k) || known.has(name) || name in globalThis || COMMONJS.has(name) || seen.has(name)) continue;
    const p = t[k - 1] && t[k - 1].v; const n = t[k + 1] && t[k + 1].v;
    if (p === '.' || p === '?.' || n === ':' || p === 'typeof' || p === 'break' || p === 'continue') continue;
    if (n === '(' && t[closeOf(t, k + 1) + 1] && t[closeOf(t, k + 1) + 1].v === '{') continue;   // méthode : { nom() {…} }
    seen.add(name);
    out.push({ name, line: src.slice(0, t[k].i).split('\n').length });
  }
  return out;
}

test('le relevé voit un import perdu, une variable effacée, un nom mal écrit ; et rien d autre', () => {
  const ok = "const { a, b: c, ...r } = require('./x'); let d = f(1, 2), e; function f(x, { y = 2 } = {}) { return x + y; }\n"
    + "const g = async (h) => { try { await h.z(a, c, r, d, e); } catch (err) { return `${err.message} ${/q[/]u/.test('non')} oui`; } }; g(k => k?.m); lab: for (const n of [1, 0o7]) { if (n) break lab; }\n"
    + "module.exports = { g, meth(o) { return o; }, cle: 1 }; setTimeout(() => 0, 0); // absent()\n/* absent2() */";
  assert.deepStrictEqual(undeclared(ok), []);
  assert.deepStrictEqual(undeclared("const { a } = require('./x');\nfunction t() { return a() && perdu(1); }"), [{ name: 'perdu', line: 2 }]);
  assert.deepStrictEqual(undeclared('function t() { compte++; return `${autre}`; }').map((u) => u.name), ['compte', 'autre']);
});

const FILES = fs.readdirSync(__dirname).filter((f) => f.endsWith('.js') && !f.endsWith('.test.js'))
  .concat(fs.readdirSync(path.join(__dirname, 'skills')).filter((f) => f.endsWith('.js') && !f.endsWith('.test.js')).map((f) => 'skills/' + f));
test('aucun fichier du bot n emploie un nom que rien ne déclare', () => {
  const bad = FILES.map((f) => ({ f, u: undeclared(fs.readFileSync(path.join(__dirname, f), 'utf8')) })).filter((r) => r.u.length);
  assert.deepStrictEqual(bad.map((r) => r.f + ' : ' + r.u.map((u) => u.name + ' l.' + u.line).join(', ')), []);
});

// 24/12 : une seconde `function ironInSight`, ajoutée 5000 lignes plus haut, et le choix du fer lisait la réponse de l'autre.
test('aucune fonction déclarée deux fois au niveau module : la seconde remplace la première sans un mot', () => {
  const twice = FILES.map((f) => {
    const names = [...fs.readFileSync(path.join(__dirname, f), 'utf8').matchAll(/^(?:async )?function\*? ([\w$]+)/gm)].map((m) => m[1]);
    return f + ' : ' + names.filter((n, i) => names.indexOf(n) !== i).join(', ');
  });
  assert.deepStrictEqual(twice.filter((l) => !l.endsWith(' : ')), []);
});
