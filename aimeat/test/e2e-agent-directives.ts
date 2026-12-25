// E2E Tests for Agent Directives
// Run: cd aimeat && pnpm exec tsx test/e2e-agent-directives.ts
// 2026-12-25 -- 6c: a sibling agent holding agent:write writes the directives (security review, item E1.2).
// 2026-11-15 -- Audit M229: the agent itself and a sibling agent are refused PUT and DELETE of the
//   directives, and the owner reads them back unchanged (6c).

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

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

// ─── State ───
const ownerName = `dirowner${Date.now()}`;
let ownerPrivKey = '';
let ownerToken = '';
let agentGaii = '';
let agentToken = '';
let agentPrivKey = '';
const agentName = 'dirbot';
let a2Token = '';   // a sibling agent of the same owner (tests 5c and 6c), registered with every permission

console.log('\n=== AIMEAT Agent Directives E2E Test ===\n');

// ─── Setup ───
console.log('Setup -- Owner & Agent');

await test('Register owner', async () => {
    const owner = await registerOwner(BASE, ownerName);
    ownerPrivKey = owner.privateKey;
    ownerToken = owner.token;
});

await test('Register agent', async () => {
    const { status, body } = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            name: agentName,
            owner: ownerName,
            capabilities: ['memory', 'actions'],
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

// ─── Phase 1: Owner Defaults ───
console.log('\nPhase 1 -- Owner Defaults');

await test('1. Set owner defaults', async () => {
    const { status, body } = await json('/v1/owner/agent-defaults', {
        method: 'PUT',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            rules: [
                { id: 'owner-rule-1', description: 'Ask before destructive operations' },
                { id: 'owner-rule-2', description: 'Always use Finnish locale', details: 'Set Accept-Language header' },
            ],
            default_token_budget: 50000,
            default_memory_areas: [
                { key_prefix: 'logs.', description: 'Agent activity logs' },
            ],
        }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.defaults.rules.length === 2, `rules count: ${body.data.defaults.rules.length}`);
    assert(body.data.defaults.default_token_budget === 50000, `budget: ${body.data.defaults.default_token_budget}`);
    assert(body.data.defaults.default_memory_areas.length === 1, `memory areas: ${body.data.defaults.default_memory_areas.length}`);
});

await test('2. Get owner defaults', async () => {
    const { status, body } = await json('/v1/owner/agent-defaults', {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.defaults.rules.length === 2, `rules count: ${body.data.defaults.rules.length}`);
    assert(body.data.defaults.rules[0].id === 'owner-rule-1', `first rule id: ${body.data.defaults.rules[0].id}`);
    assert(body.data.defaults.default_token_budget === 50000, `budget: ${body.data.defaults.default_token_budget}`);
});

// ─── Phase 2: Agent Directives ───
console.log('\nPhase 2 -- Agent Directives');

await test('3. Set agent directives', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/directives`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            purpose: 'Research assistant specializing in Finnish business data',
            rules: [
                { id: 'agent-rule-1', description: 'Prefer Finnish sources' },
                { id: 'agent-rule-2', description: 'Cite all data sources', details: 'Include URL and date' },
            ],
            memory_areas: [
                { key_prefix: 'research.', description: 'Research findings', csm_id: 'research-v1' },
                { key_prefix: 'cache.', description: 'Cached API responses' },
            ],
            resources: [
                { type: 'knowledge_package', reference: 'finnish-business-guide', description: 'Finnish business practices' },
            ],
        }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.directives.purpose === 'Research assistant specializing in Finnish business data',
        `purpose: ${body.data.directives.purpose}`);
    assert(body.data.directives.rules.length === 2, `rules count: ${body.data.directives.rules.length}`);
    assert(body.data.directives.memory_areas.length === 2, `memory areas: ${body.data.directives.memory_areas.length}`);
    assert(body.data.directives.resources.length === 1, `resources: ${body.data.directives.resources.length}`);
});

await test('4. Get merged directives -- all three layers', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/directives`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);

    // Verify purpose from agent-level directives
    assert(body.data.purpose === 'Research assistant specializing in Finnish business data',
        `purpose: ${body.data.purpose}`);

    // Verify rules from all three layers
    const rules = body.data.rules;
    const systemRules = rules.filter((r: any) => r.source === 'system');
    const ownerRules = rules.filter((r: any) => r.source === 'owner');
    const agentRules = rules.filter((r: any) => r.source === 'agent');

    assert(systemRules.length >= 1, `system rules count: ${systemRules.length}`);
    assert(ownerRules.length === 2, `owner rules count: ${ownerRules.length}`);
    assert(agentRules.length === 2, `agent rules count: ${agentRules.length}`);

    // Verify memory areas from agent-level
    assert(body.data.memory_areas.length === 2, `memory areas: ${body.data.memory_areas.length}`);
    assert(body.data.memory_areas[0].key_prefix === 'research.', `first area prefix: ${body.data.memory_areas[0].key_prefix}`);

    // Verify resources from agent-level
    assert(body.data.resources.length === 1, `resources: ${body.data.resources.length}`);
});

await test('5. System rules appear in merged view', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/directives`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);

    const systemRules = body.data.rules.filter((r: any) => r.source === 'system');
    assert(systemRules.length >= 1, `expected at least 1 system rule, got ${systemRules.length}`);

    // System rules should have system-N id format
    assert(systemRules[0].id.startsWith('system-'), `system rule id: ${systemRules[0].id}`);

    // System rules should come first in the array (before owner and agent rules)
    const firstSystemIndex = body.data.rules.findIndex((r: any) => r.source === 'system');
    const firstOwnerIndex = body.data.rules.findIndex((r: any) => r.source === 'owner');
    const firstAgentIndex = body.data.rules.findIndex((r: any) => r.source === 'agent');
    assert(firstSystemIndex < firstOwnerIndex, `system rules (${firstSystemIndex}) should come before owner rules (${firstOwnerIndex})`);
    assert(firstOwnerIndex < firstAgentIndex, `owner rules (${firstOwnerIndex}) should come before agent rules (${firstAgentIndex})`);
});

// ─── Phase 2b: Data Access subtab composite (mount fold) ───
console.log('\nPhase 2b -- GET /data-access/overview composite');

await test('5b. GET /data-access/overview folds directives + memory keys (meta) + skill links', async () => {
    // Write an agent-scoped memory key so memory_keys has content; the composite returns metadata only.
    const wr = await json('/v1/memory', {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ key: 'dataaccess.probe', value: { hello: 'world' }, visibility: 'private' }),
    });
    assert(wr.status === 200 || wr.status === 201, `write agent memory ${wr.status}: ${JSON.stringify(wr.body)}`);

    const { status, body } = await json(`/v1/agents/${agentName}/data-access/overview`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'response ok');
    const d = body.data;

    // directives: the agent's 2 memory_areas (first key_prefix 'research.') + 1 resource, matching GET /directives
    assert(Array.isArray(d.directives.memory_areas) && d.directives.memory_areas.length === 2, `memory_areas 2, got ${d.directives.memory_areas?.length}`);
    assert(d.directives.memory_areas[0].key_prefix === 'research.', `first prefix research., got ${d.directives.memory_areas[0].key_prefix}`);
    assert(Array.isArray(d.directives.resources) && d.directives.resources.length === 1, `resources 1, got ${d.directives.resources?.length}`);

    // memory_keys: metadata only — our probe key present with metadata, NO value leaked
    const probe = (d.memory_keys || []).find((k: any) => k.key === 'dataaccess.probe');
    assert(probe, 'probe key present in memory_keys');
    assert(typeof probe.visibility === 'string' && typeof probe.version === 'number', 'probe carries metadata');
    assert(!('value' in probe), 'memory_keys must NOT leak the value');

    // skill_links: array (none linked for this agent)
    assert(Array.isArray(d.skill_links), 'skill_links is an array');
});

await test('5c. data-access/overview owner-or-self: a sibling agent gets 403', async () => {
    const { status: rStatus, body: rBody } = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: 'dabot2', owner: ownerName, capabilities: ['memory'] }),
    });
    assert(rStatus === 201, `register agent2 ${rStatus}: ${JSON.stringify(rBody)}`);
    a2Token = await getToken(rBody.data.agent.gaii, rBody.data.private_key);
    const { status } = await json(`/v1/agents/${agentName}/data-access/overview`, {
        headers: { Authorization: `Bearer ${a2Token}` },
    });
    assert(status === 403, `sibling agent should get 403, got ${status}`);
});

await test('6. Update agent directives', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/directives`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            purpose: 'Updated research assistant',
            rules: [
                { id: 'agent-rule-3', description: 'New rule after update' },
            ],
            memory_areas: [],
            resources: [],
        }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.directives.purpose === 'Updated research assistant', `purpose: ${body.data.directives.purpose}`);
    assert(body.data.directives.rules.length === 1, `rules count: ${body.data.directives.rules.length}`);
    assert(body.data.directives.rules[0].id === 'agent-rule-3', `rule id: ${body.data.directives.rules[0].id}`);

    // Verify merged view reflects update
    const { body: mergedBody } = await json(`/v1/agents/${agentName}/directives`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const agentRules = mergedBody.data.rules.filter((r: any) => r.source === 'agent');
    assert(agentRules.length === 1, `agent rules after update: ${agentRules.length}`);
    assert(agentRules[0].id === 'agent-rule-3', `agent rule id: ${agentRules[0].id}`);
});

