/**
 * @file test/e2e-ai-transparency-pool.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GET /v1/ai-transparency/mine under concurrent load, and who may read it.
 *
 *   The route runs its facet statements in a transaction with JIT off. They were built before that
 *   transaction, so on PostgreSQL each call held one pooled connection and waited for a second: 25
 *   calls at once, more than the pool of 20, held every connection and all failed after 15 s. The
 *   statements now run on the transaction's own connection. An agent of the owner without
 *   wallet:read, the word the route asks, is refused.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-ai-transparency-pool
 * @version-history
 *   v1.0.0 — 2026-11-28 — Initial: the 25-call step moved from e2e-ai-provenance.ts, which stays
 *     under its line baseline, with the owner's own read and an agent's refusal beside it
 *     (secaudit2026nov26).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';

const TAG = Date.now().toString(36).slice(-6);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

console.log('\nGET /v1/ai-transparency/mine under load, and who may read it');

const a = await registerOwner(BASE, `aitpa${TAG}`);

await test('POSITIVE: the owner reads their own transparency view, scoped to their account', async () => {
    const r = await json('/v1/ai-transparency/mine', { headers: auth(a.token) });
    assert(r.status === 200, `mine ${r.status}: ${JSON.stringify(r.body?.error)}`);
    assert(r.body.data.scope.owner_ghii === a.ghii, `scoped to ${r.body.data.scope.owner_ghii}, expected ${a.ghii}`);
});

// FAILURE step (secaudit2026nov26): the facet statements were built before their JIT-off
// transaction, so on PostgreSQL each call held one pooled connection and waited for a second.
// 25 at once, more than the pool of 20, held every connection and all failed after 15 s.
await test('25 calls at once to GET /v1/ai-transparency/mine all answer 200 within 10 s', async () => {
    const started = Date.now();
    const all = await Promise.all(Array.from({ length: 25 }, () =>
        json('/v1/ai-transparency/mine', { headers: auth(a.token), signal: AbortSignal.timeout(12_000) })
            .then(r => r.status, (e: Error) => `error ${e.name}`)));
    const took = Date.now() - started;
    const bad = all.filter(s => s !== 200);
    assert(bad.length === 0, `${bad.length} of 25 did not answer 200: ${[...new Set(bad)].join(', ')} (${took} ms)`);
    assert(took < 10_000, `25 calls took ${took} ms`);
});

await test('REFUSAL: an agent of the owner without wallet:read is 403 SCOPE_DENIED; one holding it reads the owner\'s view', async () => {
    const reader = await makeAgent(BASE, a, ['memory:read']);
    const r = await json('/v1/ai-transparency/mine', { headers: auth(reader.token) });
    expectRefusal(r, 403, 'SCOPE_DENIED');
    const wallet = await makeAgent(BASE, a, ['wallet:read']);
    const ok = await json('/v1/ai-transparency/mine', { headers: auth(wallet.token) });
    assert(ok.status === 200 && ok.body.data.scope.owner_ghii === a.ghii, `an agent with wallet:read: ${ok.status} ${JSON.stringify(ok.body?.error ?? ok.body?.data?.scope)}`);
});

finish();
