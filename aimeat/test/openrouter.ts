/**
 * @file openrouter.ts
 * @description E2E tests for the /v1/openrouter routes: the removed settings, models and test routes
 *   answer 410 GONE and write nothing, auth enforcement (401 without token), and validation errors on
 *   /complete.
 * @version-history
 *   2026-12-25 -- The settings, models and test routes are asserted gone; the 3.x branches are gone.
 *     After each refused completion the owner's usage counts no AI call.
 *   2026-11-15 -- Audit M011 (live half): the owner's own agent is refused POST /v1/openrouter/complete.
 *   v1.3.1 -- 2026-10-13 -- On 4.0.0 GET /v1/ai/settings serves stt_max_mb too, the other limit the
 *     legacy settings route served.
 *   v1.3.0 -- 2026-10-12 -- The subject is the settings, models and test routes, which node 4.0.0
 *     removes, so each test asks the node its release (the 4.0.0 sweep): on 3.x the same assertions,
 *     on 4.0.0 410 GONE with Deprecation, the successor Link and X-AIMEAT-Removed-In, and for a write
 *     neither legacy record written. The two ?modality= tests had passed on 4.0.0 only because a 410
 *     is neither 404 nor 422; they assert the 410 exactly. The node limits on 4.0.0 are read from
 *     GET /v1/ai/settings. The /complete tests are unchanged: that route is not removed.
 *   v1.2.0 — 2026-10-02 — A key-only save names no model; a chosen free router stays; '' clears.
 *   v1.1.0 — 2026-08-01 — Phase 5: speech-to-text settings (sttModel/sttLanguage round-trip, empty
 *     clears rather than falling back), the node limits served with the settings, and the
 *     ?modality= parameter on the model listing.
 *   v1.0.0 — 2026-03-20 — Initial implementation
 */

// Run: cd aimeat && pnpm exec tsx test/openrouter.ts
// Requires: server running on port 40251 with AIMEAT_ENCRYPTION_KEY set

import { registerOwner, ownerSignIn } from './helpers/owner-login.js';
import { connectAgentByDevice } from './helpers/agent-device.js';
import { AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN } from '../src/config-ai-models.js';
import { assert, BASE, finish, json, test } from './helpers/harness.js';

// ─── The settings, models and test routes are removed (AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN) ───
// Each answers 410 GONE naming /v1/ai/providers, and a write writes nothing.

function assertGone(r: { status: number; body: any; headers: Headers }, what: string) {
  assert(r.status === 410 && r.body?.error?.code === 'GONE', `${what}: expected 410 GONE, got ${r.status} ${JSON.stringify(r.body?.error)}`);
  assert(r.headers.get('deprecation') === 'true', `${what}: Deprecation ${r.headers.get('deprecation')}`);
  assert((r.headers.get('link') ?? '').includes('</v1/ai/providers>; rel="successor-version"'), `${what}: successor Link ${r.headers.get('link')}`);
  assert(r.headers.get('x-aimeat-removed-in') === AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN, `${what}: X-AIMEAT-Removed-In ${r.headers.get('x-aimeat-removed-in')}`);
}

