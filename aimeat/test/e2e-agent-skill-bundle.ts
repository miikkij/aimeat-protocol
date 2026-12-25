/**
 * @file e2e-agent-skill-bundle.ts
 * @description E2E tests for skill bundle download, version check and update notice endpoints.
 * @version-history
 *   v1.2.0 -- 2026-12-03 -- Phase 4: POST .../skill-bundle/update writes the notice into the agent's
 *     message log with the current version; the agent itself and another owner's principals are refused.
 *   v1.1.0 -- 2026-11-15 -- Audit M147: SKILL.md is checked for the full GAII, not a bare '#'.
 *   v1.0.0 -- 2026-05-23 -- Initial creation for Agent Integration Phase A
 */

// Run: cd aimeat && pnpm exec tsx test/e2e-agent-skill-bundle.ts

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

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

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

async function json(path: string, opts: RequestInit = {}, retries = 5): Promise<{ status: number; body: any; headers: Headers }> {
    for (let attempt = 0; attempt <= retries; attempt++) {
        const res = await fetch(`${BASE}${path}`, {
            ...opts,
            headers: { 'Content-Type': 'application/json', ...opts.headers },
        });
        const ct = res.headers.get('content-type') ?? '';
        const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text(), _ct: ct };
        if (res.status === 429 && attempt < retries) {
            const retryAfter = Number(res.headers.get('Retry-After') || '5');
            await sleep(retryAfter * 1000 + 500);
            continue;
        }
        return { status: res.status, body, headers: res.headers };
    }
    throw new Error('unreachable');
}

async function rawFetch(path: string, opts: RequestInit = {}): Promise<Response> {
    return fetch(`${BASE}${path}`, opts);
}

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { registerOwner } from './helpers/owner-login.js';
ed.hashes.sha512 = (m: Uint8Array) =>
    new Uint8Array(createHash('sha512').update(m).digest());

async function signMsg(privateKeyB64: string, message: string): Promise<string> {
    const privKey = Buffer.from(privateKeyB64, 'base64');
    const sig = await ed.signAsync(new TextEncoder().encode(message), privKey);
    return Buffer.from(sig).toString('base64');
}

async function getToken(gaii: string, privKey: string): Promise<string> {
    const timestamp = new Date().toISOString();
    const message = gaii + timestamp;
    const signature = await signMsg(privKey, message);
    const payload = { gaii, timestamp, signature };
    const { body } = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify(payload),
    });
    assert(body.ok === true, `token: ${JSON.stringify(body.error)}`);
    return body.data.token;
}

// ZIP inspection using yauzl
import yauzl from 'yauzl';

function listZipEntries(buffer: Buffer): Promise<string[]> {
    return new Promise((resolve, reject) => {
        yauzl.fromBuffer(buffer, { lazyEntries: true }, (err, zipfile) => {
            if (err) return reject(err);
            const entries: string[] = [];
            zipfile!.readEntry();
            zipfile!.on('entry', (entry: yauzl.Entry) => {
                entries.push(entry.fileName);
                zipfile!.readEntry();
            });
            zipfile!.on('end', () => resolve(entries));
            zipfile!.on('error', reject);
        });
    });
}

function readZipEntry(buffer: Buffer, targetPath: string): Promise<string> {
    return new Promise((resolve, reject) => {
        yauzl.fromBuffer(buffer, { lazyEntries: true }, (err, zipfile) => {
            if (err) return reject(err);
            zipfile!.readEntry();
            zipfile!.on('entry', (entry: yauzl.Entry) => {
                if (entry.fileName === targetPath) {
                    zipfile!.openReadStream(entry, (streamErr, readStream) => {
                        if (streamErr) return reject(streamErr);
                        const chunks: Buffer[] = [];
                        readStream!.on('data', (chunk: Buffer) => chunks.push(chunk));
                        readStream!.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
                    });
                } else {
                    zipfile!.readEntry();
                }
            });
            zipfile!.on('end', () => reject(new Error(`Entry ${targetPath} not found`)));
            zipfile!.on('error', reject);
        });
    });
}

// ─── State ───
const ownerName = `sbowner${Date.now()}`;
let ownerToken = '';
let agentGaii = '';
let agentToken = '';
let agentPrivKey = '';
const agentName = 'bundle-test-agent';

console.log('\n=== AIMEAT Agent Skill Bundle E2E Test ===\n');

// ─── Setup ───
console.log('Setup -- Owner & Agent');