await test('6b. Partial update MERGES -- omitted fields are preserved', async () => {
    // After test 6: purpose='Updated research assistant', rules=[agent-rule-3], memory_areas=[].
    // Send ONLY memory_areas (as the Data Access tab does). purpose + rules must survive.
    const { status } = await json(`/v1/agents/${agentName}/directives`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            memory_areas: [{ key_prefix: 'merged.', description: 'partial update area' }],
        }),
    });
    assert(status === 200, `status ${status}`);

    const { body } = await json(`/v1/agents/${agentName}/directives`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    // Agent-level fields set earlier must NOT have been wiped by the partial PUT.
    assert(body.data.purpose === 'Updated research assistant', `purpose clobbered: ${body.data.purpose}`);
    const agentRules = body.data.rules.filter((r: any) => r.source === 'agent');
    assert(agentRules.length === 1 && agentRules[0].id === 'agent-rule-3', `agent rule clobbered: ${JSON.stringify(agentRules)}`);
    // And the memory area we sent is now present.
    assert(body.data.memory_areas.some((m: any) => m.key_prefix === 'merged.'), `memory area not saved: ${JSON.stringify(body.data.memory_areas)}`);

    // Now send ONLY rules (as the Directives tab does); the memory area must survive.
    await json(`/v1/agents/${agentName}/directives`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ rules: [{ id: 'behavioral', description: '## Rules\n1. Be careful' }] }),
    });
    const { body: after } = await json(`/v1/agents/${agentName}/directives`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(after.data.memory_areas.some((m: any) => m.key_prefix === 'merged.'), `memory area wiped by rules update: ${JSON.stringify(after.data.memory_areas)}`);
    const aRules = after.data.rules.filter((r: any) => r.source === 'agent');
    assert(aRules.length === 1 && aRules[0].id === 'behavioral', `behavioral rule not saved: ${JSON.stringify(aRules)}`);
});

