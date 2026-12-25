/**
 * @file e2e-ai-transcribe.ts
 * @description E2E for POST /v1/ai/transcribe — the speech-to-text endpoint. Covers the gates that
 *   must hold regardless of any provider: authentication, the ownership boundary on `storage_key`,
 *   the "no model chosen" refusal, size limits, and the daily budget.
 *
 *   WHAT THIS DOES NOT COVER: a successful transcription. CI has no provider key, so every call that
 *   would reach OpenRouter stops at NO_API_KEY. A real transcription is verified by hand with a key
 *   before the feature is called done — stated here rather than left for someone to assume.
 * @version-history
 *   2026-12-25 -- Rule 2b: a call refused for the budget is not on the usage meter.
 *   2026-11-15 -- M069 oversized half: exactly 400 AUDIO_TOO_LARGE, now that the route is parsed at
 *     the large body limit (it was 413 from express before that change).
 *   2026-11-15 -- Audit M069 (budget half), L019: the budget test no longer skips its 402 proof on a
 *     503, and NO_STT_MODEL is pinned with a key and a text model in place. The oversized-audio half
 *     stays loose: the JSON body limit answers 413 before the route's own guard (reported).
 *   v1.1.0 -- 2026-10-12 -- The budget test sets its transcription model and key on a provider of the
 *     owner's own (PUT /v1/ai/providers/:id, its key, PUT /v1/ai/routing) instead of PUT
 *     /v1/openrouter/settings, which node 4.0.0 removes (the 4.0.0 sweep). The budget itself stays on
 *     POST /v1/ai/settings.
 *   v1.0.0 — 2026-08-01 — Initial version.
 */
// 2026-08-16 (August 2026 test-quality audit, e2e-ai-transcribe:96): every call here was an owner
// session, so gateOwnerOrAiUseAgent — the word that stops an agent from spending the owner's provider
// budget — was never executed on THIS route; the same gate is exercised elsewhere only on
// /v1/ai/complete. Phase 1 now drives both halves: an agent without ai:use is refused 403 with the
// word named, and one with it is past the gate and gets a work-level answer instead. Measured with
// the transcribe gate deleted (src/routes/ai.ts:194): the scopeless agent walks through it.

// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/e2e-ai-transcribe.ts

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { registerOwner } from './helpers/owner-login.js';

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`  ✅ ${name}`); }
  catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

async function json(path: string, opts: RequestInit = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...opts.headers },
  });
  const ct = res.headers.get('content-type') ?? '';
  const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
  return { status: res.status, body };
}

async function signMsg(privateKeyB64: string, message: string): Promise<string> {
  const sig = await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privateKeyB64, 'base64'));
  return Buffer.from(sig).toString('base64');
}

/** Register an owner and return { name, token }. */
async function makeOwner(prefix: string) {
  const name = `${prefix}${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const owner = await registerOwner(BASE, name);
  return { name, token: owner.token };
}

console.log('\n=== AI Transcription E2E Tests ===\n');

console.log('Setup — two owners');
const alice = await makeOwner('sttalice');
const mallory = await makeOwner('sttmallory');
console.log(`  (alice=${alice.name}, mallory=${mallory.name})`);

// Alice uploads an audio file so there is a real storage key to point at. The bytes are not valid
// audio; nothing in these tests reaches a decoder, and every path that would is gated first.
const AUDIO_KEY = 'stt-test/clip.webm';
await test('Setup — alice stores an audio file', async () => {
  const { status, body } = await json('/v1/storage', {
    method: 'POST',
    headers: { Authorization: `Bearer ${alice.token}` },
    body: JSON.stringify({
      key: AUDIO_KEY,
      mime_type: 'audio/webm',
      visibility: 'private',
      data: Buffer.from('not-really-audio').toString('base64'),
    }),
  });
  assert(status === 200 || status === 201, `store: ${status} ${JSON.stringify(body)}`);
});

console.log('\nPhase 1 — Gate');

await test('POST /v1/ai/transcribe without auth → 401', async () => {
  const { status } = await json('/v1/ai/transcribe', {
    method: 'POST',
    body: JSON.stringify({ storage_key: AUDIO_KEY }),
  });
  assert(status === 401, `expected 401, got ${status}`);
});

// 401 is the door; the gate that matters on this route is gateOwnerOrAiUseAgent, because a
// transcription spends the OWNER's provider key against their daily budget. Every call in this file
// was an owner session, and no other suite touches transcribe with a non-owner principal — the same
// gate is only ever exercised on /v1/ai/complete.
await test('An agent WITHOUT ai:use is refused → 403 naming the word', async () => {
  const reg = await json('/v1/agents', {
    method: 'POST', headers: { Authorization: `Bearer ${alice.token}` },
    body: JSON.stringify({ name: 'sttnarrow', owner: alice.name, capabilities: ['memory'], scopes: ['memory:read'] }),
  });
  assert(reg.status === 201, `create agent: ${reg.status} ${JSON.stringify(reg.body)}`);
  const gaii = reg.body.data.agent.gaii as string;
  const ts = new Date().toISOString();
  const tok = await json('/v1/auth/token', {
    method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature: await signMsg(reg.body.data.private_key, gaii + ts) }),
  });
  assert(tok.body.ok === true, `agent token: ${JSON.stringify(tok.body.error)}`);

  const r = await json('/v1/ai/transcribe', {
    method: 'POST', headers: { Authorization: `Bearer ${tok.body.data.token}` },
    body: JSON.stringify({ storage_key: AUDIO_KEY }),
  });
  assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body.error)}`);
  assert(JSON.stringify(r.body.error ?? '').includes('ai:use'), `the refusal must name the word: ${JSON.stringify(r.body.error)}`);
});

