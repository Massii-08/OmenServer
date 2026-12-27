'use strict';
/** Éteindre ou redémarrer l'Omen : la durée annoncée est la vraie (des minutes, pas 15 secondes). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ouvrir } = require('./outils/site.js');

for (const [langue, duree] of [['fr', /plus de 10 minutes/], ['en', /more than 10 minutes/], ['it', /più di 10 minuti/]]) {
    test(`${langue} : la question prévient que cela peut durer`, async () => {
        for (const action of ['reboot', 'shutdown']) {
            const site = ouvrir({ langue, dialogues: { confirm: () => false } });
            await site.lire('Monitoring').omenPowerAction(action);
            assert.match(site.dialogues.messages[0], duree, action);
            assert.deepEqual(site.ecritures(), []);
        }
    });
}