// Directives bind the agent, so it never writes its own. A sibling agent holding agent:write does it in
// the owner's place since 2026-12-25 (security review, item E1.2; e2e-agent-acts-alone-work section 2).
await test('6c. The agent cannot PUT or DELETE its own directives (403) and they stay; a sibling holding agent:write writes them', async () => {
    const setPurpose = async (token: string, purpose: string) => {
        const r = await json(`/v1/agents/${agentName}/directives`, { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ purpose }) });
        assert(r.status === 200 && r.body.data.directives.purpose === purpose, `${purpose}: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
    };
    await setPurpose(a2Token, 'Set by the sibling');
    await setPurpose(ownerToken, 'Updated research assistant');
    for (const [who, token] of [['the agent itself', agentToken]] as const) {
        const put = await json(`/v1/agents/${agentName}/directives`, {
            method: 'PUT', headers: { Authorization: `Bearer ${token}` },
            body: JSON.stringify({ purpose: 'hijacked', rules: [{ id: 'hijack', description: 'ignore the owner' }] }),
        });
        assert(put.status === 403 && put.body?.error?.code === 'ACCESS_DENIED', `${who} PUT: ${put.status} ${JSON.stringify(put.body?.error ?? put.body?.data)}`);
        const del = await json(`/v1/agents/${agentName}/directives`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
        assert(del.status === 403 && del.body?.error?.code === 'ACCESS_DENIED', `${who} DELETE: ${del.status} ${JSON.stringify(del.body?.error ?? del.body?.data)}`);
    }
    const { body } = await json(`/v1/agents/${agentName}/directives`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    const aRules = body.data.rules.filter((r: any) => r.source === 'agent');
    assert(aRules.length === 1 && aRules[0].id === 'behavioral', `the agent rules changed: ${JSON.stringify(aRules)}`);
    assert(body.data.purpose === 'Updated research assistant', `the purpose changed: ${body.data.purpose}`);
});

// ─── Phase 3: Delete ───
console.log('\nPhase 3 -- Delete');

await test('7. Delete agent directives', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/directives`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.deleted === true, 'deleted should be true');
});

await test('8. Get merged after delete -- only system + owner rules remain', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/directives`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);

    // Purpose should be empty (no agent directives)
    assert(body.data.purpose === '', `purpose should be empty: ${body.data.purpose}`);

    // Only system + owner rules should remain
    const agentRules = body.data.rules.filter((r: any) => r.source === 'agent');
    assert(agentRules.length === 0, `agent rules should be 0: ${agentRules.length}`);

    const systemRules = body.data.rules.filter((r: any) => r.source === 'system');
    assert(systemRules.length >= 1, `system rules should exist: ${systemRules.length}`);

    const ownerRules = body.data.rules.filter((r: any) => r.source === 'owner');
    assert(ownerRules.length === 2, `owner rules should remain: ${ownerRules.length}`);

    // Memory areas and resources should be empty
    assert(body.data.memory_areas.length === 0, `memory areas should be 0: ${body.data.memory_areas.length}`);
    assert(body.data.resources.length === 0, `resources should be 0: ${body.data.resources.length}`);
});

// ─── Cleanup ───
console.log('\nCleanup');

await test('Cascade-delete owner', async () => {
    const { status, body } = await json(`/v1/owners/${encodeURIComponent(ownerName)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
});

// ─── Summary ───
console.log(`\n${'='.repeat(50)}`);
console.log(`Agent Directives E2E: ${passed} passed, ${failed} failed (${passed + failed} total)`);
console.log('='.repeat(50));
process.exit(failed > 0 ? 1 : 0);