await test('An agent WITH ai:use passes the gate and meets the same refusal an owner gets', async () => {
  const reg = await json('/v1/agents', {
    method: 'POST', headers: { Authorization: `Bearer ${alice.token}` },
    body: JSON.stringify({ name: 'sttwide', owner: alice.name, capabilities: ['memory'], scopes: ['memory:read', 'ai:use'] }),
  });
  assert(reg.status === 201, `create agent: ${reg.status} ${JSON.stringify(reg.body)}`);
  const gaii = reg.body.data.agent.gaii as string;
  const ts = new Date().toISOString();
  const tok = await json('/v1/auth/token', {
    method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature: await signMsg(reg.body.data.private_key, gaii + ts) }),
  });
  assert(tok.body.ok === true, `agent token: ${JSON.stringify(tok.body.error)}`);

  const r = await json('/v1/ai/transcribe', {
    method: 'POST', headers: { Authorization: `Bearer ${tok.body.data.token}` },
    body: JSON.stringify({ storage_key: AUDIO_KEY }),
  });
  assert(r.status !== 403, `an ai:use agent must be past the gate, got 403: ${JSON.stringify(r.body.error)}`);
  // Past the gate the route answers about the WORK, not about permission. Here that is a 404: the
  // storage lookup is keyed to the calling principal, and the fixture was stored by the owner, so
  // the agent has no such file of its own. 400/402/502 are the other work-level answers.
  assert([400, 402, 404, 502].includes(r.status),
    `expected a work-level refusal rather than a permission one, got ${r.status}: ${JSON.stringify(r.body.error)}`);
  assert(!JSON.stringify(r.body.error ?? '').includes('ai:use'), `and not the scope refusal: ${JSON.stringify(r.body.error)}`);
});

await test('No audio source → 400 INVALID_BODY', async () => {
  const { status, body } = await json('/v1/ai/transcribe', {
    method: 'POST',
    headers: { Authorization: `Bearer ${alice.token}` },
    body: JSON.stringify({}),
  });
  assert(status === 400, `expected 400, got ${status}: ${JSON.stringify(body)}`);
  assert(body.error?.code === 'INVALID_BODY', `code: ${body.error?.code}`);
});

console.log('\nPhase 2 — Ownership boundary');

await test('Unknown storage key → 404', async () => {
  const { status, body } = await json('/v1/ai/transcribe', {
    method: 'POST',
    headers: { Authorization: `Bearer ${alice.token}` },
    body: JSON.stringify({ storage_key: 'stt-test/does-not-exist.webm' }),
  });
  assert(status === 404, `expected 404, got ${status}: ${JSON.stringify(body)}`);
});

await test("Another owner's storage key → 404, not 403 (existence is not disclosed)", async () => {
  const { status, body } = await json('/v1/ai/transcribe', {
    method: 'POST',
    headers: { Authorization: `Bearer ${mallory.token}` },
    body: JSON.stringify({ storage_key: AUDIO_KEY }),
  });
  assert(status === 404, `expected 404, got ${status}: ${JSON.stringify(body)}`);
  assert(!JSON.stringify(body).includes(alice.name), 'response must not name the other owner');
});

console.log('\nPhase 3 — Model + size + budget');

