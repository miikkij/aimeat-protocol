/**
 * @file test/e2e-shell.ts
 * @description GET /v1/shell: the header's reads in one answer (src/routes/shell/shell.ts).
 *
 *   What it proves: each part is the answer of its own route, except for the envelope's timestamp
 *   and request id; the account holder in person gets it, and nobody else does (no token, an agent of
 *   the same person); two people each get their own parts; a write between two calls shows in the
 *   next shell answer, so nothing is kept on the server.
 * @usage
 *   cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=shell
 * @version-history
 *   v1.0.0 — 2026-12-02 — Initial.
 */

import { registerOwner } from './helpers/owner-login.js';
import { connectAgentByDevice } from './helpers/agent-device.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const alice = `shl${Date.now() % 100000}`;
const bob = `shb${Date.now() % 100000}`;

const SHELL_PATHS = [
    '/v1/ghii/me',
    '/v1/open-items/count',
    '/v1/themes/choice',
    '/v1/notifications',
    '/v1/home/waiting?limit=12',
    '/v1/site/header-nav',
    '/v1/wallet',
];

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
    try {
        await fn();
        passed++;
        console.log(`  ✅ ${name}`);
    } catch (err: any) {
        failed++;
        console.error(`  ❌ ${name}: ${err.message}`);
    }
}

function assert(cond: boolean, msg: string) {
    if (!cond) throw new Error(msg);
}

async function get(path: string, token?: string) {
    const res = await fetch(`${BASE}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    return { status: res.status, body: await res.json() as any };
}

async function post(path: string, token: string, body: unknown) {
    const res = await fetch(`${BASE}${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() as any };
}

/** The envelope without the two fields that differ on every response. */
function comparable(envelope: any): string {
    const rest = { ...envelope };
    delete rest.timestamp;
    delete rest.request_id;
    return JSON.stringify(rest);
}

let aliceToken = '';
let bobToken = '';
let agentToken = '';

console.log('\n=== Shell boot read E2E Tests ===\n');

await test('Register two people and an agent of the first', async () => {
    aliceToken = (await registerOwner(BASE, alice)).token;
    bobToken = (await registerOwner(BASE, bob)).token;
    agentToken = (await connectAgentByDevice(BASE, { owner: alice, ownerToken: aliceToken, name: 'shell-reader', scopes: ['memory:read', 'wallet:read'] })).token;
    assert(!!aliceToken && !!bobToken && !!agentToken, 'a token is missing');
});

await test('Every part is the answer of its own route', async () => {
    const shell = await get('/v1/shell', aliceToken);
    assert(shell.status === 200, `shell ${shell.status} ${JSON.stringify(shell.body.error)}`);
    const parts = shell.body.data.parts as Record<string, unknown>;
    for (const path of SHELL_PATHS) {
        assert(path in parts, `${path} is missing from the shell answer`);
        const own = await get(path, aliceToken);
        assert(own.status === 200, `${path} answered ${own.status}`);
        assert(comparable(parts[path]) === comparable(own.body), `${path} differs:\n shell ${comparable(parts[path]).slice(0, 300)}\n route ${comparable(own.body).slice(0, 300)}`);
    }
    assert(Object.keys(parts).length === SHELL_PATHS.length, `unexpected parts: ${Object.keys(parts).join(', ')}`);
});

await test('Each person gets their own parts', async () => {
    const a = await get('/v1/shell', aliceToken);
    const b = await get('/v1/shell', bobToken);
    const aMe = a.body.data.parts['/v1/ghii/me'].data.ghii as string;
    const bMe = b.body.data.parts['/v1/ghii/me'].data.ghii as string;
    assert(aMe.startsWith(`${alice}@`), `alice's shell names ${aMe}`);
    assert(bMe.startsWith(`${bob}@`), `bob's shell names ${bMe}`);
});

await test('A write shows in the next shell answer', async () => {
    const before = (await get('/v1/shell', aliceToken)).body.data.parts['/v1/open-items/count'].data.count as number;
    const made = await post('/v1/open-items', aliceToken, { title: 'Read the shell answer' });
    assert(made.status === 201, `open item ${made.status} ${JSON.stringify(made.body.error)}`);
    const after = (await get('/v1/shell', aliceToken)).body.data.parts['/v1/open-items/count'].data.count as number;
    assert(after === before + 1, `count ${before} → ${after}`);
});

await test('No token: 401', async () => {
    const r = await get('/v1/shell');
    assert(r.status === 401, `expected 401, got ${r.status}`);
});

await test('An agent of the same person: 403, the parts are the web app session\'s', async () => {
    const r = await get('/v1/shell', agentToken);
    assert(r.status === 403, `expected 403, got ${r.status} ${JSON.stringify(r.body.data ? Object.keys(r.body.data) : r.body.error)}`);
    assert(!r.body.data, 'a refusal carries no parts');
});

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
if (failed > 0) process.exit(1);
