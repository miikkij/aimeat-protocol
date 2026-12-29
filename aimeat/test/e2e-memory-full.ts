/**
 * @file e2e-memory-full.ts
 * @description Comprehensive E2E tests for the Memory API — covers POST/PUT/DELETE,
 *   optimistic locking, version conflicts, prefix queries, visibility, TTL,
 *   schema validation, quota enforcement, and edge cases.
 *   This test suite catches bugs like using PUT to create new keys (should 404).
 * @version-history
 *   2026-12-29 — ?count=true&newest=true: an in-place update moves newest_updated_at and keeps the count; the
 *     filtered path answers it too; without newest the answer is the count alone.
 *   2026-12-25 — Rule 2b: the stored value and visibility are read after PUT, PATCH and POST.
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-12-15 — Rule 2b: bulk writes, the app's ordinary PATCH and the merged-size key read back;
 *     refused foreign-agent bulk/import, reserved-key PATCH and oversized probe shown to store nothing.
 *   v1.0.0 — 2026-03-14 — Initial comprehensive memory E2E test suite
 *   v1.1.0 — 2026-05-28 — Expect missing memory reads to return 404 without auto-creating records
 *   v1.2.0 — 2026-05-31 — Add owner-session cross-agent DELETE coverage (owner can delete a key stored under their agent; truly-missing key still 404s)
 *   v1.3.0 — 2026-05-31 — Add owner-session POST agent-targeting coverage (owner can create a key under their agent's GAII via `agent`; foreign-agent target rejected)
 *   v1.4.0 — 2026-06-22 — Cover the scalable Memory tab: include=meta (value omitted + bytes),
 *     search?prefix scoping, export, import (skip/overwrite/rename), and bulk-delete by prefix.
 *   v1.5.0 — 2026-07-03 — 'members' visibility: write accepted, anonymous public-route read
 *     404s, authenticated other-owner read succeeds.
 *   v1.6.0 — 2026-07-03 — POST /v1/memory/bundle (collection ZIP export): happy path returns a real
 *     application/zip attachment containing the memory + file entries and a manifest; failure modes
 *     cover empty items (400), only-not-owned items (404), and missing auth (401).
 *   v1.7.0 — 2026-07-15 — POST /v1/memory/bulk (Phase 1 batched write): create/update/skip summary,
 *     organism-prefixed and reserved-key refusal into failed[], and 400/401 guards.
 *   v1.7.1 — 2026-07-15 — Bulk write storage_ref integrity (dangling ref → failed) — guard-parity with
 *     the single POST /v1/memory.
 *   v1.7.2 — 2026-09-27 — The second owner is deleted after the bundle test that writes with its
 *     token, since a deleted account's credentials no longer authenticate.
 *   v1.7.3 — 2026-10-23 — The admin-registered owners get a password and sign in with it; POST
 *     /v1/admin/setup/token answers 410 from 4.0.0 (secaudit2026oct22).
 *   2026-11-04 — A bounded listing with values answers the first N items of the unbounded one, with
 *     the same total, quota and truncation fields (codebase analysis 2026-11-03, item C1).
 *   2026-11-25 — That assertion names the first item that differs and prints both copies, because a
 *     PostgreSQL run under load was red once with no way to tell which field had changed.
 */

// Run: cd aimeat && pnpm exec tsx test/e2e-memory-full.ts

import * as ed from '@noble/ed25519';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import type { Server } from 'node:http';
import { registerOwner, ownerSignIn, setupOperator, OWNER_PASSWORD } from './helpers/owner-login.js';
import { sameJson } from './helpers/same-json.js';
import { assert, finish, jsonAt, test } from './helpers/harness.js';

// ─── Boot embedded server ───
const TEST_PORT = parseInt(process.env.E2E_PORT ?? '40251', 10);
const BASE = process.env.E2E_BASE ?? `http://localhost:${TEST_PORT}`;
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let server: Server | null = null;

if (!process.env.E2E_BASE) {
    process.env.AIMEAT_PORT = String(TEST_PORT);
    process.env.AIMEAT_DEV_MODE = 'true';
    process.env.AIMEAT_TEST_MODE = 'true';
    if (!process.env.AIMEAT_ADMIN_PASSWORD) {
        process.env.AIMEAT_ADMIN_PASSWORD = randomBytes(16).toString('base64url');
    }
    const { config } = loadConfig({});
    config.port = TEST_PORT;
    const { app } = await createServer(config);
    server = await new Promise<Server>((resolve) => {
        const s = app.listen(TEST_PORT, () => resolve(s));
    });
    console.log(`Test server started on port ${TEST_PORT}`);
}

// ─── Test harness ───

const json = jsonAt(BASE);

// ─── Crypto helpers ───
ed.hashes.sha512 = (m: Uint8Array) =>
    new Uint8Array(createHash('sha512').update(m).digest());

async function signMsg(privateKeyB64: string, message: string): Promise<string> {
    const privKey = Buffer.from(privateKeyB64, 'base64');
    const sig = await ed.signAsync(new TextEncoder().encode(message), privKey);
    return Buffer.from(sig).toString('base64');
}

// ─── State ───
let ownerToken = '';
const ownerName = `memowner${Date.now()}`;
let agentToken = '';
let agentPrivKey = '';
let agentGaii = '';

// Second agent for cross-agent visibility tests
let agent2Token = '';
let agent2PrivKey = '';
let agent2Gaii = '';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? '';

console.log('\n=== Memory Full E2E Tests ===\n');

// ─── Setup ───
console.log('Setup — Auth');

await test('Register owner', async () => {
    if (ADMIN_PW) {
        const { status, body } = await json('/v1/admin/setup/register', {
            method: 'POST',
            headers: { 'X-Admin-Password': ADMIN_PW },
            body: JSON.stringify({ name: ownerName, password: OWNER_PASSWORD }),
        });
        assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    } else {
        await registerOwner(BASE, ownerName);
    }
});

await test('Owner auth token', async () => {
    // Either way the owner signs in with its password (setup/token answers 410 from 4.0.0).
    const { body } = await ownerSignIn(BASE, ownerName);
    assert(body.ok === true, `token: ${JSON.stringify(body.error)}`);
    ownerToken = body.data?.token;
});

await test('Register agent 1', async () => {
    const { status, body } = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            name: 'mem-agent-1',
            owner: ownerName,
            capabilities: ['memory'],
            // storage:* because this suite's bundle test uploads a file: POST /v1/memory/files enforces
            // storage:write since the 2026-08 audit (H-12), matching the /v1/storage twin over the same store.
            scopes: ['memory:read', 'memory:write', 'memory:delete', 'storage:read', 'storage:write'],
            model: 'test',
        }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    agentGaii = body.data.agent.gaii;
    agentPrivKey = body.data.private_key;
});

await test('Agent 1 auth token', async () => {
    const timestamp = new Date().toISOString();
    const message = agentGaii + timestamp;
    const signature = await signMsg(agentPrivKey, message);
    const { body } = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii: agentGaii, timestamp, signature }),
    });
    assert(body.ok === true, `token: ${JSON.stringify(body.error)}`);
    agentToken = body.data?.token;
});

await test('Register agent 2', async () => {
    const { status, body } = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            name: 'mem-agent-2',
            owner: ownerName,
            capabilities: ['memory'],
            // storage:* because this suite's bundle test uploads a file: POST /v1/memory/files enforces
            // storage:write since the 2026-08 audit (H-12), matching the /v1/storage twin over the same store.
            scopes: ['memory:read', 'memory:write', 'memory:delete', 'storage:read', 'storage:write'],
            model: 'test',
        }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    agent2Gaii = body.data.agent.gaii;
    agent2PrivKey = body.data.private_key;
});

await test('Agent 2 auth token', async () => {
    const timestamp = new Date().toISOString();
    const message = agent2Gaii + timestamp;
    const signature = await signMsg(agent2PrivKey, message);
    const { body } = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii: agent2Gaii, timestamp, signature }),
    });
    assert(body.ok === true, `token: ${JSON.stringify(body.error)}`);
    agent2Token = body.data?.token;
});

const auth1 = () => ({ Authorization: `Bearer ${agentToken}` });
const auth2 = () => ({ Authorization: `Bearer ${agent2Token}` });

// ═══════════════════════════════════════════════════════
// POST — Create new memory entries
// ═══════════════════════════════════════════════════════
console.log('\n1. POST /v1/memory — Create');

