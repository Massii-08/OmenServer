'use strict';
/** Onglet Réglages d'un serveur : on n'écrit que ce qui a été changé, sur le bon serveur, et l'écran dit vrai. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { refus } = require('./outils/site.js');
const { ouvrirServeur, differee } = require('./outils/serveur.js');

const PROPS = {
    motd: 'Bienvenue', 'max-players': '20', difficulty: 'hard', gamemode: 'survival', pvp: 'true', hardcore: 'false', 'online-mode': 'true',
    'level-type': 'minecraft\\:flat', 'level-name': 'world',
};
const reglages = (props, plus) => ({ 'GET /api/servers/{}/properties': { properties: props, raw: '' }, ...plus });
const champ = (site, cle) => site.document.querySelectorAll('[data-prop]').find(e => e.dataset.prop === cle);
/** Passe au serveur n° 4 comme depuis la liste, sur l'onglet Réglages. */
async function autreServeur(site) {
    await site.lire('App').navigateTo('server_view', 4);
    await site.horloge.avancer(50);
    site.lire('ServerView').switchTab('settings');
    await site.horloge.avancer(100);
}

for (const [nom, reponse] of [['refusée', () => refus(500, 'Conteneur introuvable')], ['sans réponse', () => new Error('réseau')]]) {
    test(`lecture ${nom} : pas de formulaire rempli avec les réglages d'un autre serveur`, async () => {
        const site = await ouvrirServeur('settings', reglages(PROPS));
        site.api['GET /api/servers/{}/properties'] = reponse();
        await autreServeur(site);
        assert.ok(!champ(site, 'motd'), 'le formulaire est affiché');
        assert.ok(site.id('sv-set-content').querySelectorAll('button').length, 'aucun bouton pour réessayer');
        await site.lire('SvSettings')._save();
        assert.deepEqual(site.ecritures().map(e => e.corps), []);
    });
}

test('lecture refusée : le motif s\'affiche, et « Réessayer » relit', async () => {
    const site = await ouvrirServeur('settings', { 'GET /api/servers/{}/properties': refus(500, 'Conteneur introuvable') });
    assert.match(site.id('sv-set-content').textContent, /Conteneur introuvable/);
    site.api['GET /api/servers/{}/properties'] = { properties: PROPS };
    site.id('sv-set-content').querySelector('button').click();
    await site.horloge.avancer(50);
    assert.equal(champ(site, 'motd').value, 'Bienvenue');
});

test('réponse en retard d\'un autre serveur : ignorée', async () => {
    const lente = differee();
    const site = await ouvrirServeur('settings', { 'GET /api/servers/{}/properties': appel => (appel.url.includes('/3/') ? lente.reponse() : { properties: { motd: 'B' } }) });
    await autreServeur(site);
    lente.rendre({ properties: { motd: 'A' } });
    await site.horloge.avancer(50);
    assert.equal(champ(site, 'motd').value, 'B');
});

test('enregistrer n\'envoie que les réglages changés', async () => {
    const site = await ouvrirServeur('settings', reglages(PROPS));
    champ(site, 'motd').value = 'Salut';
    champ(site, 'pvp').checked = false;
    await site.lire('SvSettings')._save();
    assert.deepEqual(site.ecritures().map(e => e.corps), [{ properties: { motd: 'Salut', pvp: 'false' } }]);
});

test('remettre l\'ancienne valeur après un enregistrement l\'envoie bien', async () => {
    const site = await ouvrirServeur('settings', reglages(PROPS));
    const S = site.lire('SvSettings');
    champ(site, 'motd').value = 'Salut'; await S._save();
    champ(site, 'motd').value = 'Bienvenue'; await S._save();
    assert.deepEqual(site.ecritures().map(e => e.corps.properties), [{ motd: 'Salut' }, { motd: 'Bienvenue' }]);
});

test('réglage absent du fichier : affiché tel que le jeu l\'applique, jamais enregistré à la place de l\'utilisateur', async () => {
    const site = await ouvrirServeur('settings', reglages({ motd: 'x' }));
    assert.equal(champ(site, 'online-mode').checked, true);
    assert.equal(champ(site, 'spawn-monsters').checked, true);
    assert.equal(champ(site, 'hardcore').checked, false);
    assert.equal(champ(site, 'difficulty').value, 'easy');
    champ(site, 'motd').value = 'y';
    await site.lire('SvSettings')._save();
    assert.deepEqual(site.ecritures().map(e => e.corps), [{ properties: { motd: 'y' } }]);
});

test('réglage vide dans le fichier : affiché vide', async () => {
    const site = await ouvrirServeur('settings', reglages({ motd: '' }));
    assert.equal(champ(site, 'motd').value, '');
});

