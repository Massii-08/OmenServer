'use strict';
// Aucun appel réel : SDK Anthropic factice.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { anthropicClient } = require('./llm');
const { think } = require('./brain');

const MODEL = 'claude-haiku-5-5';
function fakeSdk(resp) {
  const calls = [];
  return { calls, messages: { create: async (req) => { calls.push(req); return resp; } } };
}
const ok = (t) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: t }] });

test('index.js : le modèle Anthropic par défaut est Haiku 5.5 (identifiant sans date)', () => {
  const src = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
  assert.match(src, /anthropic: 'claude-haiku-5-5' \}/);
});

test('Haiku 5.5 : réflexion coupée (sinon elle mange max_tokens), aucun paramètre refusé', async () => {
  const sdk = fakeSdk(ok('{"reply":"yo","action":null,"args":{}}'));
  const d = await think(anthropicClient({ sdk }), { state: {}, message: 'salut', model: MODEL });
  assert.strictEqual(d.reply, 'yo');
  const req = sdk.calls[0];
  assert.deepStrictEqual(req.thinking, { type: 'disabled' });
  assert.strictEqual(req.max_tokens, 400);
  for (const k of ['temperature', 'top_p', 'top_k']) assert.ok(!(k in req), k);
  assert.strictEqual(req.messages[req.messages.length - 1].role, 'user', 'pas de préremplissage assistant');
});

test('autre modèle (--model) : requête transmise telle quelle, `disabled` serait refusé par ceux qui réfléchissent toujours', async () => {
  for (const model of ['claude-haiku-4-5-20251001', 'claude-opus-5-6']) {
    const sdk = fakeSdk(ok('{}'));
    await anthropicClient({ sdk }).messages.create({ model, max_tokens: 10, messages: [] });
    assert.ok(!('thinking' in sdk.calls[0]), model);
  }
});

test('réponse SANS texte (max_tokens, refusal) → erreur qui dit pourquoi, pas « Unexpected end of JSON input »', async () => {
  for (const stop of ['max_tokens', 'refusal']) {
    const sdk = fakeSdk({ stop_reason: stop, content: [] });
    await assert.rejects(think(anthropicClient({ sdk }), { state: {}, message: 'x', model: MODEL }), new RegExp('llm_no_text:' + stop));
  }
});
