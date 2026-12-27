'use strict';
/** Écran Diagnostic : le résultat d'une action lancée sur un PC revient à l'utilisateur. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ouvrir } = require('./outils/site.js');

/** Ouvre l'onglet, connecte le PC « tour » et affiche une action sans risque. */
async function connecter() {
    const site = ouvrir({ api: { 'GET /api/sysdoc/me': { username: 'essai', is_admin: true } } });
    await site.lire('App').navigateTo('sysdoc');
    await site.horloge.avancer(200);
    const prise = site.prises.at(-1);
    prise.readyState = 1; prise.onopen();
    const dire = m => prise.onmessage({ data: JSON.stringify(m) });
    dire({ type: 'machines_update', data: { machines: ['tour'] } });
    dire({ type: 'agent_state', machine: 'tour', data: { monitoring: true } });
    dire({ type: 'actions_catalog', machine: 'tour', data: { actions: [{ id: 'vider_cache', tier: 'safe', title: 'Vider le cache', description: 'd' }] } });
    return { site, prise, dire, bouton: () => site.document.querySelector('button[data-action-id="vider_cache"]') };
}

for (const [statut, attendu] of [['success', 'ok'], ['error', 'err']]) {
    test(`action ${statut} : message affiché et bouton rendu`, async () => {
        const { site, prise, dire, bouton } = await connecter();
        bouton().click();
        assert.equal(bouton().disabled, true);
        assert.equal(JSON.parse(prise.envois.at(-1)).command, 'RUN_ACTION');
        dire({ type: 'action_result', machine: 'tour', data: { action_id: 'vider_cache' }, result: { status: statut, message: 'fin de la purge' } });
        assert.ok(site.toasts().some(t => t.includes('fin de la purge')), 'notification');
        const zone = site.document.querySelector('.kit-action-result');
        assert.ok(zone.className.includes(attendu), zone.className);
        assert.ok(zone.textContent.includes('fin de la purge'));
        assert.equal(bouton().disabled, false, 'le bouton est de nouveau utilisable');
    });
}
