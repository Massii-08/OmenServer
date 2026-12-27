'use strict';
/** Deux clés du même nom dans un objet : la seconde écrase la première, sans aucune erreur. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { RACINE, lire } = require('./outils/site.js');

// paper_module.js : `_alertsCard` en double, corrigé dans la PR 29. À retirer d'ici une fois celle-ci fusionnée.
const EXCLUS = ['paper_module.js'];

const lancer = (options, codes) => spawnSync(process.execPath, [...options, path.join(__dirname, 'outils', 'doublons.js')],
    { input: JSON.stringify(codes), encoding: 'utf8', maxBuffer: 1 << 26 });

function analyser(codes) {
    const r = lancer(['--expose-internals'], codes);
    assert.equal(r.status, 0, `L'analyse n'a pas pu se faire : ${r.stderr || r.error}`);
    return JSON.parse(r.stdout);
}

test('aucun nom en double dans frontend/js', () => {
    const fichiers = fs.readdirSync(path.join(RACINE, 'js')).filter(f => f.endsWith('.js') && !EXCLUS.includes(f));
    const { objets, doublons } = analyser(Object.fromEntries(fichiers.map(f => [f, lire(`js/${f}`)])));
    assert.ok(fichiers.length > 10 && objets > 100, `presque rien n'a été lu : ${fichiers.length} fichiers, ${objets} objets`);
    assert.deepEqual(doublons, []);
});

for (const [nom, code, attendu] of [
    ['clé d\'objet', 'const o = {\n a: 1,\n "a"() {},\n};', '« a » ligne 2 écrasé par la ligne 3'],
    ['objet dans un objet', 'f({ x: { b: 1, c: 2, b: 3 } });', '« b » ligne 1 écrasé par la ligne 1'],
    ['méthode de classe', 'class C {\n m() {}\n m() {}\n}', '« m » ligne 2 écrasé par la ligne 3'],
    ['fonction', 'function f() {}\nfunction f() {}', '« f » ligne 1 écrasé par la ligne 2'],
    ['deux « get »', 'const o = { get a() { return 1; },\n get a() { return 2; } };', '« a » ligne 1 écrasé par la ligne 2'],
    ['« get » et valeur', 'const o = { get a() { return 1; },\n a: 2 };', '« a » ligne 1 écrasé par la ligne 2'],
]) test(`doublon vu : ${nom}`, () => assert.deepEqual(analyser({ essai: code }).doublons, [`essai : ${attendu}`]));

test('acceptés : couple get/set, clés calculées, méthode statique et normale, même nom dans deux objets', () => {
    const code = `const k = 'a', o = { get a() { return 1; }, set a(v) {}, [k]: 1, [k]: 2, ...{ a: 3 } }, p = { a: 1 };
        class C { m() {} static m() {} }
        function f() {} { function f() {} }`;
    assert.deepEqual(analyser({ essai: code }).doublons, []);
});

test('analyseur absent : l\'analyse échoue en le disant', () => {
    const r = lancer([], {}); // sans --expose-internals, acorn est introuvable
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Analyseur acorn introuvable dans Node v/);
});