await test('Register owner', async () => {
    const owner = await registerOwner(BASE, ownerName);
    ownerToken = owner.token;
});

await test('Register agent', async () => {
    const { status, body } = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            name: agentName,
            owner: ownerName,
            capabilities: ['memory', 'tasks'],
        }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    agentGaii = body.data.agent.gaii;
    agentPrivKey = body.data.private_key;
    assert(typeof agentPrivKey === 'string', 'got agent private key');
});

await test('Agent auth token', async () => {
    agentToken = await getToken(agentGaii, agentPrivKey);
    assert(typeof agentToken === 'string' && agentToken.length > 0, 'got agent token');
});

// ─── Phase 1: Download ZIP bundle ───
console.log('\nPhase 1 -- Download ZIP Bundle');

await test('1. Hermes bundle returns ZIP with correct headers', async () => {
    const res = await rawFetch(`/v1/agents/${agentName}/skill-bundle?runtime=hermes`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(res.status === 200, `status ${res.status}`);
    assert(res.headers.get('content-type') === 'application/zip', `ct: ${res.headers.get('content-type')}`);
    assert(!!res.headers.get('x-bundle-version'), 'has X-Bundle-Version');
    assert(res.headers.get('x-bundle-runtime') === 'hermes', `runtime: ${res.headers.get('x-bundle-runtime')}`);
    assert(res.headers.get('content-disposition')?.includes('aimeat-hermes.zip') === true, 'filename');

    const buffer = Buffer.from(await res.arrayBuffer());
    const entries = await listZipEntries(buffer);
    assert(entries.includes('aimeat-hermes/SKILL.md'), 'has SKILL.md');
    assert(entries.includes('aimeat-hermes/references/api-overview.md'), 'has api-overview');
    assert(entries.includes('aimeat-hermes/references/task-lifecycle.md'), 'has task-lifecycle');
    assert(entries.includes('aimeat-hermes/references/message-protocol.md'), 'has message-protocol');
    assert(entries.includes('aimeat-hermes/references/telemetry-protocol.md'), 'has telemetry-protocol');
    assert(entries.includes('aimeat-hermes/references/capability-report.md'), 'has capability-report');
    assert(entries.includes('aimeat-hermes/references/error-protocol.md'), 'has error-protocol');
    assert(entries.includes('aimeat-hermes/scripts/poll-inbox.sh'), 'has poll-inbox');
    assert(entries.includes('aimeat-hermes/scripts/post-telemetry.sh'), 'has post-telemetry');
    assert(entries.includes('aimeat-hermes/scripts/test-connection.sh'), 'has test-connection');
    assert(entries.includes('aimeat-hermes/config/webhook-route.yaml'), 'has webhook-route');
    assert(entries.includes('aimeat-hermes/config/hooks.yaml'), 'has hooks');
});

await test('2. Generic bundle when runtime omitted', async () => {
    const res = await rawFetch(`/v1/agents/${agentName}/skill-bundle`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(res.status === 200, `status ${res.status}`);
    assert(res.headers.get('x-bundle-runtime') === 'generic', `runtime: ${res.headers.get('x-bundle-runtime')}`);
    assert(res.headers.get('content-disposition')?.includes('aimeat-agent.zip') === true, 'filename');

    const buffer = Buffer.from(await res.arrayBuffer());
    const entries = await listZipEntries(buffer);
    assert(entries.includes('aimeat-agent/SKILL.md'), 'has SKILL.md');
    assert(entries.includes('aimeat-agent/references/api-overview.md'), 'has api-overview');
    assert(!entries.some(e => e.includes('/scripts/')), 'no scripts');
    assert(!entries.some(e => e.includes('/config/')), 'no config');
});

await test('3. Unknown runtime falls back to generic', async () => {
    const res = await rawFetch(`/v1/agents/${agentName}/skill-bundle?runtime=unknown-platform`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(res.status === 200, `status ${res.status}`);
    assert(res.headers.get('x-bundle-runtime') === 'generic', `runtime: ${res.headers.get('x-bundle-runtime')}`);
});

await test('4. 404 for non-existent agent', async () => {
    const { status } = await json('/v1/agents/no-such-agent/skill-bundle?runtime=hermes', {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 404, `status ${status}`);
});

await test('5. Agent can download its own bundle', async () => {
    const res = await rawFetch(`/v1/agents/${agentName}/skill-bundle?runtime=hermes`, {
        headers: { Authorization: `Bearer ${agentToken}` },
    });
    assert(res.status === 200, `status ${res.status}`);
    assert(res.headers.get('content-type') === 'application/zip', 'is zip');
});

await test('6. ZIP contains agent-specific GAII in SKILL.md', async () => {
    const res = await rawFetch(`/v1/agents/${agentName}/skill-bundle?runtime=hermes`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const buffer = Buffer.from(await res.arrayBuffer());
    const skillMd = await readZipEntry(buffer, 'aimeat-hermes/SKILL.md');
    assert(skillMd.includes(agentName), 'SKILL.md contains agent name');
    assert(skillMd.includes(NODE_ID), 'SKILL.md contains node ID');
    // The three parts as the one address agent#owner@node; a bare '#' matched every markdown heading.
    assert(skillMd.includes(agentGaii), `SKILL.md does not carry the agent's GAII ${agentGaii}`);
});

await test('7. 401 without auth', async () => {
    const res = await rawFetch(`/v1/agents/${agentName}/skill-bundle?runtime=hermes`);
    assert(res.status === 401, `status ${res.status}`);
});

// ─── Phase 2: Version check endpoint ───
console.log('\nPhase 2 -- Version Check');

await test('8. Version info without downloading ZIP', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/skill-bundle/version?runtime=hermes`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}`);
    assert(body.ok === true, 'ok');
    assert(typeof body.data.version === 'string' && body.data.version.length === 12, `version: ${body.data.version}`);
    assert(body.data.runtime === 'hermes', `runtime: ${body.data.runtime}`);
    assert(body.data.bundle_name === 'aimeat-hermes', `bundle_name: ${body.data.bundle_name}`);
    assert(typeof body.data.generated_at === 'string', 'has generated_at');
});

await test('9. Version is stable for same agent config', async () => {
    const { body: body1 } = await json(`/v1/agents/${agentName}/skill-bundle/version?runtime=hermes`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const { body: body2 } = await json(`/v1/agents/${agentName}/skill-bundle/version?runtime=hermes`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(body1.data.version === body2.data.version, `v1=${body1.data.version} v2=${body2.data.version}`);
});

await test('10. Hermes and generic have different versions', async () => {
    const { body: hermesBody } = await json(`/v1/agents/${agentName}/skill-bundle/version?runtime=hermes`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const { body: genericBody } = await json(`/v1/agents/${agentName}/skill-bundle/version`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(hermesBody.data.version !== genericBody.data.version,
        `hermes=${hermesBody.data.version} generic=${genericBody.data.version}`);
});

await test('11. Version 404 for non-existent agent', async () => {
    const { status } = await json('/v1/agents/no-such-agent/skill-bundle/version', {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 404, `status ${status}`);
});

await test('12. Agent can check its own version', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/skill-bundle/version?runtime=hermes`, {
        headers: { Authorization: `Bearer ${agentToken}` },
    });
    assert(status === 200, `status ${status}`);
    assert(body.ok === true, 'ok');
});

// ─── Phase 3: Cross-access authorization ───
console.log('\nPhase 3 -- Cross-Access Authorization');

const otherOwnerName = `sbother${Date.now()}`;
let otherOwnerToken = '';
let otherAgentGaii = '';
let otherAgentToken = '';
let otherAgentPrivKey = '';
const otherAgentName = 'other-bundle-agent';

await test('Setup: register second owner + agent', async () => {
    const otherOwner = await registerOwner(BASE, otherOwnerName);
    otherOwnerToken = otherOwner.token;

    const agentRes = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${otherOwnerToken}` },
        body: JSON.stringify({ name: otherAgentName, owner: otherOwnerName, capabilities: ['memory'] }),
    });
    assert(agentRes.status === 201, `agent status ${agentRes.status}`);
    otherAgentGaii = agentRes.body.data.agent.gaii;
    otherAgentPrivKey = agentRes.body.data.private_key;
    otherAgentToken = await getToken(otherAgentGaii, otherAgentPrivKey);
});

await test('13. Owner B cannot access Owner A\'s agent bundle (404)', async () => {
    const { status } = await json(`/v1/agents/${agentName}/skill-bundle?runtime=hermes`, {
        headers: { Authorization: `Bearer ${otherOwnerToken}` },
    });
    assert(status === 404, `expected 404, got ${status}`);
});

await test('14. Agent B cannot download Agent A\'s bundle (403)', async () => {
    const res = await rawFetch(`/v1/agents/${agentName}/skill-bundle?runtime=hermes`, {
        headers: { Authorization: `Bearer ${otherAgentToken}` },
    });
    assert(res.status === 403, `expected 403, got ${res.status}`);
});

await test('15. Owner B cannot check version for Owner A\'s agent (404)', async () => {
    const { status } = await json(`/v1/agents/${agentName}/skill-bundle/version?runtime=hermes`, {
        headers: { Authorization: `Bearer ${otherOwnerToken}` },
    });
    assert(status === 404, `expected 404, got ${status}`);
});

await test('16. Agent B cannot check version for Agent A\'s bundle (403)', async () => {
    const { status } = await json(`/v1/agents/${agentName}/skill-bundle/version?runtime=hermes`, {
        headers: { Authorization: `Bearer ${otherAgentToken}` },
    });
    assert(status === 403, `expected 403, got ${status}`);
});

// ─── Phase 4: Update notice ───
console.log('\nPhase 4 -- Update Notice');

await test('17. Owner tells the agent to install the current bundle; the notice is in its message log', async () => {
    const ver = await json(`/v1/agents/${agentName}/skill-bundle/version?runtime=hermes`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const { status, body } = await json(`/v1/agents/${agentName}/skill-bundle/update`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ runtime: 'hermes' }),
    });
    assert(status === 200, `expected 200, got ${status}: ${JSON.stringify(body.error)}`);
    assert(body.data.notified === true, 'notified');
    assert(body.data.version === ver.body.data.version, `the notice names the current version ${ver.body.data.version}, got ${body.data.version}`);
    assert(body.data.webhook === false, 'no webhook is set, so the notice waits in the inbox');
    const log = await json(`/v1/agents/${agentName}/messages`, {
        headers: { Authorization: `Bearer ${agentToken}` },
    });
    const items = log.body.data?.messages ?? log.body.data?.items ?? log.body.data ?? [];
    const notice = (Array.isArray(items) ? items : []).find((m: any) => m.id === body.data.message_id);
    assert(!!notice, `the agent reads the notice in its log: ${JSON.stringify(log.body).slice(0, 300)}`);
    assert(notice.direction === 'inbound', `inbound, got ${notice.direction}`);
    assert(String(notice.content).includes(body.data.version) && String(notice.content).includes('/skill-bundle?runtime=hermes'),
        `the notice names the version and the download: ${notice.content}`);
});

await test('18. The agent itself cannot send the notice (403)', async () => {
    const { status } = await json(`/v1/agents/${agentName}/skill-bundle/update`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentToken}` },
    });
    assert(status === 403, `expected 403, got ${status}`);
    const log = await json(`/v1/agents/${agentName}/messages`, { headers: { Authorization: `Bearer ${agentToken}` } });
    assert(JSON.stringify(log.body.data).split('/skill-bundle?runtime=').length === 2, 'only the notice of the owner is in the log');
});

await test('19. Owner B cannot reach Owner A\'s agent with the notice (404)', async () => {
    const { status } = await json(`/v1/agents/${agentName}/skill-bundle/update`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${otherOwnerToken}` },
    });
    assert(status === 404, `expected 404, got ${status}`);
});

await test('20. Agent B cannot send Agent A the notice (403)', async () => {
    const { status } = await json(`/v1/agents/${agentName}/skill-bundle/update`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${otherAgentToken}` },
    });
    assert(status === 403, `expected 403, got ${status}`);
    const log = await json(`/v1/agents/${agentName}/messages`, { headers: { Authorization: `Bearer ${agentToken}` } });
    assert(JSON.stringify(log.body.data).split('/skill-bundle?runtime=').length === 2, 'only the notice of the owner is in the log');
});

// ─── Cleanup ───
console.log('\nCleanup');

await test('Cascade-delete second owner', async () => {
    const { status, body } = await json(`/v1/owners/${encodeURIComponent(otherOwnerName)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${otherOwnerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
});

await test('Cascade-delete owner', async () => {
    const { status, body } = await json(`/v1/owners/${encodeURIComponent(ownerName)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
});

// ─── Summary ───
console.log(`\n${'='.repeat(50)}`);
console.log(`Agent Skill Bundle E2E: ${passed} passed, ${failed} failed (${passed + failed} total)`);
console.log('='.repeat(50));
process.exit(failed > 0 ? 1 : 0);