test('type de monde : la valeur du fichier est celle affichée, même hors de la liste', async () => {
    const site = await ouvrirServeur('settings', reglages(PROPS));
    const S = site.lire('SvSettings');
    S.switchSub('map');
    assert.equal(champ(site, 'level-type').value, 'minecraft:flat');
    S._props = { 'level-type': 'terralith' };
    S.switchSub('map');
    assert.equal(champ(site, 'level-type').value, 'terralith');
});

test('l\'interrupteur montre ce qu\'il vaut', async () => {
    const site = await ouvrirServeur('settings', reglages(PROPS));
    const case_ = champ(site, 'hardcore');
    const [piste, bouton] = case_.parentElement.querySelectorAll('span');
    case_.checked = true;
    case_.emettre('change');
    assert.match(bouton.style.transform, /20px/);
    assert.ok(!/20px/.test(piste.style.transform || ''), 'la piste a bougé');
    assert.equal(piste.style.background, 'var(--info)');
});

for (const [nom, route, agir, zone] of [
    ['réglages', 'PUT /api/servers/{}/properties', (S, site) => { champ(site, 'motd').value = 'y'; return S._save(); }, 'sv-set-msg'],
    ['ressources', 'PUT /api/servers/{}/resources', S => { S.switchSub('hosting'); return S._saveResources(); }, 'sv-res-msg'],
]) test(`${nom} : le motif d'un refus s'affiche`, async () => {
    const site = await ouvrirServeur('settings', reglages(PROPS, { [route]: refus(400, 'Mémoire insuffisante') }));
    await agir(site.lire('SvSettings'), site);
    assert.match(site.id(zone).textContent, /Mémoire insuffisante/);
});

test('ressources appliquées : l\'onglet rouvert montre les nouvelles valeurs', async () => {
    const site = await ouvrirServeur('settings', reglages(PROPS));
    const S = site.lire('SvSettings');
    S.switchSub('hosting');
    site.id('sv-ram-slider').value = '4';
    await S._saveResources();
    S.switchSub('server'); S.switchSub('hosting');
    assert.equal(Number(site.id('sv-ram-slider').value), 4);
});

for (const [langue, redemarrage, demarrage, applique] of [
    ['fr', /prochain redémarrage/, /prochain démarrage/, /^Appliqué/], ['en', /next server restart/, /next time the server starts/, /^Applied/],
    ['it', /prossimo riavvio/, /prossimo avvio/, /^Applicato/],
]) test(`mémoire et options Java (${langue}) : l'écran dit quand elles seront prises`, async () => {
    let moment;
    const reponse = () => ({ applies_at: moment, jvm_flags: '' });
    const site = await ouvrirServeur('settings', reglages(PROPS, { 'PUT /api/servers/{}/resources': reponse, 'PUT /api/servers/{}/jvm-flags': reponse }), { langue });
    const S = site.lire('SvSettings');
    for (const [quand, attendu] of [['restart', redemarrage], ['start', demarrage], [null, applique]]) {
        moment = quand;
        S.switchSub('hosting');
        await S._saveResources();
        assert.match(site.id('sv-res-msg').textContent, attendu);
        S.switchSub('jvm');
        await S._saveJvm();
        if (quand) assert.match(site.id('sv-jvm-msg').textContent, attendu);
        else assert.doesNotMatch(site.id('sv-jvm-msg').textContent, /prochain|next|prossimo/);
    }
});

test('démarré avec les anciens réglages : l\'avertissement s\'affiche', async () => {
    for (const lancer of [s => s.lire('ServerView').action('restart'), s => s.lire('GameServer').startServer(3), s => s.lire('GameServer').restartServer(3)]) {
        const avertissement = { status: 'running', warning: 'Démarré avec ses anciens réglages' };
        const site = await ouvrirServeur('settings', reglages(PROPS, { 'POST /api/servers/{}/restart': avertissement, 'POST /api/servers/{}/start': avertissement }));
        await lancer(site);
        assert.match(site.document.body.textContent, /anciens réglages/);
    }
});

test('la fin de la lecture des réglages n\'efface pas ce qu\'on règle déjà dans « Hébergement »', async () => {
    const lente = differee();
    const site = await ouvrirServeur('settings', { 'GET /api/servers/{}/properties': lente.reponse });
    site.lire('SvSettings').switchSub('hosting');
    site.id('sv-ram-slider').value = '8';
    lente.rendre({ properties: PROPS });
    await site.horloge.avancer(50);
    assert.equal(Number(site.id('sv-ram-slider').value), 8);
});