await test('No sttModel configured → 400 NO_STT_MODEL (never falls back to the text model)', async () => {
  // A provider of the owner's own with a key and a TEXT model, but no transcription model: a missing
  // key cannot be the refusal, and a fallback to the text model would have one to use.
  const prov = await json('/v1/ai/providers/stt-own', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${alice.token}` },
    body: JSON.stringify({ title: 'My OpenRouter', type: 'openrouter', auth: { type: 'key' }, capabilities: { text: { enabled: true, model: 'openai/gpt-4o-mini', pool: true } } }),
  });
  assert(prov.status === 200, `provider PUT: ${prov.status} ${JSON.stringify(prov.body)}`);
  const key = await json('/v1/ai/providers/stt-own/key', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${alice.token}` },
    body: JSON.stringify({ api_key: 'sk-or-v1-fake-for-test' }),
  });
  assert(key.status === 200, `key PUT: ${key.status} ${JSON.stringify(key.body)}`);
  const { status, body } = await json('/v1/ai/transcribe', {
    method: 'POST',
    headers: { Authorization: `Bearer ${alice.token}` },
    body: JSON.stringify({ storage_key: AUDIO_KEY }),
  });
  assert(status === 400 && body.error?.code === 'NO_STT_MODEL', `expected 400 NO_STT_MODEL, got ${status} ${body.error?.code}`);
});

await test('Oversized inline audio → 400 AUDIO_TOO_LARGE (before any provider call)', async () => {
  // 8.1 MB of base64 — over the inline ceiling, well under the storage quota, so this can only be
  // the inline guard talking.
  const huge = 'A'.repeat(8_100_000);
  const { status, body } = await json('/v1/ai/transcribe', {
    method: 'POST',
    headers: { Authorization: `Bearer ${alice.token}` },
    body: JSON.stringify({ audio_base64: huge, mime: 'audio/webm' }),
  });
  // Audit M069: the route's own guard answers, with its storage advice. The 5 MB JSON body limit
  // answered 413 QUOTA_EXCEEDED first until /v1/ai/transcribe joined the large-body list (server.ts).
  assert(status === 400 && body.error?.code === 'AUDIO_TOO_LARGE', `expected 400 AUDIO_TOO_LARGE, got ${status} ${body.error?.code}`);
});

await test('Daily budget spent → 402, and the budget check precedes the provider', async () => {
  // A transcription model and a key on a provider of the owner's own (PUT /v1/ai/providers/:id and
  // its key). A test call would go to OpenRouter itself, so the owner's routing rule lets the node
  // pick the untested provider (onlyTested false).
  const prov = await json('/v1/ai/providers/stt-own', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${alice.token}` },
    body: JSON.stringify({ title: 'My OpenRouter', type: 'openrouter', auth: { type: 'key' }, capabilities: { transcription: { enabled: true, model: 'openai/whisper-large-v3', pool: true } } }),
  });
  assert(prov.status === 200, `provider PUT: ${prov.status} ${JSON.stringify(prov.body)}`);
  const put = await json('/v1/ai/providers/stt-own/key', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${alice.token}` },
    body: JSON.stringify({ api_key: 'sk-or-v1-fake-for-test' }),
  });
  // The test env sets AIMEAT_ENCRYPTION_KEY, so a 503 here is a fault, not a reason to skip the 402 proof.
  assert(put.status === 200, `settings PUT: ${put.status} ${JSON.stringify(put.body)}`);
  const routed = await json('/v1/ai/routing', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${alice.token}` },
    body: JSON.stringify({ routing: { defaults: { transcription: ['stt-own'] }, rules: { onlyTested: false } } }),
  });
  assert(routed.status === 200, `routing PUT: ${routed.status} ${JSON.stringify(routed.body)}`);

  const budget = await json('/v1/ai/settings', {
    method: 'POST',
    headers: { Authorization: `Bearer ${alice.token}` },
    body: JSON.stringify({ daily_budget_usd: 0 }),
  });
  assert(budget.status === 200, `budget POST: ${budget.status}`);

  const { status, body } = await json('/v1/ai/transcribe', {
    method: 'POST',
    headers: { Authorization: `Bearer ${alice.token}` },
    body: JSON.stringify({ storage_key: AUDIO_KEY }),
  });
  assert(status === 402, `expected 402, got ${status}: ${JSON.stringify(body)}`);
  assert(body.error?.code === 'QUOTA_EXHAUSTED', `code: ${body.error?.code}`);
  const usage = await json('/v1/ai/usage', { headers: { Authorization: `Bearer ${alice.token}` } });
  assert(usage.body.data?.total_calls === 0 && usage.body.data.spent_today_usd === 0, `a refused call is on the meter: ${JSON.stringify(usage.body.data)}`);
});

console.log('\nCleanup');

for (const owner of [alice, mallory]) {
  await test(`Cascade delete ${owner.name}`, async () => {
    const { status } = await json(`/v1/owners/${owner.name}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    assert(status === 200 || status === 204, `status ${status}`);
  });
}

console.log(`\n${'─'.repeat(40)}`);
console.log(`AI Transcription E2E: ${passed} passed, ${failed} failed out of ${passed + failed}`);
console.log('NOTE: a SUCCESSFUL transcription is not covered — CI has no provider key. Verify by hand.');
if (failed > 0) process.exit(1);