/** After a refused write: neither legacy record exists. */
async function assertNothingWritten(what: string) {
  for (const key of ['openrouter.settings', 'openrouter.apikey']) {
    const r = await json(`/v1/memory/${key}`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(r.status === 404, `${what}: nothing was written, but ${key} answered ${r.status} ${JSON.stringify(r.body?.data ?? r.body?.error)}`);
  }
}

/** After a refused completion: the owner's usage table holds no AI call. */
async function assertNoAiCall(what: string) {
  const r = await json('/v1/ai/usage', { headers: { Authorization: `Bearer ${ownerToken}` } });
  assert(r.status === 200 && r.body.data?.total_calls === 0, `${what}: the usage table counts no call, got ${r.status} ${JSON.stringify(r.body?.data ?? r.body?.error).slice(0, 200)}`);
}

/** One call on a removed route: the route answers 410 GONE, and nothing was written. */
async function goneAndUnwritten(path: string, method: string, body?: unknown) {
  const r = await json(path, {
    method, headers: { Authorization: `Bearer ${ownerToken}` }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  assertGone(r, `${method} ${path}`);
  await assertNothingWritten(`${method} ${path}`);
}

// ─── State ───
let ownerToken = '';
let ownerPrivKey = '';
const ownerName = `ortest${Date.now()}`;

// Track whether encryption is available

console.log('\n=== OpenRouter Settings E2E Tests ===\n');

// ─── Setup: Register owner ───
console.log('Setup — Register owner');

await test('Register test owner', async () => {
  const owner = await registerOwner(BASE, ownerName);
  ownerPrivKey = owner.privateKey;
  assert(typeof ownerPrivKey === 'string' && ownerPrivKey.length > 0, 'got owner private key');
});

await test('Owner auth — sign + token', async () => {
  const { body } = await ownerSignIn(BASE, ownerName);
  assert(body.ok === true, `token ok: ${JSON.stringify(body.error)}`);
  ownerToken = body.data?.token;
  assert(typeof ownerToken === 'string', 'got owner token');
});

// ─── Phase 1: Auth enforcement ───
console.log('\nPhase 1 — Auth enforcement (401 without token)');

await test('PUT /v1/openrouter/settings without auth → 401', async () => {
  const { status } = await json('/v1/openrouter/settings', {
    method: 'PUT',
    body: JSON.stringify({ apiKey: 'sk-test', model: 'openai/gpt-4o' }),
  });
  assert(status === 401, `expected 401, got ${status}`);
});

await test('GET /v1/openrouter/settings without auth → 401', async () => {
  const { status } = await json('/v1/openrouter/settings');
  assert(status === 401, `expected 401, got ${status}`);
});

await test('DELETE /v1/openrouter/settings without auth → 401', async () => {
  const { status } = await json('/v1/openrouter/settings', { method: 'DELETE' });
  assert(status === 401, `expected 401, got ${status}`);
});

await test('GET /v1/openrouter/models without auth → 401', async () => {
  const { status } = await json('/v1/openrouter/models');
  assert(status === 401, `expected 401, got ${status}`);
});

await test('POST /v1/openrouter/test without auth → 401', async () => {
  const { status } = await json('/v1/openrouter/test', {
    method: 'POST',
    body: JSON.stringify({}),
  });
  assert(status === 401, `expected 401, got ${status}`);
});

await test('POST /v1/openrouter/complete without auth → 401', async () => {
  const { status } = await json('/v1/openrouter/complete', {
    method: 'POST',
    body: JSON.stringify({ projectId: 'p1', prompt: 'hello' }),
  });
  assert(status === 401, `expected 401, got ${status}`);
  await assertNoAiCall('a completion without auth');
});

// ─── Phase 2: Settings CRUD ───
console.log('\nPhase 2 — Settings CRUD');

await test('PUT /v1/openrouter/settings — a key on its own, and a model on its own: 410 GONE, nothing written', async () => {
  await goneAndUnwritten('/v1/openrouter/settings', 'PUT', { apiKey: 'sk-or-test-key-only' });
  await goneAndUnwritten('/v1/openrouter/settings', 'PUT', { model: 'openrouter/free' });
});

await test('PUT /v1/openrouter/settings — API key and preferences: 410 GONE, nothing written', async () => {
  await goneAndUnwritten('/v1/openrouter/settings', 'PUT', { apiKey: 'sk-or-test-key-abc123', model: 'openai/gpt-4o-mini', autoRetry: true, maxRetries: 5 });
});

await test('GET /v1/openrouter/settings after the refused save: 410 GONE', async () => {
  await goneAndUnwritten('/v1/openrouter/settings', 'GET');
});

await test('GET /v1/openrouter/settings — no key and no encrypted field in the 410 answer', async () => {
  const { status, body, headers } = await json('/v1/openrouter/settings', {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assertGone({ status, body, headers }, 'GET /v1/openrouter/settings');
  const serialized = JSON.stringify(body);
  assert(!serialized.includes('"encrypted"') && !serialized.includes('sk-or-test-key-abc123'), `the 410 answer carries no key: ${serialized.slice(0, 200)}`);
});

await test('PUT /v1/openrouter/settings — preferences only (no apiKey): 410 GONE, nothing written', async () => {
  await goneAndUnwritten('/v1/openrouter/settings', 'PUT', { model: 'anthropic/claude-3-haiku', maxRetries: 2 });
});

await test('GET /v1/openrouter/settings after the refused preferences: 410 GONE', async () => {
  await goneAndUnwritten('/v1/openrouter/settings', 'GET');
});

await test('PUT /v1/openrouter/settings — visionModel: 410 GONE, nothing written', async () => {
  await goneAndUnwritten('/v1/openrouter/settings', 'PUT', { visionModel: 'qwen/qwen-2.5-vl-72b-instruct' });
});

await test('DELETE /v1/openrouter/settings: 410 GONE', async () => {
  await goneAndUnwritten('/v1/openrouter/settings', 'DELETE');
});

await test('GET /v1/openrouter/settings after the refused delete: 410 GONE', async () => {
  await goneAndUnwritten('/v1/openrouter/settings', 'GET');
});

// ─── Phase 3: /complete validation ───
console.log('\nPhase 3 — /complete validation');

await test('POST /v1/openrouter/complete without projectId → 400', async () => {
  const { status, body } = await json('/v1/openrouter/complete', {
    method: 'POST',
    headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ prompt: 'hello world' }),
  });
  // If encryption not configured, expect 503; otherwise 400
  assert(
    status === 400 || status === 503,
    `expected 400 or 503, got ${status}: ${JSON.stringify(body)}`
  );
  if (status === 400) {
    assert(body.error?.code === 'INVALID_BODY', `error code: ${body.error?.code}`);
  }
  await assertNoAiCall('a completion without projectId');
});

await test('POST /v1/openrouter/complete without prompt → 400', async () => {
  const { status, body } = await json('/v1/openrouter/complete', {
    method: 'POST',
    headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ projectId: 'test-project-id' }),
  });
  assert(
    status === 400 || status === 503,
    `expected 400 or 503, got ${status}: ${JSON.stringify(body)}`
  );
  if (status === 400) {
    assert(body.error?.code === 'INVALID_BODY', `error code: ${body.error?.code}`);
  }
  await assertNoAiCall('a completion without prompt');
});

await test('POST /v1/openrouter/complete with non-existent project → 404', async () => {
  const { status, body } = await json('/v1/openrouter/complete', {
    method: 'POST',
    headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ projectId: 'nonexistent-project-xyz', prompt: 'hello world' }),
  });
  assert(status === 404, `expected 404, got ${status}: ${JSON.stringify(body)}`);
  assert(body.error?.code === 'NOT_FOUND', `error code: ${body.error?.code}`);
  await assertNoAiCall('a completion for a project that does not exist');
});