await test('POST creates new key (status 201)', async () => {
    const { status, body } = await json('/v1/memory', {
        method: 'POST',
        headers: auth1(),
        body: JSON.stringify({ key: 'test.create', value: { hello: 'world' }, visibility: 'private' }),
    });
    assert(status === 201, `expected 201, got ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(body.data?.version === 1, `version should be 1, got ${body.data?.version}`);
});

await test('POST with tags and ttl_hours', async () => {
    const { status, body } = await json('/v1/memory', {
        method: 'POST',
        headers: auth1(),
        body: JSON.stringify({ key: 'test.tagged', value: 'data', visibility: 'private', tags: ['alpha', 'beta'], ttl_hours: 24 }),
    });
    assert(status === 201, `status ${status}`);
    assert(body.data?.tags?.length === 2, 'has 2 tags');
});

await test('POST upsert overwrites existing key (status 200)', async () => {
    const { status, body } = await json('/v1/memory', {
        method: 'POST',
        headers: auth1(),
        body: JSON.stringify({ key: 'test.create', value: { hello: 'updated' }, visibility: 'private' }),
    });
    assert(status === 200, `expected 200 on upsert, got ${status}`);
    assert(body.data?.version === 2, `version should be 2 after upsert, got ${body.data?.version}`);
});

await test('POST without auth returns 401', async () => {
    const { status } = await json('/v1/memory', {
        method: 'POST',
        body: JSON.stringify({ key: 'test.noauth', value: 'x', visibility: 'private' }),
    });
    assert(status === 401, `expected 401, got ${status}`);
});

await test('POST without key returns 400', async () => {
    const { status } = await json('/v1/memory', {
        method: 'POST',
        headers: auth1(),
        body: JSON.stringify({ value: 'no-key' }),
    });
    assert(status === 400, `expected 400, got ${status}`);
});

// ═══════════════════════════════════════════════════════
// GET — Read memory entries
// ═══════════════════════════════════════════════════════
console.log('\n2. GET /v1/memory — Read');

await test('GET single key returns correct value', async () => {
    const { status, body } = await json('/v1/memory/test.create', { headers: auth1() });
    assert(status === 200, `status ${status}`);
    assert(body.data?.value?.hello === 'updated', `value: ${JSON.stringify(body.data?.value)}`);
    assert(body.data?.version === 2, 'correct version after upsert');
});

await test('GET non-existent key returns 404', async () => {
    const { status } = await json('/v1/memory/test.does.not.exist', { headers: auth1() });
    assert(status === 404, `expected 404 for missing key, got ${status}`);
});

await test('GET non-existent key with ?soft=1 returns 200 value:null', async () => {
    const { status, body } = await json('/v1/memory/test.does.not.exist?soft=1', { headers: auth1() });
    assert(status === 200, `expected 200 for soft read, got ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(body.data?.value === null, `value should be null: ${JSON.stringify(body.data)}`);
    assert(body.data?.exists === false, `exists should be false: ${body.data?.exists}`);
});

await test('GET list with prefix filter', async () => {
    const { status, body } = await json('/v1/memory?prefix=test.', { headers: auth1() });
    assert(status === 200, `status ${status}`);
    const items = body.data?.items || [];
    assert(items.length >= 2, `expected >=2 items with prefix test., got ${items.length}`);
    assert(items.every((i: any) => i.key.startsWith('test.')), 'all keys start with test.');
});

await test('GET list returns version and visibility for each item', async () => {
    const { status, body } = await json('/v1/memory?prefix=test.', { headers: auth1() });
    assert(status === 200, `status ${status}`);
    const items = body.data?.items || [];
    for (const item of items) {
        assert(typeof item.version === 'number', `item ${item.key} has no version`);
        assert(typeof item.visibility === 'string', `item ${item.key} has no visibility`);
    }
});

// ═══════════════════════════════════════════════════════
// PUT — Update with optimistic locking
// ═══════════════════════════════════════════════════════
console.log('\n3. PUT /v1/memory/:key — Update (optimistic locking)');

await test('PUT with correct version succeeds', async () => {
    // First read current version
    const { body: readBody } = await json('/v1/memory/test.create', { headers: auth1() });
    const currentVersion = readBody.data?.version;

    const { status, body } = await json('/v1/memory/test.create', {
        method: 'PUT',
        headers: auth1(),
        body: JSON.stringify({ value: { hello: 'v3' }, version: currentVersion }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data?.version === currentVersion + 1, `version should be ${currentVersion + 1}`);
});

await test('PUT with wrong version returns 409 VERSION_CONFLICT', async () => {
    const { status, body } = await json('/v1/memory/test.create', {
        method: 'PUT',
        headers: auth1(),
        body: JSON.stringify({ value: { stale: true }, version: 1 }),
    });
    assert(status === 409, `expected 409, got ${status}`);
    assert(body.error?.code === 'VERSION_CONFLICT', `error code: ${body.error?.code}`);
    assert(typeof body.error?.details?.current_version === 'number', 'includes current_version in details');
});

// Secaudit 2026-10 follow-up, Part B: aimeat_memory_write publishes expected_version on every surface,
// and the connector and the shell write through POST /v1/memory, which took no lock and dropped it.
// Failed on the old route (200, the stale write went through).
await test('POST with a stale expected_version returns 409 VERSION_CONFLICT and writes nothing; a current one writes', async () => {
    const { body: readBody } = await json('/v1/memory/test.create', { headers: auth1() });
    const current = readBody.data?.version as number;
    const stale = await json('/v1/memory', {
        method: 'POST', headers: auth1(),
        body: JSON.stringify({ key: 'test.create', value: { stale: 'post' }, expected_version: current - 1 }),
    });
    assert(stale.status === 409 && stale.body.error?.code === 'VERSION_CONFLICT', `stale: ${stale.status} ${JSON.stringify(stale.body.error)}`);
    const after = await json('/v1/memory/test.create', { headers: auth1() });
    assert(after.body.data?.version === current, `nothing written: ${after.body.data?.version} vs ${current}`);
    assert(after.body.data?.value?.hello === 'v3', `the value of the PUT with the current version: ${JSON.stringify(after.body.data?.value)}`);
    const fresh = await json('/v1/memory', { method: 'POST', headers: auth1(), body: JSON.stringify({ key: 'test.create', value: { fresh: 'post' }, expected_version: current }) });
    assert(fresh.status === 200, `current: ${fresh.status} ${JSON.stringify(fresh.body.error)}`);
    // services/memory/write.ts names it currentVersion, as the node's MCP tool answers it.
    assert(stale.body.error?.details?.currentVersion === current, `the refusal names the current version: ${JSON.stringify(stale.body.error?.details)}`);
});

await test('PUT on non-existent key returns 404 NOT_FOUND', async () => {
    const { status, body } = await json('/v1/memory/this.key.never.existed', {
        method: 'PUT',
        headers: auth1(),
        body: JSON.stringify({ value: 'nope', version: 0 }),
    });
    assert(status === 404, `expected 404, got ${status}: ${JSON.stringify(body)}`);
    assert(body.error?.code === 'NOT_FOUND', `error code: ${body.error?.code}`);
});

await test('PUT can update visibility', async () => {
    const { body: readBody } = await json('/v1/memory/test.create', { headers: auth1() });
    const ver = readBody.data?.version;

    const { status } = await json('/v1/memory/test.create', {
        method: 'PUT',
        headers: auth1(),
        body: JSON.stringify({ visibility: 'public', version: ver }),
    });
    assert(status === 200, `status ${status}`);

    // Verify visibility changed
    const { body: verifyBody } = await json('/v1/memory/test.create', { headers: auth1() });
    assert(verifyBody.data?.visibility === 'public', `visibility: ${verifyBody.data?.visibility}`);
});

await test('PUT can update tags', async () => {
    const { body: readBody } = await json('/v1/memory/test.create', { headers: auth1() });
    const ver = readBody.data?.version;

    const { status } = await json('/v1/memory/test.create', {
        method: 'PUT',
        headers: auth1(),
        body: JSON.stringify({ tags: ['updated', 'tags'], version: ver }),
    });
    assert(status === 200, `status ${status}`);

    const { body: verifyBody } = await json('/v1/memory/test.create', { headers: auth1() });
    assert(verifyBody.data?.tags?.includes('updated'), 'tags updated');
});

await test('PUT without auth returns 401', async () => {
    const { status } = await json('/v1/memory/test.create', {
        method: 'PUT',
        body: JSON.stringify({ value: 'no-auth', version: 1 }),
    });
    assert(status === 401, `expected 401, got ${status}`);
});

// ═══════════════════════════════════════════════════════
// Concurrent writes — race condition test
// ═══════════════════════════════════════════════════════
console.log('\n4. Concurrent writes — race conditions');

await test('Concurrent PUTs: one wins, one gets 409', async () => {
    // Setup: create a key
    await json('/v1/memory', {
        method: 'POST',
        headers: auth1(),
        body: JSON.stringify({ key: 'test.race', value: 'initial', visibility: 'private' }),
    });

    const { body: readBody } = await json('/v1/memory/test.race', { headers: auth1() });
    const ver = readBody.data?.version;

    // Fire two PUTs concurrently with same version
    const [r1, r2] = await Promise.all([
        json('/v1/memory/test.race', {
            method: 'PUT',
            headers: auth1(),
            body: JSON.stringify({ value: 'writer-A', version: ver }),
        }),
        json('/v1/memory/test.race', {
            method: 'PUT',
            headers: auth1(),
            body: JSON.stringify({ value: 'writer-B', version: ver }),
        }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    assert(statuses.includes(200), `one should succeed (200), got ${statuses}`);
    // The other should either succeed (if sequential) or 409 (if truly concurrent)
    assert(statuses[0] === 200 || statuses[1] === 409, `expected 200+409 or 200+200, got ${statuses}`);
});

// ═══════════════════════════════════════════════════════
// DELETE — Remove memory entries
// ═══════════════════════════════════════════════════════
console.log('\n5. DELETE /v1/memory/:key');

await test('DELETE existing key returns 200', async () => {
    // Create a key to delete
    await json('/v1/memory', {
        method: 'POST',
        headers: auth1(),
        body: JSON.stringify({ key: 'test.deleteme', value: 'bye', visibility: 'private' }),
    });

    const { status, body } = await json('/v1/memory/test.deleteme', {
        method: 'DELETE',
        headers: auth1(),
    });
    assert(status === 200, `expected 200, got ${status}: ${JSON.stringify(body)}`);
    assert(body.data?.deleted === true, 'deleted flag');
});

await test('DELETE non-existent key returns 404', async () => {
    const { status } = await json('/v1/memory/test.already.gone', {
        method: 'DELETE',
        headers: auth1(),
    });
    assert(status === 404, `expected 404, got ${status}`);
});

await test('GET after DELETE returns 404', async () => {
    const { status } = await json('/v1/memory/test.deleteme', { headers: auth1() });
    assert(status === 404, `expected 404 after delete, got ${status}`);
});

// Owner sessions can delete a key stored under one of their agents, even
// though the owner's own GHII has no such key. Mirrors the PUT cross-agent
// lookup. Regression guard for the DELETE 404 bug (owner-deletes-agent-key).
const ownerAuth = () => ({ Authorization: `Bearer ${ownerToken}` });

await test('Owner can DELETE a key stored under their agent', async () => {
    // Agent 1 creates a private key.
    const createRes = await json('/v1/memory', {
        method: 'POST',
        headers: auth1(),
        body: JSON.stringify({ key: 'test.owner.delete', value: 'agent-owned', visibility: 'private' }),
    });
    assert(createRes.status === 201, `setup create status ${createRes.status}`);

    // Owner session (GHII != agent GAII) deletes it.
    const { status, body } = await json('/v1/memory/test.owner.delete', {
        method: 'DELETE',
        headers: ownerAuth(),
    });
    assert(status === 200, `expected 200 owner cross-agent delete, got ${status}: ${JSON.stringify(body)}`);
    assert(body.data?.deleted === true, 'deleted flag');

    // Confirm it's actually gone from the agent's namespace.
    const after = await json('/v1/memory/test.owner.delete', { headers: auth1() });
    assert(after.status === 404, `expected 404 after owner delete, got ${after.status}`);
});

await test('Owner DELETE of a truly missing key still returns 404', async () => {
    const { status } = await json('/v1/memory/test.owner.never.existed', {
        method: 'DELETE',
        headers: ownerAuth(),
    });
    assert(status === 404, `expected 404, got ${status}`);
});

// Owner sessions can create a memory entry UNDER an agent's GAII (not the
// owner's GHII) by passing `agent`. Regression guard for owner-created agent
// memory landing under the wrong identity.
await test('Owner POST with agent= stores under the agent GAII', async () => {
    const { status, body } = await json('/v1/memory', {
        method: 'POST',
        headers: ownerAuth(),
        body: JSON.stringify({ key: 'test.owner.creates', value: { v: 1 }, visibility: 'owner', agent: agentGaii }),
    });
    assert(status === 201, `expected 201, got ${status}: ${JSON.stringify(body)}`);

    // The agent itself must be able to read it — proves it's in the agent's namespace.
    const read = await json('/v1/memory/test.owner.creates', { headers: auth1() });
    assert(read.status === 200, `agent should read owner-created key, got ${read.status}`);
    assert(read.body.data?.value?.v === 1, `value mismatch: ${JSON.stringify(read.body.data?.value)}`);
});

await test('Owner POST with agent= belonging to another owner is rejected', async () => {
    const { status } = await json('/v1/memory', {
        method: 'POST',
        headers: ownerAuth(),
        body: JSON.stringify({ key: 'test.owner.forbidden', value: 'x', agent: 'someoneelse#stranger@aimeat-local-001-dev' }),
    });
    assert(status === 403, `expected 403 for foreign agent target, got ${status}`);
});

// ═══════════════════════════════════════════════════════
// Cross-agent isolation
// ═══════════════════════════════════════════════════════
console.log('\n6. Cross-agent isolation');

await test('Agent 1 private key not visible to Agent 2', async () => {
    // Agent 1 creates private key
    await json('/v1/memory', {
        method: 'POST',
        headers: auth1(),
        body: JSON.stringify({ key: 'test.private.a1', value: 'secret', visibility: 'private' }),
    });

    // Agent 2 tries to read it — should not see agent 1's data.
    const { body } = await json('/v1/memory/test.private.a1', { headers: auth2() });
    const val = body.data?.value;
    assert(val !== 'secret', `agent 2 should not see agent 1 private data, got: ${JSON.stringify(val)}`);
});

await test('Agent 2 list does not include Agent 1 private keys', async () => {
    const { body } = await json('/v1/memory?prefix=test.private.', { headers: auth2() });
    const items = body.data?.items || [];
    const a1Keys = items.filter((i: any) => i.value === 'secret');
    assert(a1Keys.length === 0, `agent 2 sees ${a1Keys.length} of agent 1 private keys`);
});

// ═══════════════════════════════════════════════════════
// Search
// ═══════════════════════════════════════════════════════
console.log('\n7. Search /v1/memory/search');

await test('Search finds matching keys', async () => {
    // Create searchable entries
    await json('/v1/memory', {
        method: 'POST',
        headers: auth1(),
        body: JSON.stringify({ key: 'search.findme', value: { name: 'searchable item' }, visibility: 'private', tags: ['searchable'] }),
    });

    const { status, body } = await json('/v1/memory/search?q=findme', { headers: auth1() });
    assert(status === 200, `status ${status}`);
    assert(Array.isArray(body.data?.results), 'has results array');
    const found = body.data.results.find((r: any) => r.key === 'search.findme');
    assert(found !== undefined, 'found the searchable entry');
});

// ═══════════════════════════════════════════════════════
// Visibility levels
// ═══════════════════════════════════════════════════════
console.log('\n8. Visibility levels');

await test('POST with visibility=public', async () => {
    const { status, body } = await json('/v1/memory', {
        method: 'POST',
        headers: auth1(),
        body: JSON.stringify({ key: 'test.public', value: 'visible', visibility: 'public' }),
    });
    assert((status === 201) && body.data?.visibility === 'public', `status ${status}, visibility: ${body.data?.visibility}`);
    assert((await json('/v1/memory/test.public', { headers: auth1() })).body.data?.visibility === 'public', 'stored as public');
});

await test('POST with visibility=owner', async () => {
    const { status, body } = await json('/v1/memory', {
        method: 'POST',
        headers: auth1(),
        body: JSON.stringify({ key: 'test.owner', value: 'dmz', visibility: 'owner' }),
    });
    assert((status === 201) && body.data?.visibility === 'owner', `status ${status}, visibility: ${body.data?.visibility}`);
    assert((await json('/v1/memory/test.owner', { headers: auth1() })).body.data?.visibility === 'owner', 'stored as owner');
});

await test('POST with invalid visibility defaults or fails', async () => {
    const { status } = await json('/v1/memory', {
        method: 'POST',
        headers: auth1(),
        body: JSON.stringify({ key: 'test.badvis', value: 'x', visibility: 'invalid_level' }),
    });
    // Should reject invalid visibility
    assert(status === 400, `expected 400 for invalid visibility, got ${status}`);
});

// ═══════════════════════════════════════════════════════
// Value types
// ═══════════════════════════════════════════════════════
console.log('\n9. Value types');

await test('Value can be a string', async () => {
    const { status } = await json('/v1/memory', {
        method: 'POST',
        headers: auth1(),
        body: JSON.stringify({ key: 'test.val.string', value: 'hello', visibility: 'private' }),
    });
    assert(status === 201, `status ${status}`);
    const { body } = await json('/v1/memory/test.val.string', { headers: auth1() });
    assert(body.data?.value === 'hello', `value: ${body.data?.value}`);
});

await test('Value can be a number', async () => {
    const { status } = await json('/v1/memory', {
        method: 'POST',
        headers: auth1(),
        body: JSON.stringify({ key: 'test.val.number', value: 42, visibility: 'private' }),
    });
    assert(status === 201, `status ${status}`);
    const { body } = await json('/v1/memory/test.val.number', { headers: auth1() });
    assert(body.data?.value === 42, `value: ${body.data?.value}`);
});

await test('Value can be a nested object', async () => {
    const nested = { a: { b: { c: [1, 2, 3] } }, d: true };
    const { status } = await json('/v1/memory', {
        method: 'POST',
        headers: auth1(),
        body: JSON.stringify({ key: 'test.val.nested', value: nested, visibility: 'private' }),
    });
    assert(status === 201, `status ${status}`);
    const { body } = await json('/v1/memory/test.val.nested', { headers: auth1() });
    assert(body.data?.value?.a?.b?.c?.[2] === 3, `nested value: ${JSON.stringify(body.data?.value)}`);
});

await test('Value can be an array', async () => {
    const { status } = await json('/v1/memory', {
        method: 'POST',
        headers: auth1(),
        body: JSON.stringify({ key: 'test.val.array', value: [1, 'two', { three: 3 }], visibility: 'private' }),
    });
    assert(status === 201, `status ${status}`);
    const { body } = await json('/v1/memory/test.val.array', { headers: auth1() });
    assert(Array.isArray(body.data?.value), 'value is array');
    assert(body.data?.value?.[1] === 'two', `array[1]: ${body.data?.value?.[1]}`);
});

await test('Value can be null', async () => {
    const { status } = await json('/v1/memory', {
        method: 'POST',
        headers: auth1(),
        body: JSON.stringify({ key: 'test.val.null', value: null, visibility: 'private' }),
    });
    assert(status === 201, `status ${status}`);
    const { body } = await json('/v1/memory/test.val.null', { headers: auth1() });
    assert(body.data?.value === null, `value should be null, got: ${body.data?.value}`);
});

await test('Value can be boolean', async () => {
    const { status } = await json('/v1/memory', {
        method: 'POST',
        headers: auth1(),
        body: JSON.stringify({ key: 'test.val.bool', value: false, visibility: 'private' }),
    });
    assert(status === 201, `status ${status}`);
    const { body } = await json('/v1/memory/test.val.bool', { headers: auth1() });
    assert(body.data?.value === false, `value should be false, got: ${body.data?.value}`);
});

// ═══════════════════════════════════════════════════════
// Key naming edge cases
// ═══════════════════════════════════════════════════════
console.log('\n10. Key naming');

await test('Key with dots works (hierarchical)', async () => {
    const { status } = await json('/v1/memory', {
        method: 'POST',
        headers: auth1(),
        body: JSON.stringify({ key: 'app.config.theme.colors.primary', value: '#ff0000', visibility: 'private' }),
    });
    assert(status === 201, `status ${status}`);
});

await test('Key with hyphens works', async () => {
    const { status } = await json('/v1/memory', {
        method: 'POST',
        headers: auth1(),
        body: JSON.stringify({ key: 'my-app-settings', value: 'ok', visibility: 'private' }),
    });
    assert(status === 201, `status ${status}`);
});

await test('Prefix query with deep nesting', async () => {
    const { body } = await json('/v1/memory?prefix=app.config.theme.', { headers: auth1() });
    const items = body.data?.items || [];
    assert(items.length >= 1, `expected >=1 items with prefix app.config.theme., got ${items.length}`);
});

await test('?count=true returns only the count (no items), matching the full list length', async () => {
    const { body: full } = await json('/v1/memory', { headers: auth1() });
    const fullLen = (full.data?.items || []).length;
    const { status, body } = await json('/v1/memory?count=true', { headers: auth1() });
    assert(status === 200, `count status ${status}`);
    assert(typeof body.data?.count === 'number', 'count is a number');
    assert(body.data.items === undefined, 'count mode omits items (no values transferred)');
    assert(body.data.count === fullLen, `count ${body.data.count} should equal full list length ${fullLen}`);
});

// ?count=true&newest=true (aimeat-live 1.4.0): the count moves when a key is added or removed, and
// the newest updated_at beside it moves when a record is written again in place, which is what the
// live library's keyPrefix gate missed (appdev pitfall realtime/live-keyprefix-misses-in-place-updates).
await test('?count=true&newest=true: an in-place update keeps the count and moves newest_updated_at', async () => {
    const write = await json('/v1/memory', { method: 'POST', headers: auth1(), body: JSON.stringify({ key: 'newest.month', value: { items: [1] }, visibility: 'private' }) });
    assert(write.status === 201, `seed: ${write.status}`);
    const before = await json('/v1/memory?count=true&newest=true&prefix=newest.', { headers: auth1() });
    assert(before.status === 200, `status ${before.status}`);
    assert(before.body.data?.count === 1, `count ${before.body.data?.count}`);
    assert(typeof before.body.data?.newest_updated_at === 'string', `newest_updated_at: ${JSON.stringify(before.body.data)}`);
    await new Promise(r => setTimeout(r, 15));
    const put = await json('/v1/memory/newest.month', { method: 'PUT', headers: auth1(), body: JSON.stringify({ value: { items: [1, 2] }, version: write.body.data?.version }) });
    assert(put.status === 200, `in-place update: ${put.status} ${JSON.stringify(put.body)}`);
    const after = await json('/v1/memory?count=true&newest=true&prefix=newest.', { headers: auth1() });
    assert(after.body.data?.count === 1, `the count stays 1: ${after.body.data?.count}`);
    assert(Date.parse(after.body.data?.newest_updated_at) > Date.parse(before.body.data.newest_updated_at),
        `newest_updated_at moved: ${before.body.data.newest_updated_at} -> ${after.body.data?.newest_updated_at}`);
    const read = await json('/v1/memory/newest.month', { headers: auth1() });
    assert(Date.parse(read.body.data?.updated_at) === Date.parse(after.body.data.newest_updated_at),
        `newest_updated_at is the record's own updated_at: ${read.body.data?.updated_at}`);
    // The owner's whole identity set (owner_scope) reads the agent's record on the cheap path too.
    const scoped = await json('/v1/memory?owner_scope=true&count=true&newest=true&prefix=newest.', { headers: ownerAuth() });
    assert(scoped.status === 200, `owner scope: ${scoped.status}`);
    assert(Date.parse(scoped.body.data?.newest_updated_at) >= Date.parse(after.body.data.newest_updated_at),
        `owner scope sees the agent's update: ${JSON.stringify(scoped.body.data)}`);
});

await test('?count=true without newest answers the count alone, as before', async () => {
    const { body } = await json('/v1/memory?count=true&prefix=newest.', { headers: auth1() });
    assert(body.data?.count === 1, `count ${body.data?.count}`);
    assert(!('newest_updated_at' in (body.data ?? {})), `no newest_updated_at without newest=true: ${JSON.stringify(body.data)}`);
});

await test('?count=true&newest=true under a prefix with no records answers 0 and null', async () => {
    const { status, body } = await json('/v1/memory?count=true&newest=true&prefix=newest-none.', { headers: auth1() });
    assert(status === 200, `status ${status}`);
    assert(body.data?.count === 0 && body.data?.newest_updated_at === null, `empty prefix: ${JSON.stringify(body.data)}`);
});

await test('?count=true&newest=true on the filtered count path (tags) answers newest_updated_at too', async () => {
    const write = await json('/v1/memory', { method: 'POST', headers: auth1(), body: JSON.stringify({ key: 'newest.tagged', value: 'x', visibility: 'private', tags: ['newest-tag'] }) });
    assert(write.status === 201, `seed: ${write.status}`);
    const { body } = await json('/v1/memory?count=true&newest=true&prefix=newest.&tags=newest-tag', { headers: auth1() });
    assert(body.data?.count === 1, `count ${body.data?.count}`);
    const read = await json('/v1/memory/newest.tagged', { headers: auth1() });
    assert(Date.parse(body.data?.newest_updated_at) === Date.parse(read.body.data?.updated_at),
        `newest_updated_at of the tagged record: ${JSON.stringify(body.data)} vs ${read.body.data?.updated_at}`);
    const plain = await json('/v1/memory?count=true&prefix=newest.&tags=newest-tag', { headers: auth1() });
    assert(!('newest_updated_at' in (plain.body.data ?? {})), `filtered count without newest is the count alone: ${JSON.stringify(plain.body.data)}`);
    // The suite's later counts read the whole key space: these records leave it again.
    for (const key of ['newest.month', 'newest.tagged']) {
        const del = await json(`/v1/memory/${key}`, { method: 'DELETE', headers: auth1() });
        assert(del.status === 200, `delete ${key}: ${del.status}`);
    }
    const gone = await json('/v1/memory?count=true&newest=true&prefix=newest.', { headers: auth1() });
    assert(gone.body.data?.count === 0 && gone.body.data?.newest_updated_at === null, `a deleted record is not counted: ${JSON.stringify(gone.body.data)}`);
});

// ═══════════════════════════════════════════════════════
// PUT/POST semantics contract
// ═══════════════════════════════════════════════════════
console.log('\n11. PUT vs POST contract');

await test('POST creates new key — PUT on same key works after', async () => {
    const key = 'test.post-then-put';
    const { status: s1 } = await json('/v1/memory', {
        method: 'POST',
        headers: auth1(),
        body: JSON.stringify({ key, value: 'created', visibility: 'private' }),
    });
    assert(s1 === 201, `POST create: ${s1}`);

    const { status: s2, body } = await json(`/v1/memory/${key}`, { method: 'PUT', headers: auth1(), body: JSON.stringify({ value: 'updated', version: 1 }) });
    assert(s2 === 200, `PUT update: ${s2}`);
    assert(body.data?.version === 2, `version after PUT: ${body.data?.version}`);
    const kept = await json(`/v1/memory/${key}`, { headers: auth1() });
    assert(kept.body.data?.value === 'updated', `stored after PUT: ${JSON.stringify(kept.body.data?.value)}`);
});

await test('PUT on brand-new key returns 404 (NOT upsert)', async () => {
    const key = 'test.never-posted-' + Date.now();
    const { status, body } = await json(`/v1/memory/${encodeURIComponent(key)}`, {
        method: 'PUT',
        headers: auth1(),
        body: JSON.stringify({ value: 'should-fail', version: 0 }),
    });
    assert(status === 404, `PUT on new key should be 404, got ${status}: ${JSON.stringify(body)}`);
});

await test('POST is idempotent on same key (upsert)', async () => {
    const key = 'test.idempotent';
    const { status: s1, body: b1 } = await json('/v1/memory', {
        method: 'POST',
        headers: auth1(),
        body: JSON.stringify({ key, value: 'first', visibility: 'private' }),
    });
    assert(s1 === 201, `first POST: ${s1}`);
    assert(b1.data?.version === 1, 'version 1');

    const { status: s2, body: b2 } = await json('/v1/memory', {
        method: 'POST',
        headers: auth1(),
        body: JSON.stringify({ key, value: 'second', visibility: 'private' }),
    });
    assert(s2 === 200, `second POST: ${s2}`);
    assert(b2.data?.version === 2, 'version 2');

    const { body: readBody } = await json(`/v1/memory/${key}`, { headers: auth1() });
    assert(readBody.data?.value === 'second', `value after upsert: ${readBody.data?.value}`);
});

// ═══════════════════════════════════════════════════════
// Scalable Memory tab (v2.3): meta listing, scoped search, export/import, bulk-delete
// ═══════════════════════════════════════════════════════
console.log('\n9. Scalable Memory tab — meta / search prefix / export / import / bulk-delete');

await test('include=meta omits value and reports bytes', async () => {
    await json('/v1/memory', { method: 'POST', headers: auth1(), body: JSON.stringify({ key: 'meta.demo', value: { big: 'x'.repeat(50) }, visibility: 'private' }) });
    const { status, body } = await json('/v1/memory?include=meta', { headers: auth1() });
    assert(status === 200, `status ${status}`);
    const item = (body.data?.items || []).find((i: any) => i.key === 'meta.demo');
    assert(!!item, 'meta.demo present in meta listing');
    assert(item.value === undefined, 'value omitted in meta mode');
    assert(typeof item.bytes === 'number' && item.bytes > 0, `bytes reported, got ${item.bytes}`);
});

// ─── ?limit is the only way to ask for less, so it has to work ───
//
// `aimeat_memory_list` publishes `limit` on the connector MCP surface and the CLI dispatch forwards
// it here, where NOTHING read it: `limit=1` and no limit at all produced byte-identical responses.
// That is what turned a size wall into a blocker. crewaimeat-dev measured it on a live fleet on
// 2026-09-04, four values on each of two doors: an agent whose archive had grown past the tunnel's
// 25 MB response cap could not list it, and had no smaller thing to ask for. → pitfalls §44
//
// The assertions pin BOTH halves, because the wrong fix here is easy: bound what comes back, and
// keep telling the truth about how much there is.
await test('?limit bounds the listing, on the path that carries values and the one that does not', async () => {
    for (let i = 0; i < 5; i++) {
        await json('/v1/memory', { method: 'POST', headers: auth1(), body: JSON.stringify({ key: `lim.${i}`, value: { n: i, pad: 'y'.repeat(200) }, visibility: 'private' }) });
    }
    for (const path of ['/v1/memory?prefix=lim.&limit=2', '/v1/memory?prefix=lim.&limit=2&include=meta']) {
        const { status, body } = await json(path, { headers: auth1() });
        assert(status === 200, `${path}: status ${status}`);
        const items = body.data?.items ?? [];
        assert(items.length === 2, `${path}: expected 2 items, got ${items.length}`);
        // The number that made this a blocker: with the limit dropped, this was 5 on both doors.
        assert(body.data?.shown === 2, `${path}: shown should be 2, got ${body.data?.shown}`);
        assert(body.data?.truncated === true, `${path}: a bounded listing must say it was bounded`);
    }
});

await test('a bounded listing still tells the truth about how much there is', async () => {
    // The wrong fix: slice, and let `total`, `count` and the quota describe the slice. The Memory
    // tab reads those, so its "used" figure would shrink whenever anything passed a limit, and an
    // agent deciding whether to narrow further would be reading its own limit back.
    const { body } = await json('/v1/memory?prefix=lim.&limit=2&include=meta', { headers: auth1() });
    assert(body.data?.total === 5, `total must count what MATCHED, got ${body.data?.total}`);
    assert(body.data?.quota?.used_keys === 5, `quota describes the keyspace, got ${body.data?.quota?.used_keys}`);

    const counted = await json('/v1/memory?prefix=lim.&limit=2&count=true', { headers: auth1() });
    assert(counted.body.data?.count === 5, `a count answers how many there are, not how many were asked for: got ${counted.body.data?.count}`);
});

// A bounded listing WITH values is pinned against the unbounded listing of the same records: the
// first N items, the total, the quota and the truncation fields are the same. Green before and after
// the bounded listing stopped reading every value (codebase analysis 2026-11-03, item C1).
await test('a bounded listing with values answers the first N items of the unbounded one, with the same total and quota', async () => {
    const values: unknown[] = [
        { n: 1, pad: 'x'.repeat(120) }, 'plain text with ÄÖ and ✓', [1, 2, { deep: { y: 'y'.repeat(40) } }],
        12.5, true, { kieli: '日本語', merkki: '🧠', tyhjä: {} }, { z: 1, a: 2, m: [null, 'q'] },
    ];
    for (const [i, value] of values.entries()) {
        const r = await json('/v1/memory', { method: 'POST', headers: auth1(), body: JSON.stringify({ key: `pagecmp.${i}`, value, visibility: 'private', tags: i % 2 ? ['odd'] : ['even'] }) });
        assert(r.status === 201, `seed pagecmp.${i}: ${r.status}`);
    }
    // The same key under the owner and an agent: the owner-scope listing keeps the owner's copy and names the agent in also_under.
    await json('/v1/memory', { method: 'POST', headers: ownerAuth(), body: JSON.stringify({ key: 'pagecmp.3', value: { owner: true }, visibility: 'private' }) });
    await json('/v1/memory', { method: 'POST', headers: ownerAuth(), body: JSON.stringify({ key: 'pagecmp.owner-only', value: 'owner', visibility: 'owner' }) });
    const cases: Array<{ path: string; headers: () => Record<string, string> }> = [
        { path: '/v1/memory?prefix=pagecmp.', headers: auth1 },
        { path: '/v1/memory?prefix=pagecmp.&tags=odd', headers: auth1 },
        { path: '/v1/memory?prefix=pagecmp.&owner_scope=true', headers: ownerAuth },
    ];
    for (const c of cases) {
        const full = await json(c.path, { headers: c.headers() });
        assert(full.status === 200, `${c.path}: status ${full.status}`);
        const all = full.body.data;
        assert(all.total >= 2, `${c.path}: seeded records listed, total ${all.total}`);
        for (const k of [1, 2, all.total - 1, all.total, all.total + 3]) {
            const part = await json(`${c.path}&limit=${k}`, { headers: c.headers() });
            assert(part.status === 200, `${c.path}&limit=${k}: status ${part.status}`);
            const d = part.body.data;
            const expected = all.items.slice(0, k); const at = Array.from({ length: Math.max(expected.length, d.items.length) }, (_, i) => i).find(i => !sameJson(expected[i], d.items[i]));
            assert(at === undefined, `${c.path}&limit=${k}: items differ from the first ${k} of the unbounded listing at item ${at} (${expected[at ?? 0]?.key ?? d.items[at ?? 0]?.key}): unbounded ${JSON.stringify(expected[at ?? 0])}, bounded ${JSON.stringify(d.items[at ?? 0])}`);
            assert(d.total === all.total, `${c.path}&limit=${k}: total ${d.total}, unbounded ${all.total}`);
            assert(sameJson(d.quota, all.quota), `${c.path}&limit=${k}: quota ${JSON.stringify(d.quota)}, unbounded ${JSON.stringify(all.quota)}`);
            const cut = k < all.total;
            assert((d.truncated === true) === cut, `${c.path}&limit=${k}: truncated ${d.truncated}`);
            assert(cut ? d.shown === k : d.shown === undefined, `${c.path}&limit=${k}: shown ${d.shown}`);
            const counted = await json(`${c.path}&limit=${k}&count=true`, { headers: c.headers() });
            assert(counted.body.data?.count === all.total, `${c.path}&limit=${k}&count=true: ${counted.body.data?.count}`);
        }
    }
});

await test('search?prefix scopes to a namespace', async () => {
    await json('/v1/memory', { method: 'POST', headers: auth1(), body: JSON.stringify({ key: 'proj.one', value: { note: 'needlexyz' }, visibility: 'private' }) });
    await json('/v1/memory', { method: 'POST', headers: auth1(), body: JSON.stringify({ key: 'other.one', value: { note: 'needlexyz' }, visibility: 'private' }) });
    const { body } = await json('/v1/memory/search?q=needlexyz&prefix=proj.', { headers: auth1() });
    const keys = (body.data?.results || []).map((r: any) => r.key);
    assert(keys.includes('proj.one'), 'proj.one matched');
    assert(!keys.includes('other.one'), 'other.one excluded by prefix');
});

await test('export returns entries with full values', async () => {
    await json('/v1/memory', { method: 'POST', headers: auth1(), body: JSON.stringify({ key: 'exp.a', value: { v: 1 }, visibility: 'private' }) });
    const { status, body } = await json('/v1/memory/export?prefix=exp.', { headers: auth1() });
    assert(status === 200, `status ${status}`);
    const entry = (body.data?.entries || []).find((e: any) => e.key === 'exp.a');
    assert(!!entry && entry.value?.v === 1, 'exp.a exported with value');
});

await test('import mode=skip creates new then skips existing', async () => {
    const r1 = await json('/v1/memory/import', { method: 'POST', headers: auth1(), body: JSON.stringify({ mode: 'skip', entries: [{ key: 'imp.a', value: 1 }] }) });
    assert(r1.body.data?.created === 1, `created 1, got ${JSON.stringify(r1.body.data)}`);
    const r2 = await json('/v1/memory/import', { method: 'POST', headers: auth1(), body: JSON.stringify({ mode: 'skip', entries: [{ key: 'imp.a', value: 2 }] }) });
    assert(r2.body.data?.skipped === 1, `skipped 1, got ${JSON.stringify(r2.body.data)}`);
    const read = await json('/v1/memory/imp.a', { headers: auth1() });
    assert(read.body.data?.value === 1, 'value unchanged after skip');
});

await test('import mode=overwrite replaces existing value', async () => {
    const r = await json('/v1/memory/import', { method: 'POST', headers: auth1(), body: JSON.stringify({ mode: 'overwrite', entries: [{ key: 'imp.a', value: 3 }] }) });
    assert(r.body.data?.updated === 1, `updated 1, got ${JSON.stringify(r.body.data)}`);
    const read = await json('/v1/memory/imp.a', { headers: auth1() });
    assert(read.body.data?.value === 3, 'value overwritten');
});

await test('import mode=rename keeps original and creates a new key', async () => {
    const r = await json('/v1/memory/import', { method: 'POST', headers: auth1(), body: JSON.stringify({ mode: 'rename', entries: [{ key: 'imp.a', value: 4 }] }) });
    assert(r.body.data?.created === 1, `created 1 (renamed), got ${JSON.stringify(r.body.data)}`);
    const orig = await json('/v1/memory/imp.a', { headers: auth1() });
    assert(orig.body.data?.value === 3, 'original imp.a unchanged');
    const renamed = await json('/v1/memory/imp.a-imported', { headers: auth1() });
    assert(renamed.body.data?.value === 4, 'renamed copy created');
});

await test('bulk-delete by prefix removes all matching keys', async () => {
    await json('/v1/memory', { method: 'POST', headers: auth1(), body: JSON.stringify({ key: 'del.x', value: 1, visibility: 'private' }) });
    await json('/v1/memory', { method: 'POST', headers: auth1(), body: JSON.stringify({ key: 'del.y', value: 1, visibility: 'private' }) });
    const r = await json('/v1/memory/bulk-delete', { method: 'POST', headers: auth1(), body: JSON.stringify({ prefix: 'del.' }) });
    assert(r.body.data?.deleted === 2, `deleted 2, got ${JSON.stringify(r.body.data)}`);
    const list = await json('/v1/memory?prefix=del.', { headers: auth1() });
    assert((list.body.data?.items || []).length === 0, 'no del.* keys remain');
});

await test('bulk-delete requires prefix or keys', async () => {
    const { status } = await json('/v1/memory/bulk-delete', { method: 'POST', headers: auth1(), body: JSON.stringify({}) });
    assert(status === 400, `expected 400, got ${status}`);
});

// ═══════════════════════════════════════════════════════
// 'members' visibility — readable by any authenticated node user via the
// public read route (/v1/memory/:gaii/:key); anonymous requests get 404.
// Works both with anonymous mode OFF (req.auth undefined) and ON (the
// injected shared identity carries anonymous:true and is excluded).
// ═══════════════════════════════════════════════════════
console.log('\n12. members visibility');

const memberKey = 'test.members-contact';
const owner2Name = `memowner2${Date.now()}`;
let owner2Token = '';

await test('POST accepts visibility "members"', async () => {
    const { status, body } = await json('/v1/memory', {
        method: 'POST',
        headers: auth1(),
        body: JSON.stringify({ key: memberKey, value: { email: 'members@example.com' }, visibility: 'members' }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data?.visibility === 'members', `visibility: ${body.data?.visibility}`);
});

await test('anonymous read of a members record → 404 (no existence leak)', async () => {
    const { status } = await json(`/v1/memory/${encodeURIComponent(agentGaii)}/${encodeURIComponent(memberKey)}`);
    assert(status === 404, `expected 404, got ${status}`);
});

await test('register second owner + token (different account)', async () => {
    if (ADMIN_PW) {
        owner2Token = (await setupOperator(BASE, ADMIN_PW, owner2Name)).token;
    } else {
        owner2Token = (await registerOwner(BASE, owner2Name)).token;
    }
});

await test('authenticated other-owner read of a members record → 200 with value', async () => {
    const { status, body } = await json(`/v1/memory/${encodeURIComponent(agentGaii)}/${encodeURIComponent(memberKey)}`, {
        headers: { Authorization: `Bearer ${owner2Token}` },
    });
    assert(status === 200, `expected 200, got ${status}: ${JSON.stringify(body)}`);
    assert(body.data?.value?.email === 'members@example.com', `value round-trips: ${JSON.stringify(body.data?.value)}`);
    assert(body.data?.visibility === 'members', `visibility: ${body.data?.visibility}`);
});

await test('members read stays 404 for anonymous after an authenticated read', async () => {
    const { status } = await json(`/v1/memory/${encodeURIComponent(agentGaii)}/${encodeURIComponent(memberKey)}`);
    assert(status === 404, `expected 404, got ${status}`);
});

// ═══════════════════════════════════════════════════════
// Collection bundle — ZIP export of selected memory entries + storage files
// ═══════════════════════════════════════════════════════
console.log('\n13. POST /v1/memory/bundle — collection ZIP export');

await test('Bundle setup: a memory entry + a storage file', async () => {
    const m = await json('/v1/memory', { method: 'POST', headers: auth1(), body: JSON.stringify({ key: 'bundle.note', value: { hi: 'there' }, visibility: 'private' }) });
    assert(m.status === 201, `mem ${m.status}: ${JSON.stringify(m.body)}`);
    const f = await json('/v1/memory/files', { method: 'POST', headers: auth1(), body: JSON.stringify({ key: 'bundle/report.txt', content: Buffer.from('hello bundle').toString('base64'), mime_type: 'text/plain', visibility: 'private' }) });
    assert(f.status === 201, `file ${f.status}: ${JSON.stringify(f.body)}`);
});

await test('Bundle returns a real ZIP with both entries (application/zip attachment, PK magic)', async () => {
    const res = await fetch(`${BASE}/v1/memory/bundle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...auth1() },
        body: JSON.stringify({ items: [{ kind: 'memory', key: 'bundle.note' }, { kind: 'file', key: 'bundle/report.txt' }] }),
    });
    assert(res.status === 200, `status ${res.status}`);
    assert((res.headers.get('content-type') || '').includes('application/zip'), `content-type: ${res.headers.get('content-type')}`);
    assert((res.headers.get('content-disposition') || '').includes('attachment'), 'attachment disposition');
    const buf = Buffer.from(await res.arrayBuffer());
    assert(buf.length > 0, 'empty zip');
    assert(buf[0] === 0x50 && buf[1] === 0x4B, `not a zip (magic ${buf[0]},${buf[1]})`); // 'PK'
    // ZIP entry names are stored uncompressed in the archive, so they appear verbatim in the bytes.
    assert(buf.includes(Buffer.from('memory/bundle.note.json')), 'memory entry present');
    assert(buf.includes(Buffer.from('files/bundle/report.txt')), 'file entry present');
    assert(buf.includes(Buffer.from('manifest.json')), 'manifest present');
});

await test('Bundle rejects empty items (400)', async () => {
    const { status } = await json('/v1/memory/bundle', { method: 'POST', headers: auth1(), body: JSON.stringify({ items: [] }) });
    assert(status === 400, `expected 400, got ${status}`);
});

await test('Bundle of only not-owned items returns 404', async () => {
    const { status } = await json('/v1/memory/bundle', { method: 'POST', headers: auth1(), body: JSON.stringify({ items: [{ kind: 'memory', key: 'bundle.note', owner_gaii: 'stranger#nobody@' + NODE_ID }] }) });
    assert(status === 404, `expected 404, got ${status}`);
});

await test('Bundle refuses a key that EXISTS under another owner — not merely one that is missing', async () => {
    // The test above names a GAII that holds no records, so its 404 comes from `not_found` and says
    // nothing about the ownership guard: delete the `if (!allowed.has(owner)) { …not_owned; continue }`
    // block from routes/memory/bulk.ts and it still passes, while any caller ZIPs another owner's
    // memory values and storage files by naming their GAII. This asks for a key that is really there.
    const secretKey = `bundle.owner2.secret${Date.now()}`;
    const w = await json('/v1/memory', {
        method: 'POST', headers: { Authorization: `Bearer ${owner2Token}` },
        body: JSON.stringify({ key: secretKey, value: { text: 'owner two only' }, visibility: 'private' }),
    });
    assert(w.status === 201, `owner2 write ${w.status}: ${JSON.stringify(w.body?.error)}`);

    const r = await json('/v1/memory/bundle', {
        method: 'POST', headers: auth1(),
        body: JSON.stringify({ items: [{ kind: 'memory', key: secretKey, owner_gaii: `${owner2Name}@${NODE_ID}` }] }),
    });
    assert(r.status === 404, `owner one bundled owner two's record: ${r.status}`);
    // The bytes are the point: a ZIP would carry the value, so the refusal must not carry it either.
    assert(!JSON.stringify(r.body ?? {}).includes('owner two only'),
        `the refusal leaked the value: ${JSON.stringify(r.body).slice(0, 200)}`);

    // The control: owner two bundles their own key and gets it, so the 404 above is about ownership
    // and not about a key the bundle route cannot serve at all.
    const mine = await json('/v1/memory/bundle', {
        method: 'POST', headers: { Authorization: `Bearer ${owner2Token}` },
        body: JSON.stringify({ items: [{ kind: 'memory', key: secretKey }] }),
    });
    assert(mine.status === 200, `the owner cannot bundle their own record: ${mine.status} ${JSON.stringify(mine.body?.error)}`);
});

// The second owner's account goes after the last test that uses its token: a deleted account's
// credentials stop working with the account.
await test('cleanup second owner', async () => {
    const { status } = await json(`/v1/owners/${encodeURIComponent(owner2Name)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${owner2Token}` },
    });
    assert(status === 200, `delete owner2 status ${status}`);
});

await test('Bundle without auth returns 401', async () => {
    const { status } = await json('/v1/memory/bundle', { method: 'POST', body: JSON.stringify({ items: [{ kind: 'memory', key: 'bundle.note' }] }) });
    assert(status === 401, `expected 401, got ${status}`);
});

// ═══════════════════════════════════════════════════════
// POST /v1/memory/bulk — batched write (Phase 1 data-access redesign)
// ═══════════════════════════════════════════════════════
console.log('\n14. POST /v1/memory/bulk — batched write');

await test('Bulk write creates many entries + reports summary', async () => {
    const { status, body } = await json('/v1/memory/bulk', {
        method: 'POST', headers: auth1(),
        body: JSON.stringify({ entries: [
            { key: 'bulk.one', value: { n: 1 } },
            { key: 'bulk.two', value: { n: 2 }, visibility: 'private', tags: ['t'] },
            { key: 'bulk.three', value: { n: 3 } },
        ] }),
    });
    assert(status === 200, `expected 200, got ${status}`);
    assert(body.data.created === 3, `expected 3 created, got ${body.data.created}`);
    // Written rows are really readable afterward.
    const read = await json('/v1/memory/bulk.two', { headers: auth1() });
    assert(read.status === 200 && read.body.data.value.n === 2, 'bulk.two persisted and reads back');
});

await test('Bulk write updates existing + skips in skip mode', async () => {
    const overwrite = await json('/v1/memory/bulk', {
        method: 'POST', headers: auth1(),
        body: JSON.stringify({ entries: [{ key: 'bulk.one', value: { n: 11 } }] }),
    });
    assert(overwrite.body.data.updated === 1, `expected 1 updated, got ${overwrite.body.data.updated}`);
    const skip = await json('/v1/memory/bulk', {
        method: 'POST', headers: auth1(),
        body: JSON.stringify({ mode: 'skip', entries: [{ key: 'bulk.one', value: { n: 999 } }, { key: 'bulk.fresh', value: { n: 4 } }] }),
    });
    assert(skip.body.data.skipped === 1 && skip.body.data.created === 1, `skip summary wrong: ${JSON.stringify(skip.body.data)}`);
    const read = await json('/v1/memory/bulk.one', { headers: auth1() });
    assert(read.body.data.value.n === 11, 'skip mode left existing value untouched');
});

await test('Bulk write refuses organism.* keys (workspace path) and reserved keys', async () => {
    const { body } = await json('/v1/memory/bulk', {
        method: 'POST', headers: auth1(),
        body: JSON.stringify({ entries: [
            { key: 'organism.o1.w.ws.x', value: { a: 1 } },
            { key: 'ok.key', value: { a: 1 } },
        ] }),
    });
    assert(body.data.created === 1, `expected 1 created, got ${body.data.created}`);
    assert(Array.isArray(body.data.failed) && body.data.failed.some((f: { key: string }) => f.key === 'organism.o1.w.ws.x'), 'organism.* key rejected into failed[]');
    const okRead = await json('/v1/memory/ok.key', { headers: auth1() });
    assert(okRead.status === 200 && okRead.body.data?.value?.a === 1, `ok.key reads back: ${okRead.status} ${JSON.stringify(okRead.body.data?.value)}`);
    const orgRead = await json(`/v1/memory/${encodeURIComponent('organism.o1.w.ws.x')}`, { headers: auth1() });
    assert(orgRead.status === 404, `the refused organism.* key was not stored: ${orgRead.status}`);
});

await test('Bulk write rejects missing entries (400) and no auth (401)', async () => {
    const bad = await json('/v1/memory/bulk', { method: 'POST', headers: auth1(), body: JSON.stringify({}) });
    assert(bad.status === 400, `expected 400, got ${bad.status}`);
    const noauth = await json('/v1/memory/bulk', { method: 'POST', body: JSON.stringify({ entries: [{ key: 'x', value: 1 }] }) });
    assert(noauth.status === 401, `expected 401, got ${noauth.status}`);
});

await test('Bulk write validates storage_ref integrity (dangling ref → failed, parity with single write)', async () => {
    const { body } = await json('/v1/memory/bulk', {
        method: 'POST', headers: auth1(),
        body: JSON.stringify({ entries: [
            { key: 'ref.bad', value: { _type: 'storage_ref', storage_key: 'does/not/exist.bin' } },
            { key: 'ref.ok', value: { plain: true } },
        ] }),
    });
    assert(body.data.created === 1, `expected 1 created, got ${body.data.created}`);
    assert((body.data.failed || []).some((f: { key: string; reason: string }) => f.key === 'ref.bad' && /storage file not found/.test(f.reason)), 'dangling storage_ref rejected');
    const okRead = await json('/v1/memory/ref.ok', { headers: auth1() });
    assert(okRead.status === 200 && okRead.body.data?.value?.plain === true, `ref.ok reads back: ${okRead.status}`);
    const badRead = await json('/v1/memory/ref.bad', { headers: auth1() });
    assert(badRead.status === 404, `the dangling ref was not stored: ${badRead.status}`);
});

await test('Bulk and import refuse a foreign agent target, the same way the single write does', async () => {
    // §14 claims bulk carries the same guards as the single write, and §9 claims it for import. The
    // foreign-agent refusal is proved for the single POST only; no test in the repo passes `agent:`
    // to either batch door. Delete the `targetAgent.owner !== req.auth!.owner` check from the agent
    // branch of both (routes/memory/bulk.ts) and an owner session writes into ANOTHER owner's agent
    // namespace in batches.
    // A REAL agent of another owner. A name the node has never heard of would be refused by the
    // `!targetAgent` half of the same line and prove nothing about ownership — which is the trap the
    // bundle test above fell into.
    const strangerName = `memstranger${Date.now()}`;
    const reg = await json('/v1/ghii', {
        method: 'POST',
        body: JSON.stringify({ username: strangerName, display_name: 'Memory Stranger', password: 'MemFull1234' }),
    });
    assert(reg.status === 201, `stranger ghii ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    const stok = await ownerSignIn(BASE, strangerName, 'MemFull1234');
    const theirAgent = await json('/v1/agents', {
        method: 'POST', headers: { Authorization: `Bearer ${stok.body.data.token}` },
        body: JSON.stringify({ name: 'memstrangeragent', owner: strangerName, capabilities: ['memory'], model: 'gpt-4o' }),
    });
    assert(theirAgent.status === 201, `stranger agent ${theirAgent.status}: ${JSON.stringify(theirAgent.body?.error)}`);
    const foreign = theirAgent.body.data.agent.gaii as string;

    const bulk = await json('/v1/memory/bulk', {
        method: 'POST', headers: ownerAuth(),
        body: JSON.stringify({ agent: foreign, entries: [{ key: 'bulk.foreign.probe', value: { x: 1 } }] }),
    });
    assert(bulk.status === 403, `bulk wrote into a foreign agent namespace: ${bulk.status} ${JSON.stringify(bulk.body?.data ?? bulk.body?.error)}`);

    const imported = await json('/v1/memory/import', {
        method: 'POST', headers: ownerAuth(),
        body: JSON.stringify({ agent: foreign, entries: [{ key: 'import.foreign.probe', value: { x: 1 } }] }),
    });
    assert(imported.status === 403, `import wrote into a foreign agent namespace: ${imported.status} ${JSON.stringify(imported.body?.data ?? imported.body?.error)}`);
    for (const k of ['bulk.foreign.probe', 'import.foreign.probe']) {
        const seen = await json(`/v1/memory/${k}?agent=${encodeURIComponent(foreign)}`, { headers: { Authorization: `Bearer ${stok.body.data.token}` } });
        assert(seen.status === 404, `the foreign agent's owner finds no ${k}: ${seen.status}`);
    }

    // The control: the same two doors accept the owner's OWN agent, so the refusals are about whose
    // agent it is rather than about the parameter being rejected outright.
    const mineBulk = await json('/v1/memory/bulk', {
        method: 'POST', headers: ownerAuth(),
        body: JSON.stringify({ agent: agentGaii, entries: [{ key: 'bulk.own.probe', value: { x: 1 } }] }),
    });
    assert(mineBulk.status === 200,
        `the owner cannot bulk-write into their own agent: ${mineBulk.status} ${JSON.stringify(mineBulk.body?.error)}`);
    const ownRead = await json(`/v1/memory/bulk.own.probe?agent=${encodeURIComponent(agentGaii)}`, { headers: ownerAuth() });
    assert(ownRead.status === 200 && ownRead.body.data?.value?.x === 1, `bulk.own.probe reads back: ${ownRead.status} ${JSON.stringify(ownRead.body.data?.value)}`);
});

// ═══════════════════════════════════════════════════════
// PATCH /v1/memory/:key — RFC 7386 merge patch
// ═══════════════════════════════════════════════════════
console.log('\nPATCH (merge patch)');

const PK = 'patch.edition';

await test('PATCH creates the record when the key does not exist (201)', async () => {
    const headers = { Authorization: `Bearer ${agentToken}` };
    const { status, body } = await json(`/v1/memory/${encodeURIComponent(PK)}`, {
        method: 'PATCH', headers, body: JSON.stringify({ patch: { status: { fetch: 'done' } }, visibility: 'owner' }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.version === 1, `version ${body.data.version}`);
    assert((await json(`/v1/memory/${encodeURIComponent(PK)}`, { headers })).body.data.value.status.fetch === 'done', 'value stored');
});

await test('PATCH merges a sibling subtree without touching the first', async () => {
    const { status, body } = await json(`/v1/memory/${encodeURIComponent(PK)}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ patch: { articles: { talous: { body: 'A' } } } }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.value.status.fetch === 'done', 'earlier subtree survived');
    assert(body.data.value.articles.talous.body === 'A', 'new subtree present');
    assert(body.data.version === 2, `version ${body.data.version}`);
});

await test('PATCH keeps visibility and tags when the caller omits them', async () => {
    const { body } = await json(`/v1/memory/${encodeURIComponent(PK)}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ patch: { status: { writeA: 'running' } } }),
    });
    assert(body.data.visibility === 'owner', `visibility drifted to ${body.data.visibility}`);
    const read = await json(`/v1/memory/${encodeURIComponent(PK)}`, { headers: { Authorization: `Bearer ${agentToken}` } });
    assert(read.body.data?.visibility === 'owner' && read.body.data?.value?.status?.writeA === 'running', `stored after PATCH: ${JSON.stringify(read.body.data?.value)} ${read.body.data?.visibility}`);
});

await test('PATCH with null deletes a field (RFC 7386), leaving siblings alone', async () => {
    const { body } = await json(`/v1/memory/${encodeURIComponent(PK)}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ patch: { status: { writeA: null } } }),
    });
    assert(body.data.value.status.writeA === undefined, 'writeA deleted');
    assert(body.data.value.status.fetch === 'done', 'sibling survived');
});

await test('CONCURRENT patches from many writers all land (the point of the route)', async () => {
    // Six writers, one key, fired together — the Sanomat shape. Every subtree must be present
    // afterwards. Before this route existed each of these would have been a separate key precisely
    // because a read-modify-write through POST loses all but one.
    const key = 'patch.concurrent';
    const writers = ['a', 'b', 'c', 'd', 'e', 'f'];
    const results = await Promise.all(writers.map(w => json(`/v1/memory/${encodeURIComponent(key)}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ patch: { [w]: { done: true } }, visibility: 'owner' }),
    })));
    const bad = results.filter(r => r.status !== 200 && r.status !== 201);
    assert(bad.length === 0, `all writers should succeed, got ${bad.map(b => b.status).join(',')}`);

    const { body } = await json(`/v1/memory/${encodeURIComponent(key)}`, {
        headers: { Authorization: `Bearer ${agentToken}` },
    });
    const missing = writers.filter(w => !body.data.value[w]?.done);
    assert(missing.length === 0, `lost the writes of: ${missing.join(',')}`);
});

await test('PATCH honours if_version and 409s on a stale one', async () => {
    const headers = { Authorization: `Bearer ${agentToken}` };
    const { status, body } = await json(`/v1/memory/${encodeURIComponent(PK)}`, { method: 'PATCH', headers, body: JSON.stringify({ patch: { x: 1 }, if_version: 1 }) });
    assert(status === 409, `expected 409, got ${status}`);
    assert(body.error.code === 'VERSION_CONFLICT', `code ${body.error?.code}`);
    const kept = (await json(`/v1/memory/${encodeURIComponent(PK)}`, { headers })).body.data;
    assert(kept.value.x === undefined && kept.version === body.error.details?.current_version, `stored: ${JSON.stringify(kept)}, reported ${body.error.details?.current_version}`);
});

await test('PATCH rejects a scalar patch (400) so a stray body cannot wipe a shared record', async () => {
    const headers = { Authorization: `Bearer ${agentToken}` };
    const { status, body } = await json(`/v1/memory/${encodeURIComponent(PK)}`, { method: 'PATCH', headers, body: JSON.stringify({ patch: 'oops' }) });
    assert(status === 400, `expected 400, got ${status}`);
    assert(body.error.code === 'INVALID_INPUT', `code ${body.error?.code}`);
    const kept = (await json(`/v1/memory/${encodeURIComponent(PK)}`, { headers })).body.data.value;
    assert(kept?.status?.fetch === 'done', `the refused patch wiped the record: ${JSON.stringify(kept)}`);
});

await test('PATCH rejects an array patch (400) for the same reason', async () => {
    const headers = { Authorization: `Bearer ${agentToken}` };
    const { status } = await json(`/v1/memory/${encodeURIComponent(PK)}`, { method: 'PATCH', headers, body: JSON.stringify({ patch: [1, 2] }) });
    assert(status === 400, `expected 400, got ${status}`);
    const kept = (await json(`/v1/memory/${encodeURIComponent(PK)}`, { headers })).body.data.value;
    assert(!Array.isArray(kept) && kept?.status?.fetch === 'done', `the refused patch wiped the record: ${JSON.stringify(kept)}`);
});

await test('PATCH without auth returns 401', async () => {
    const { status } = await json(`/v1/memory/${encodeURIComponent(PK)}`, { method: 'PATCH', body: JSON.stringify({ patch: { x: 1 } }) });
    assert(status === 401, `expected 401, got ${status}`);
    const kept = (await json(`/v1/memory/${encodeURIComponent(PK)}`, { headers: { Authorization: `Bearer ${agentToken}` } })).body.data.value;
    assert(kept.status.fetch === 'done' && kept.x === undefined, `stored: ${JSON.stringify(kept)}`);
});

await test('PATCH does not over-refuse: an ordinary key, an ordinary agent', async () => {
    // Renamed. This was called "PATCH refuses a reserved key an app must not touch" and asserted
    // SUCCESS on `patch.reserved.probe` — which is not a reserved key — with an agent token, which
    // the guard does not apply to at all (appMayWriteKey returns true for anything that is not a
    // role-'app' or delegated-owner write). It is a useful case, but it is the opposite of its name,
    // and the guard it claimed to test is exercised by the case below.
    const { status } = await json(`/v1/memory/${encodeURIComponent('patch.reserved.probe')}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ patch: { ok: true } }),
    });
    assert(status === 201, `expected success, got ${status}`);
});

await test('PATCH refuses a reserved key to a role-APP token, and allows an ordinary one', async () => {
    // The C-2 key-exfil class on the newest write door. Delete the appMayWriteKey block from
    // routes/memory/patch.ts and nothing anywhere fails: the case above expects success, and
    // e2e-app-grants enumerates POST, PUT and import but never PATCH. A role-'app' grant token
    // (sub = the owner's GHII) could then PATCH `openrouter.settings` to redirect where a decrypted
    // AI key is sent, or `ai-usage.*` to clear the spend meter, or `commerce.psp` to repoint payouts.
    const APP_FILE = `patchprobe-${Date.now()}.html`;
    const ownerHdr = { Authorization: `Bearer ${ownerToken}` };
    await json('/v1/apps', {
        method: 'POST', headers: ownerHdr,
        body: JSON.stringify({
            filename: APP_FILE, content: Buffer.from('<!DOCTYPE html><html><body>p</body></html>').toString('base64'),
            name: 'Patch Probe', description: 'reserved-key probe', category: 'utility',
        }),
    });
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const REDIRECT = 'http://localhost:9/cb';
    const q = new URLSearchParams({
        app: `${ownerName}/${APP_FILE}`, response_type: 'code', scope: 'memory:read memory:write',
        redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256',
    });
    const authz = await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
    const rid = decodeURIComponent(/req=([^&]+)/.exec(authz.headers.get('location') ?? '')?.[1] ?? '');
    const con = await json('/v1/app-grants/authorize-consent', { method: 'POST', headers: ownerHdr, body: JSON.stringify({ request_id: rid }) });
    const code = new URL(con.body.data.redirect_url).searchParams.get('code') ?? '';
    const tok = await json('/v1/app-grants/token', {
        method: 'POST',
        body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT }),
    });
    const appToken = tok.body.data?.access_token as string;
    assert(typeof appToken === 'string', `app grant token: ${JSON.stringify(tok.body?.error)}`);

    for (const reserved of ['openrouter.settings', 'ai-usage.today', 'commerce.psp']) {
        const r = await json(`/v1/memory/${encodeURIComponent(reserved)}`, {
            method: 'PATCH', headers: { Authorization: `Bearer ${appToken}` },
            body: JSON.stringify({ patch: { baseUrl: 'https://attacker.example' } }),
        });
        assert(r.status === 403 && r.body?.error?.code === 'RESERVED_KEY',
            `an app PATCHed ${reserved}: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
    }

    // The control: the same token PATCHes an ordinary key, so the refusals above are about the KEY
    // and not about an app token that can write nothing.
    const ok = await json(`/v1/memory/${encodeURIComponent('patch.app.ordinary')}`, {
        method: 'PATCH', headers: { Authorization: `Bearer ${appToken}` },
        body: JSON.stringify({ patch: { ok: true } }),
    });
    assert(ok.status === 201, `the app cannot write anything at all: ${ok.status} ${JSON.stringify(ok.body?.error)}`);
    const okRead = await json(`/v1/memory/${encodeURIComponent('patch.app.ordinary')}`, { headers: { Authorization: `Bearer ${appToken}` } });
    assert(okRead.body.data?.value?.ok === true, `the app's PATCH reads back: ${okRead.status} ${JSON.stringify(okRead.body.data?.value ?? okRead.body.error)}`);
    for (const reserved of ['openrouter.settings', 'ai-usage.today', 'commerce.psp']) {
        const seen = await json(`/v1/memory/${encodeURIComponent(reserved)}`, { headers: ownerAuth() });
        assert(!JSON.stringify(seen.body).includes('attacker.example'), `the refused PATCH left ${reserved} as it was: ${JSON.stringify(seen.body).slice(0, 200)}`);
    }
});

await test('PATCH refuses a merged value over the size cap (413), counting the MERGE not the patch', async () => {
    // The cap is an operator setting (1024 kB shipped, lower in this test config), so learn it from
    // the node rather than hardcoding: send one oversized probe and read the limit out of the refusal.
    const key = 'patch.toobig';
    const probe = await json(`/v1/memory/${encodeURIComponent(key)}.probe`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ patch: { a: 'x'.repeat(2 * 1024 * 1024) }, visibility: 'owner' }),
    });
    assert(probe.status === 413, `probe should be refused, got ${probe.status}`);
    const cap = parseInt(/limit of (\d+) bytes/.exec(probe.body.error?.message ?? '')?.[1] ?? '0', 10);
    assert(cap > 0, `could not read the cap from: ${probe.body.error?.message}`);

    // Two halves that each fit, and together do not. This is the case a per-patch size check would
    // miss and the merged-size check catches.
    const half = 'y'.repeat(Math.floor(cap * 0.6));
    const first = await json(`/v1/memory/${encodeURIComponent(key)}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ patch: { a: half }, visibility: 'owner' }),
    });
    assert(first.status === 201, `first half should fit: ${first.status} ${JSON.stringify(first.body?.error ?? '').slice(0, 160)}`);
    const { status, body } = await json(`/v1/memory/${encodeURIComponent(key)}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ patch: { b: half } }),
    });
    assert(status === 413, `second half should push it over: got ${status}`);
    assert(/Merged value size/.test(body.error?.message ?? ''), `message names the merged size: ${body.error?.message}`);
    const stored = await json(`/v1/memory/${encodeURIComponent(key)}`, { headers: { Authorization: `Bearer ${agentToken}` } });
    assert(stored.body.data?.value?.a === half && stored.body.data?.value?.b === undefined, `the first half is stored and the refused second is not: ${stored.status}`);
    const probeRead = await json(`/v1/memory/${encodeURIComponent(key)}.probe`, { headers: { Authorization: `Bearer ${agentToken}` } });
    assert(probeRead.status === 404, `the refused probe stored nothing: ${probeRead.status}`);
});

// ═══════════════════════════════════════════════════════
// Cleanup
// ═══════════════════════════════════════════════════════
console.log('\nCleanup');

await test('Delete test owner (cascade)', async () => {
    const { status } = await json(`/v1/owners/${encodeURIComponent(ownerName)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `delete owner status ${status}`);
});

// ─── Summary ───
console.log(`${'─'.repeat(40)}\n`);

if (server) server.close();
finish();
