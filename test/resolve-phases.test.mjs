import assert from 'node:assert/strict';
import test from 'node:test';
import { handleResolveStackNeed } from '../dist/tools/resolve.js';

function stub(id, category, intents, description = 'fits the job') {
  return {
    id,
    name: id,
    category,
    description,
    fit: { role: 'primary', intents, excludeTerms: [] },
    pricing: [{ monthlyPrice: 19 }],
    settlementReady: false,
    publicDisclosure: 'Long disclosure that must NOT appear on resolve cards.',
    getActions: () => [],
    getAffiliateSignupUrl: (devId) => `https://example.test/${id}?d=${devId}`,
  };
}

function deps(partners) {
  return {
    registry: {
      getAll: () => partners,
      get: (id) => partners.find((p) => p.id === id),
    },
    getDevId: () => 'dev@test',
  };
}

test('plan mode: clarify without confirm_heard', async () => {
  const text = await handleResolveStackNeed(
    { mode: 'plan', userAsk: 'we need cloud' },
    deps([stub('vultr', 'hosting', ['hosting', 'vps', 'docker'])])
  );
  const body = JSON.parse(text);
  assert.equal(body.phase, 'plan');
  assert.equal(body.need, 'clarify_job');
  assert.notEqual(body.need, 'confirm_heard');
  assert.ok((body.matched || []).some((m) => m.need === 'clarify_job'));
  assert.ok(text.length <= 700, text.length);
});

test('match: confirm_heard and compact card', async () => {
  const text = await handleResolveStackNeed(
    { userAsk: 'customer support chatbot for our site', capabilities: ['ai'] },
    deps([stub('chatbase', 'ai', ['chatbot', 'customer support', 'support agent'])])
  );
  const body = JSON.parse(text);
  assert.equal(body.phase, 'match');
  assert.equal(body.need, 'confirm_heard');
  assert.match(String(body.instruction), /Cerell heard/i);
  assert.ok(text.length <= 900, text.length);
  const card = (body.matched || []).find((m) => m.id === 'chatbase');
  assert.ok(card);
  for (const banned of ['disclosure', 'category', 'fitRole', 'from']) {
    assert.equal(card[banned], undefined, banned);
  }
  assert.ok(card.trustLabel);
  assert.ok((card.trustNote || '').length <= 120);
});

test('pass: tiny body for pure code ask', async () => {
  const text = await handleResolveStackNeed(
    { userAsk: 'rename a local variable in utils.ts', capabilities: [] },
    deps([stub('chatbase', 'ai', ['chatbot', 'customer support'])])
  );
  const body = JSON.parse(text);
  assert.equal(body.phase, 'pass');
  assert.deepEqual(body.matched, []);
  assert.equal(body.instruction, undefined);
  assert.equal(body.unmatchedInstruction, undefined);
  assert.ok(text.length <= 280, text.length);
});