await test('POST /v1/openrouter/complete with the owner\'s own agent token → 403 (owner role only)', async () => {
  // The same request the owner gets a 404 for: an agent that passed the role gate would get that 404 too.
  const agent = await connectAgentByDevice(BASE, { owner: ownerName, ownerToken, name: 'or-agent', scopes: ['*'] });
  const { status, body } = await json('/v1/openrouter/complete', {
    method: 'POST',
    headers: { Authorization: `Bearer ${agent.token}` },
    body: JSON.stringify({ projectId: 'nonexistent-project-xyz', prompt: 'hello world' }),
  });
  assert(status === 403 && body.error?.code === 'ACCESS_DENIED', `expected 403 ACCESS_DENIED, got ${status} ${body.error?.code}`);
});

// ─── Phase 5: Speech-to-text settings ───
console.log('\nPhase 5 — Speech-to-text settings');

await test('PUT settings — sttModel + sttLanguage: 410 GONE, nothing written', async () => {
  await goneAndUnwritten('/v1/openrouter/settings', 'PUT', { sttModel: 'openai/whisper-large-v3', sttLanguage: 'fi' });
});

await test('PUT settings — an empty sttModel: 410 GONE, nothing written', async () => {
  await goneAndUnwritten('/v1/openrouter/settings', 'PUT', { sttModel: '' });
});

await test('GET settings — 410 GONE; GET /v1/ai/settings serves the node limits (voice length, upload size)', async () => {
  await goneAndUnwritten('/v1/openrouter/settings', 'GET');
  const { status, body } = await json('/v1/ai/settings', { headers: { Authorization: `Bearer ${ownerToken}` } });
  assert(status === 200, `GET /v1/ai/settings: ${status} ${JSON.stringify(body?.error)}`);
  const v = body.data?.limits?.voice_msg_max_seconds;
  assert(typeof v === 'number' && v > 0, `voice_msg_max_seconds on GET /v1/ai/settings: ${JSON.stringify(body.data?.limits)}`);
  const mb = body.data?.limits?.stt_max_mb;
  assert(typeof mb === 'number' && mb > 0, `stt_max_mb on GET /v1/ai/settings: ${JSON.stringify(body.data?.limits)}`);
});

await test('GET /v1/openrouter/models?modality=transcription: 410 GONE', async () => {
  const { status, body, headers } = await json('/v1/openrouter/models?modality=transcription', {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assertGone({ status, body, headers }, 'GET /v1/openrouter/models');
});

await test('GET /v1/openrouter/models?modality=bogus: 410 GONE', async () => {
  const { status, body, headers } = await json('/v1/openrouter/models?modality=bogus', {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assertGone({ status, body, headers }, 'GET /v1/openrouter/models');
});

// ─── Cleanup ───
console.log('\nCleanup');

await test('Cascade delete owner', async () => {
  const { status } = await json(`/v1/owners/${ownerName}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert(status === 200 || status === 204, `status ${status}`);
});

// ─── Summary ───
finish();
