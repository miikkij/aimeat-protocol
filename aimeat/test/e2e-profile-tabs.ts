/**
 * @file e2e-profile-tabs.ts
 * @description Every API call the profile tab components make, driven the way the tab drives it.
 *   A tab is an owner surface, so a probe that reaches it with an agent token proves the wrong
 *   thing, and several here did until the August 2026 audit took the owner's roles off agent JWTs.
 * @structure One block per tab, in the order the profile shows them, plus the onboarding gate and a
 *   cascade-delete cleanup at the end.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx \
 *   test/run-e2e-ci.ts --test=profile-tabs
 * @version-history
 *   2026-12-25 — Permissions, wallet, the second owner and the deletes are asserted, where an early return passed.
 *   2026-12-25 — Rule 2b: the agent's origin list is read back after the PUT.
 *   2026-12-24 — A sibling agent holding social:write deletes a post on its owner's board (security review, item
 *     32.6; Jouni, 2026-12-24); another owner's agent is refused as before.
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-12-15 — The uploaded and the pasted portfolio page are read back where GET /v1/portfolio/config
 *     points, which serves the stored page also while the page is off.
 *   2026-12-15 — Rule 2b: the memory update and delete, the knowledge import and clones (entries),
 *     the consent revoke, the app delete, the board subscription, the cortex lifecycle and the
 *     portfolio config are read back after each write.
 *   2026-11-15 — Audit M200: the allow_clone=false case imports its own catalogue-listed package and
 *     a second owner's clone must answer exactly 403 CLONE_DISABLED (no silent skip, no 404 accepted).
 *   v1.2.2 — 2026-10-16 — Deleting a board post: the author deletes and the post is gone on read,
 *     another owner's agent and a sibling are refused with 403 and the post stays, the board owner
 *     may delete another agent's post. The old test accepted 200, 403 or 500 (QA audit F7c-05).
 *   v1.2.1 — 2026-10-12 — The two catalogue services are published with toll_morsels, which node 4.0.0
 *     takes in place of the refused price_morsels (MORSEL_PRICE_REMOVED) and 3.x reads the same, so
 *     the work lifecycle tests no longer cascade. The agent's standard scopes include agent:read,
 *     which GET /v1/agents asks from 4.0.0 (SCOPE_DENIED without it).
 *   v1.2.0 — 2026-08-16 — August 2026 test-quality audit, five findings in this file, all of the same
 *     family: a status range or an echo accepted as proof. The work lifecycle asserted `status < 500`
 *     on all four transitions and read nothing back — the rating call had been answering 400 since
 *     the suite was written (it sent `rating: 5` against a positive/negative enum) and DELIVER had
 *     been answering 400 too (no `output` field), so the second half of the lifecycle never ran once.
 *     Transitions are now read back from GET /v1/work/:tc, the escrow settlement is read from the
 *     provider's wallet, and a requester, a provider and an uninvolved third agent are each refused
 *     the doors that are not theirs. The GDPR export asserted nothing about its content and was never
 *     requested by a stranger. The agent-scope PATCH accepted a 500 as success, so a no-op that
 *     echoed the requested scopes would have passed; it now re-reads the record and mints a fresh
 *     token to prove the narrowing bites. The app access code was set and cleared without ever
 *     fetching the app to see whether protection was in force.
 *   v1.1.0 — 2026-08-12 — Audit H-2 fallout in two tabs. Boards: the agent token created a PUBLIC
 *     board, which only an operator may do, and it worked because the token mint copied the owner's
 *     roles; it now asserts the refusal and creates the shared board a normal principal gets.
 *     Notifications: all three push routes were driven with the agent token under `status < 500`,
 *     which the new push:manage 403 passes, so the block reported green while proving nothing — it
 *     is the owner's session now, with the scope refusal and the per-device keying both asserted.
 *   v1.0.0 — earlier — Initial per-tab endpoint coverage.
 */

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { ownerSignIn } from './helpers/owner-login.js';
import { sameJson } from './helpers/same-json.js';

ed.hashes.sha512 = (m: Uint8Array) =>
    new Uint8Array(createHash('sha512').update(m).digest());

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

let passed = 0;
let failed = 0;
const failures: string[] = [];

async function test(name: string, fn: () => Promise<void>) {
    try {
        await fn();
        passed++;
        console.log(`  ✅ ${name}`);
    } catch (err: any) {
        failed++;
        const msg = `${name}: ${err.message}`;
        failures.push(msg);
        console.error(`  ❌ ${msg}`);
    }
}

function assert(cond: boolean, msg: string) {
    if (!cond) throw new Error(msg);
}

async function json(path: string, opts: RequestInit = {}): Promise<{ status: number; body: any; headers: Headers }> {
    const res = await fetch(`${BASE}${path}`, {
        ...opts,
        headers: { 'Content-Type': 'application/json', ...opts.headers },
    });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text(), _ct: ct };
    return { status: res.status, body, headers: res.headers };
}

async function authJson(path: string, token: string, opts: RequestInit = {}) {
    return json(path, { ...opts, headers: { Authorization: `Bearer ${token}`, ...opts.headers } });
}

async function signMsg(privateKeyB64: string, message: string): Promise<string> {
    const privKey = Buffer.from(privateKeyB64, 'base64');
    const sig = await ed.signAsync(new TextEncoder().encode(message), privKey);
    return Buffer.from(sig).toString('base64');
}

// ─── Setup: Register owner + agent ───
const ownerName = `profiletest${Date.now()}`;
let ownerPrivKey = '';
let ownerToken = '';
let agentGaii = '';
let agentPrivKey = '';
let agentToken = '';

console.log('\n=== AIMEAT Profile Tabs E2E Test ===\n');
console.log(`Server: ${BASE}`);
console.log(`Owner: ${ownerName}\n`);

console.log('Setup — Auth');

await test('Register owner (via GHII)', async () => {
    const { status, body } = await json('/v1/ghii', {
        method: 'POST',
        body: JSON.stringify({ username: ownerName, display_name: 'Profile E2E User', password: 'E2eTest123!' }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    ownerPrivKey = body.data.private_key;
    assert(typeof ownerPrivKey === 'string', 'got owner private key');
});

await test('Owner auth token', async () => {
    const { body } = await ownerSignIn(BASE, ownerName, 'E2eTest123!');
    assert(body.ok === true, `token: ${JSON.stringify(body.error)}`);
    ownerToken = body.data.token;
});

await test('Register agent', async () => {
    const { body } = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: 'profileagent', owner: ownerName, capabilities: ['memory', 'actions'] }),
    });
    assert(body.ok === true, `agent: ${JSON.stringify(body.error)}`);
    agentGaii = body.data.agent.gaii;
    agentPrivKey = body.data.private_key;
});

await test('Agent auth token', async () => {
    const timestamp = new Date().toISOString();
    const signature = await signMsg(agentPrivKey, agentGaii + timestamp);
    const { body } = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii: agentGaii, timestamp, signature }),
    });
    assert(body.ok === true, `agent token: ${JSON.stringify(body.error)}`);
    agentToken = body.data.token;
    // Audit H-2: an agent session is exactly ['agent']. This mint used to read the owner record and
    // add the owner's 'owner' and 'operator' roles, which cleared every requireRole('owner') door
    // with a token whose owner had granted it four memory scopes.
    assert(Array.isArray(body.data.roles) && body.data.roles.length === 1 && body.data.roles[0] === 'agent',
        `agent roles should be ['agent'], got ${JSON.stringify(body.data.roles)}`);
});

// ══════════════════════════════════════════════════════════════════
// TAB 1: Memory Tab
// ══════════════════════════════════════════════════════════════════
console.log('\n--- Memory Tab ---');

await test('POST /v1/memory — create entry', async () => {
    const { body } = await authJson('/v1/memory', agentToken, {
        method: 'POST',
        body: JSON.stringify({ key: 'test-entry', value: { hello: 'world' }, visibility: 'private' }),
    });
    assert(body.ok === true, `create: ${JSON.stringify(body.error)}`);
});

await test('GET /v1/memory — list entries', async () => {
    const { body } = await authJson('/v1/memory', agentToken);
    assert(body.ok === true, `list: ${JSON.stringify(body.error)}`);
    const items = body.data?.items || body.data;
    assert(Array.isArray(items), 'items is array');
    assert(items.some((e: any) => e.key === 'test-entry'), 'found test-entry');
});

await test('GET /v1/memory/search?q=hello — search memory', async () => {
    const { body } = await authJson('/v1/memory/search?q=hello', agentToken);
    assert(body.ok === true, `search: ${JSON.stringify(body.error)}`);
});

await test('PUT /v1/memory/test-entry — update entry', async () => {
    const { body } = await authJson('/v1/memory/test-entry', agentToken, {
        method: 'PUT',
        body: JSON.stringify({ value: { hello: 'updated' }, version: 1 }),
    });
    assert(body.ok === true, `update: ${JSON.stringify(body.error)}`);
    const back = await authJson('/v1/memory/test-entry', agentToken);
    assert(back.body.data?.value?.hello === 'updated', `read back: ${JSON.stringify(back.body.data?.value)}`);
});

await test('DELETE /v1/memory/test-entry — delete entry', async () => {
    const { body } = await authJson('/v1/memory/test-entry', agentToken, { method: 'DELETE' });
    assert(body.ok === true, `delete: ${JSON.stringify(body.error)}`);
    const gone = await authJson('/v1/memory/test-entry', agentToken);
    assert(gone.status === 404, `a deleted entry still reads: ${gone.status}`);
});

const fileContent = 'Hello file content';

await test('POST /v1/memory/files — upload public file', async () => {
    const content = Buffer.from(fileContent).toString('base64');
    const { body } = await authJson('/v1/memory/files', agentToken, {
        method: 'POST',
        body: JSON.stringify({ key: 'test-file.txt', content, mime_type: 'text/plain', visibility: 'public' }),
    });
    assert(body.ok === true, `upload: ${JSON.stringify(body.error)}`);
});

await test('GET /v1/memory/files — list files exposes owner_gaii', async () => {
    const { body } = await authJson('/v1/memory/files', agentToken);
    assert(body.ok === true, `list files: ${JSON.stringify(body.error)}`);
    const files = body.data?.files || body.data?.items || body.data;
    assert(Array.isArray(files), 'files is array');
    const f = files.find((x: any) => x.key === 'test-file.txt');
    assert(!!f, 'uploaded file present in list');
    // owner_gaii is required to build the public /v1/pub/:owner/:key URL the Copy URL button emits.
    assert(typeof f.owner_gaii === 'string' && f.owner_gaii.length > 0, `owner_gaii present: ${JSON.stringify(f)}`);
});

await test('GET /v1/pub/:owner/:key — public file loads anonymously (Copy URL link)', async () => {
    const { body: listBody } = await authJson('/v1/memory/files', agentToken);
    const files = listBody.data?.files || [];
    const f = files.find((x: any) => x.key === 'test-file.txt');
    const owner = f.owner_gaii as string;
    // No Authorization header — exactly what a pasted link / <img src> sends.
    const res = await fetch(`${BASE}/v1/pub/${encodeURIComponent(owner)}/${encodeURIComponent('test-file.txt')}`);
    assert(res.status === 200, `expected 200 anonymous, got ${res.status}`);
    const text = await res.text();
    assert(text === fileContent, `body mismatch: got "${text}"`);
});

await test('DELETE /v1/memory/files/test-file.txt — delete file', async () => {
    const { body } = await authJson('/v1/memory/files/test-file.txt', agentToken, { method: 'DELETE' });
    assert(body.ok === true, `delete file: ${JSON.stringify(body.error)}`);
});

await test('GET /v1/permissions/memory/test-key — get key permissions', async () => {
    const { status, body } = await authJson('/v1/permissions/memory/test-key', agentToken);
    assert(status === 200 && body.data.found === false && body.data.effective_rules.length === 0, `a key nobody wrote has no rules: ${status} ${JSON.stringify(body)}`);
});

// ══════════════════════════════════════════════════════════════════
// TAB 2: Wallet Tab
// ══════════════════════════════════════════════════════════════════
console.log('\n--- Wallet Tab ---');

await test('GET /v1/wallet — get balance', async () => {
    const { body } = await authJson('/v1/wallet', agentToken);
    assert(body.ok === true, `wallet: ${JSON.stringify(body.error)}`);
    assert(typeof body.data?.balance === 'number', 'has balance');
});

await test('GET /v1/wallet/transactions — list transactions', async () => {
    const { body } = await authJson('/v1/wallet/transactions?limit=10', agentToken);
    assert(body.ok === true, `transactions: ${JSON.stringify(body.error)}`);
    const txs = body.data?.transactions || body.data;
    assert(Array.isArray(txs), 'transactions is array');
});

await test('POST /v1/wallet/request — request morsels', async () => {
    const ask = () => authJson('/v1/wallet/request', agentToken, { method: 'POST', body: JSON.stringify({ amount: 10, reason: 'E2E test request' }) });
    const { status, body } = await ask();
    assert(status === 200 && body.data.granted === 10, `the first request of the day: ${status} ${JSON.stringify(body)}`);
    const again = await ask();
    assert(again.status === 409 && again.body.error?.code === 'ALREADY_GRANTED_TODAY', `the second one the same day: ${again.status} ${JSON.stringify(again.body)}`);
    assert((await authJson('/v1/wallet', agentToken)).body.data.balance === body.data.new_balance, 'the balance holds the first grant only');
});

// ══════════════════════════════════════════════════════════════════
// TAB 3: Services (Catalogue) Tab
// ══════════════════════════════════════════════════════════════════
console.log('\n--- Services Tab ---');

let serviceId = '';

await test('POST /v1/catalogue — publish service', async () => {
    const { body } = await authJson('/v1/catalogue', agentToken, {
        method: 'POST',
        body: JSON.stringify({
            display_name: 'E2E Test Service',
            description: 'A test service',
            category: 'utility',
            toll_morsels: 5,
            unit: 'call',
        }),
    });
    assert(body.ok === true, `publish: ${JSON.stringify(body.error)}`);
    serviceId = body.data?.action_id || body.data?.id || '';
    assert(typeof serviceId === 'string' && serviceId.length > 0, 'got service id');
});

await test('GET /v1/catalogue — browse all', async () => {
    const { body } = await json('/v1/catalogue');
    assert(body.ok === true, `browse: ${JSON.stringify(body.error)}`);
    const actions = body.data?.actions || body.data;
    assert(typeof actions === 'object', 'has data');
});

await test('GET /v1/catalogue?owner=... — list my services', async () => {
    const { body } = await authJson(`/v1/catalogue?owner=${encodeURIComponent(ownerName)}`, agentToken);
    assert(body.ok === true, `my services: ${JSON.stringify(body.error)}`);
});

await test('DELETE /v1/catalogue/:id — unpublish service', async () => {
    if (!serviceId) { assert(false, 'no service id to delete'); return; }
    const { body } = await authJson(`/v1/catalogue/${encodeURIComponent(serviceId)}`, agentToken, { method: 'DELETE' });
    assert(body.ok === true, `unpublish: ${JSON.stringify(body.error)}`);
});

// ══════════════════════════════════════════════════════════════════
// TAB 4: Work Tab
// ══════════════════════════════════════════════════════════════════
console.log('\n--- Work Tab ---');

await test('GET /v1/work/inbox — list inbox', async () => {
    const { body } = await authJson('/v1/work/inbox', agentToken);
    assert(body.ok === true, `inbox: ${JSON.stringify(body.error)}`);
});

await test('GET /v1/work/sent — list sent', async () => {
    const { body } = await authJson('/v1/work/sent', agentToken);
    assert(body.ok === true, `sent: ${JSON.stringify(body.error)}`);
});

// Work lifecycle: need 2 owners (requester + provider) to avoid SAME_OWNER_WORK
const owner2Name = `workprovider${Date.now()}`;
let owner2Token = '';
let agent2Gaii = '';
let agent2PrivKey = '';
let agent2Token = '';
let workServiceId = '';
let workTrackingCode = '';

await test('Register 2nd owner for work lifecycle', async () => {
    const { status, body } = await json('/v1/ghii', {
        method: 'POST',
        body: JSON.stringify({ username: owner2Name, display_name: 'Work Provider', password: 'Provider123!' }),
    });
    assert(status === 201, `owner2: ${JSON.stringify(body)}`);
});

await test('Owner2 auth token', async () => {
    const { body } = await ownerSignIn(BASE, owner2Name, 'Provider123!');
    assert(body.ok === true, `owner2 token: ${JSON.stringify(body.error)}`);
    owner2Token = body.data.token;
});

await test('Register provider agent (owner2)', async () => {
    const { body } = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner2Token}` },
        body: JSON.stringify({ name: 'workprovider', owner: owner2Name, capabilities: ['memory', 'actions'] }),
    });
    assert(body.ok === true, `agent2: ${JSON.stringify(body.error)}`);
    agent2Gaii = body.data.agent.gaii;
    agent2PrivKey = body.data.private_key;
});

await test('Agent2 auth token', async () => {
    const timestamp = new Date().toISOString();
    const signature = await signMsg(agent2PrivKey, agent2Gaii + timestamp);
    const { body } = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii: agent2Gaii, timestamp, signature }),
    });
    assert(body.ok === true, `agent2 token: ${JSON.stringify(body.error)}`);
    agent2Token = body.data.token;
});

await test('POST /v1/catalogue — publish service (agent2 as provider)', async () => {
    const { body } = await authJson('/v1/catalogue', agent2Token, {
        method: 'POST',
        body: JSON.stringify({
            display_name: 'E2E Work Service',
            description: 'Service for work lifecycle test',
            category: 'utility',
            toll_morsels: 1,
            unit: 'call',
        }),
    });
    assert(body.ok === true, `publish work svc: ${JSON.stringify(body.error)}`);
    workServiceId = body.data?.action_id || body.data?.id || '';
});

await test('POST /v1/work/request — create work item (agent1 → agent2)', async () => {
    if (!workServiceId || !agent2Gaii) { assert(false, 'no service or agent2'); return; }
    const { status, body } = await authJson('/v1/work/request', agentToken, {
        method: 'POST',
        body: JSON.stringify({ action_id: workServiceId, provider_gaii: agent2Gaii, input: { task: 'E2E test task' } }),
    });
    assert(body.ok === true || status === 201, `work request: ${JSON.stringify(body.error)}`);
    workTrackingCode = body.data?.tracking_code || '';
    assert(typeof workTrackingCode === 'string' && workTrackingCode.length > 0, 'got tracking code');
});

// The four transitions used to assert only `status < 500`, which a 400, a 403 and a 409 all pass.
// The rating call had in fact been failing since the suite was written: it sent `rating: 5` while
// WorkRatingSchema is z.enum(['positive','negative']), so the route answered 400 VALIDATION_ERROR
// and the test reported green. Each transition is now read back from GET /v1/work/:tc, and the
// escrow the delivery settles is read from the provider's wallet.
async function workStatus(): Promise<string> {
    const { body } = await authJson(`/v1/work/${workTrackingCode}`, agent2Token);
    return body.data?.status ?? body.data?.work?.status ?? '';
}
async function balanceOf(token: string): Promise<number> {
    const { body } = await authJson('/v1/wallet', token);
    return Number(body.data?.balance ?? -1);
}

// A tracking code is the only thing these routes take, so who is holding it is the whole gate.
// Every call in this suite was made by the correct party; no third principal had ever been tried.
let agent3Token = '';

await test('Setup — a third agent, party to nothing', async () => {
    const reg = await authJson('/v1/agents', ownerToken, {
        method: 'POST', body: JSON.stringify({ name: 'bystander', owner: ownerName, capabilities: ['actions'] }),
    });
    assert(reg.body.ok === true, `create the third agent: ${JSON.stringify(reg.body.error)}`);
    const gaii = reg.body.data.agent.gaii as string;
    const timestamp = new Date().toISOString();
    const signature = await signMsg(reg.body.data.private_key, gaii + timestamp);
    const { body } = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp, signature }) });
    assert(body.ok === true, `third agent token: ${JSON.stringify(body.error)}`);
    agent3Token = body.data.token;
});

await test('Only the PROVIDER can accept, deliver or reject → everyone else 403', async () => {
    if (!workTrackingCode) { assert(false, 'no tracking code'); return; }
    for (const [who, token] of [['the requester', agentToken], ['a bystander', agent3Token]] as const) {
        for (const door of ['accept', 'deliver', 'reject']) {
            const { status, body } = await authJson(`/v1/work/${workTrackingCode}/${door}`, token, {
                method: 'POST', body: JSON.stringify(door === 'deliver' ? { output: { result: 'stolen' } } : {}),
            });
            assert(status === 403, `${who} on ${door}: expected 403, got ${status}: ${JSON.stringify(body.error)}`);
        }
    }
    assert(await workStatus() === 'pending', 'the work item is untouched by the refusals');
});

await test('POST /v1/work/:tc/accept — accept work (provider) → 200 and the item says accepted', async () => {
    if (!workTrackingCode) { assert(false, 'no tracking code'); return; }
    const { status, body } = await authJson(`/v1/work/${workTrackingCode}/accept`, agent2Token, { method: 'POST' });
    assert(status === 200, `accept: status ${status}: ${JSON.stringify(body.error)}`);
    assert(await workStatus() === 'accepted', 'the work item moved to accepted');
});

await test('POST /v1/work/:tc/deliver — deliver work (provider) → 200, delivered, and the escrow settles', async () => {
    if (!workTrackingCode) { assert(false, 'no tracking code'); return; }
    const before = await balanceOf(agent2Token);
    const { status, body } = await authJson(`/v1/work/${workTrackingCode}/deliver`, agent2Token, {
        method: 'POST',
        body: JSON.stringify({ output: { result: 'E2E delivery result', notes: 'Completed by test' } }),
    });
    assert(status === 200, `deliver: status ${status}: ${JSON.stringify(body.error)}`);
    assert(await workStatus() === 'delivered', 'the work item moved to delivered');
    const after = await balanceOf(agent2Token);
    assert(after > before, `the provider must be paid on delivery: ${before} → ${after}`);
});

await test('Only the REQUESTER can rate → the provider and a bystander 403', async () => {
    if (!workTrackingCode) { assert(false, 'no tracking code'); return; }
    for (const [who, token] of [['the provider', agent2Token], ['a bystander', agent3Token]] as const) {
        const { status, body } = await authJson(`/v1/work/${workTrackingCode}/rate`, token, {
            method: 'POST', body: JSON.stringify({ rating: 'positive', comment: 'not mine to give' }),
        });
        assert(status === 403, `${who} rating: expected 403, got ${status}: ${JSON.stringify(body.error)}`);
    }
    assert(await workStatus() === 'delivered', 'the work item is still awaiting its own requester');
});

await test('POST /v1/work/:tc/rate — rate work (requester) → 200 and the item says rated', async () => {
    if (!workTrackingCode) { assert(false, 'no tracking code'); return; }
    const { status, body } = await authJson(`/v1/work/${workTrackingCode}/rate`, agentToken, {
        method: 'POST',
        body: JSON.stringify({ rating: 'positive', comment: 'Great work' }),
    });
    assert(status === 200, `rate: status ${status}: ${JSON.stringify(body.error)}`);
    assert(await workStatus() === 'rated', 'the work item moved to rated');
});

// Work rejection test (create another work item)
let rejectTrackingCode = '';

await test('POST /v1/work/request — create work for rejection test', async () => {
    if (!workServiceId || !agent2Gaii) { assert(false, 'no service or agent2'); return; }
    const { status, body } = await authJson('/v1/work/request', agentToken, {
        method: 'POST',
        body: JSON.stringify({ action_id: workServiceId, provider_gaii: agent2Gaii, input: { task: 'Reject this' } }),
    });
    assert(body.ok === true || status === 201, `work request 2: ${JSON.stringify(body.error)}`);
    rejectTrackingCode = body.data?.tracking_code || '';
});

await test('POST /v1/work/:tc/reject — reject work (provider)', async () => {
    if (!rejectTrackingCode) { assert(false, 'no tracking code for reject'); return; }
    const { status, body } = await authJson(`/v1/work/${rejectTrackingCode}/reject`, agent2Token, {
        method: 'POST',
        body: JSON.stringify({ reason: 'E2E reject test' }),
    });
    assert(status === 200 && body.data?.status === 'cancelled', `reject: status ${status}: ${JSON.stringify(body)}`);
    const read = await authJson(`/v1/work/${rejectTrackingCode}`, agentToken);
    assert(read.body.data?.status === 'cancelled', `the requester reads it cancelled: ${JSON.stringify(read.body)}`);
});

// Cleanup work service
await test('DELETE /v1/catalogue/:id — cleanup work service', async () => {
    if (!workServiceId) return;
    await authJson(`/v1/catalogue/${encodeURIComponent(workServiceId)}`, agentToken, { method: 'DELETE' });
});

// ══════════════════════════════════════════════════════════════════
// TAB 5: Knowledge Tab
// ══════════════════════════════════════════════════════════════════
console.log('\n--- Knowledge Tab ---');

await test('GET /v1/templates/knowledge-packager-human — human prompt', async () => {
    const { body } = await authJson('/v1/templates/knowledge-packager-human', agentToken);
    assert(body.ok === true, `human prompt: ${JSON.stringify(body.error)}`);
    assert(typeof body.data?.prompt === 'string', 'has prompt text');
});

await test('GET /v1/templates/knowledge-packager-agent — agent prompt', async () => {
    const { body } = await authJson('/v1/templates/knowledge-packager-agent', agentToken);
    assert(body.ok === true, `agent prompt: ${JSON.stringify(body.error)}`);
    assert(typeof body.data?.prompt === 'string', 'has prompt text');
});

await test('POST /v1/knowledge/import — import AI chat format package', async () => {
    const { body } = await authJson('/v1/knowledge/import', agentToken, {
        method: 'POST',
        body: JSON.stringify({
            package: {
                aimeat_knowledge_package: true,
                id: 'e2e-test-pkg',
                title: 'E2E Test Package',
                description: 'Testing import',
                content_type: 'research',
                language: 'en',
                tags: ['e2e', 'test'],
                entries: [
                    { key: 'finding-one', value: 'First finding content here', visibility: 'private' },
                    { key: 'finding-two', value: 'Second finding content', visibility: 'private' },
                ],
            },
            overrides: { catalog_listed: false },
        }),
    });
    assert(body.ok === true, `import: ${JSON.stringify(body.error)}`);
    assert(body.data?.package_id, 'has package_id');
    assert(body.data?.entries_created === 2, `expected 2 entries, got ${body.data?.entries_created}`);
    const read = await authJson(`/v1/knowledge/${encodeURIComponent(body.data.package_id)}/entries`, agentToken);
    const values = (read.body.data?.entries ?? []).map((e: any) => e.value);
    assert(values.length === 2 && values.includes('First finding content here'), `entries read back: ${JSON.stringify(values)}`);
});

await test('POST /v1/knowledge/import — full manifest format', async () => {
    const { body } = await authJson('/v1/knowledge/import', agentToken, {
        method: 'POST',
        body: JSON.stringify({
            package: {
                type: 'knowledge-package',
                name: 'E2E Full Manifest',
                version: '1.0.0',
                author: ownerName,
                content_type: 'document',
                language: 'en',
                tags: ['e2e'],
                synthesis: { level: 'original', description: 'Test' },
                sharing: { catalog_listed: false, allow_clone: false, morsel_price: 0 },
                entries: [
                    { key: 'doc-1', title: 'Document One', value: 'Full manifest entry', visibility: 'private' },
                ],
            },
            overrides: {},
        }),
    });
    assert(body.ok === true, `import full: ${JSON.stringify(body.error)}`);
    assert(body.data?.package_id, 'has package_id');
});

await test('GET /v1/memory?prefix=packages/&tags=knowledge-package — list my packages', async () => {
    const { body } = await authJson('/v1/memory?prefix=packages/&tags=knowledge-package', agentToken);
    assert(body.ok === true, `list packages: ${JSON.stringify(body.error)}`);
    const entries = body.data?.entries || body.data?.items || body.data;
    assert(Array.isArray(entries), 'entries is array');
    assert(entries.length >= 2, `expected >=2 packages, got ${entries.length}`);
});

await test('GET /v1/catalogue/knowledge — discover packages', async () => {
    const { body } = await authJson('/v1/catalogue/knowledge', agentToken);
    assert(body.ok === true, `discover: ${JSON.stringify(body.error)}`);
});

// Import a clonable package for clone test
let clonablePackageId = '';

await test('POST /v1/knowledge/import — import clonable package', async () => {
    const { body } = await authJson('/v1/knowledge/import', agentToken, {
        method: 'POST',
        body: JSON.stringify({
            package: {
                type: 'knowledge-package',
                name: 'E2E Clonable Package',
                version: '1.0.0',
                author: ownerName,
                content_type: 'research',
                language: 'en',
                tags: ['e2e', 'clonable'],
                synthesis: { level: 'original', description: 'Clonable test' },
                sharing: { catalog_listed: true, allow_clone: true, morsel_price: 0 },
                entries: [
                    { key: 'clone-entry', title: 'Clone Me', value: 'This should be cloneable', visibility: 'public' },
                ],
            },
            overrides: {},
        }),
    });
    assert(body.ok === true, `import clonable: ${JSON.stringify(body.error)}`);
    clonablePackageId = body.data?.package_id || '';
    assert(clonablePackageId.length > 0, 'got clonable package_id');
});

await test('GET /v1/knowledge/:id/export — export package', async () => {
    if (!clonablePackageId) { assert(false, 'no package to export'); return; }
    const { status, body } = await authJson(`/v1/knowledge/${encodeURIComponent(clonablePackageId)}/export`, agentToken);
    // Export may return envelope (ok:true) or raw export object (aimeat_knowledge_package:true)
    assert(status === 200, `export: status ${status}`);
    assert(body.ok === true || body.aimeat_knowledge_package === true || body.package, 'has export data');
});

await test('POST /v1/knowledge/:id/clone — clone package (allow_clone=true)', async () => {
    if (!clonablePackageId) { assert(false, 'no package to clone'); return; }
    const { body } = await authJson(`/v1/knowledge/${encodeURIComponent(clonablePackageId)}/clone`, agentToken, {
        method: 'POST',
        body: JSON.stringify({ target_prefix: 'cloned' }),
    });
    assert(body.ok === true, `clone: ${JSON.stringify(body.error)}`);
    assert(body.data?.cloned_package_id, 'got cloned_package_id');
    const read = await authJson(`/v1/knowledge/${encodeURIComponent(body.data.cloned_package_id)}/entries`, agentToken);
    assert(read.status === 200 && (read.body.data?.entries ?? []).length > 0, `clone read back: ${read.status} ${JSON.stringify(read.body.data?.entries)}`);
});

await test('POST /v1/knowledge/:id/clone — clone with allow_clone=false should 403', async () => {
    // A catalogue-listed package whose author turned cloning off, cloned by ANOTHER owner (audit M200):
    // its manifest is public, so the refusal can only come from the allow_clone check, not from a 404.
    const imp = await authJson('/v1/knowledge/import', agentToken, {
        method: 'POST',
        body: JSON.stringify({ package: { type: 'knowledge-package', name: 'E2E No Clone', version: '1.0.0', author: ownerName,
            content_type: 'research', language: 'en', tags: ['e2e', 'no-clone'], synthesis: { level: 'original', description: 'No clone' },
            sharing: { catalog_listed: true, allow_clone: false, morsel_price: 0 },
            entries: [{ key: 'noclone-entry', title: 'Keep', value: 'Not cloneable', visibility: 'public' }] }, overrides: {} }),
    });
    const nonClonableId = imp.body.data?.package_id || '';
    assert(imp.body.ok === true && nonClonableId.length > 0, `import non-clonable: ${JSON.stringify(imp.body.error)}`);
    const { status, body } = await authJson(`/v1/knowledge/${encodeURIComponent(nonClonableId)}/clone`, owner2Token, {
        method: 'POST',
        body: JSON.stringify({ target_prefix: 'should-fail' }),
    });
    assert(status === 403 && body.error?.code === 'CLONE_DISABLED', `expected 403 CLONE_DISABLED, got ${status}: ${JSON.stringify(body)}`);
});

// Test default allow_clone behavior — catalog_listed should imply allow_clone
let defaultClonePackageId = '';
await test('POST /v1/knowledge/import — catalog_listed=true defaults allow_clone=true', async () => {
    const { body } = await authJson('/v1/knowledge/import', agentToken, {
        method: 'POST',
        body: JSON.stringify({
            package: {
                type: 'knowledge-package',
                name: 'E2E Default Clone Test',
                version: '1.0.0',
                content_type: 'document',
                language: 'en',
                tags: ['e2e', 'default-clone'],
                entries: [
                    { key: 'default-entry', title: 'Default Clone', value: 'Should be clonable by default', visibility: 'public' },
                ],
            },
            overrides: { catalog_listed: true },
        }),
    });
    assert(body.ok === true, `import default clone: ${JSON.stringify(body.error)}`);
    defaultClonePackageId = body.data?.package_id || '';
    assert(defaultClonePackageId.length > 0, 'got package_id');
});

await test('POST /v1/knowledge/:id/clone — clone catalog-listed package (default allow_clone)', async () => {
    if (!defaultClonePackageId) { assert(false, 'no package to clone'); return; }
    const { body } = await authJson(`/v1/knowledge/${encodeURIComponent(defaultClonePackageId)}/clone`, agentToken, {
        method: 'POST',
        body: JSON.stringify({ target_prefix: 'default-cloned' }),
    });
    assert(body.ok === true, `clone default: ${JSON.stringify(body.error)}`);
    assert(body.data?.cloned_package_id, 'got cloned_package_id');
    const read = await authJson(`/v1/knowledge/${encodeURIComponent(body.data.cloned_package_id)}/entries`, agentToken);
    assert(read.status === 200 && (read.body.data?.entries ?? []).length > 0, `clone read back: ${read.status} ${JSON.stringify(read.body.data?.entries)}`);
    // Clean up
    const manifestKey = `packages/${defaultClonePackageId}/manifest`;
    await authJson(`/v1/memory/${encodeURIComponent(manifestKey)}`, agentToken, { method: 'DELETE' });
    const entryKey = `packages/${defaultClonePackageId}/default-entry`;
    await authJson(`/v1/memory/${encodeURIComponent(entryKey)}`, agentToken, { method: 'DELETE' });
});

await test('POST /v1/knowledge/import — import with owner token (regression: was 403)', async () => {
    const { body } = await authJson('/v1/knowledge/import', ownerToken, {
        method: 'POST',
        body: JSON.stringify({
            package: {
                aimeat_knowledge_package: true,
                id: 'e2e-owner-import',
                title: 'Owner Import Test',
                content_type: 'document',
                language: 'en',
                tags: ['e2e'],
                entries: [
                    { key: 'owner-entry', value: 'Imported via owner token', visibility: 'private' },
                ],
            },
            overrides: { catalog_listed: false },
        }),
    });
    assert(body.ok === true, `owner import: ${JSON.stringify(body.error)}`);
    const read = await authJson(`/v1/knowledge/${encodeURIComponent(body.data.package_id)}/entries`, ownerToken);
    assert((read.body.data?.entries ?? []).some((e: any) => e.value === 'Imported via owner token'), `owner import read back: ${read.status} ${JSON.stringify(read.body.data?.entries)}`);
});

// Delete a knowledge package (via memory API — delete manifest + entries)
await test('DELETE knowledge package — delete via memory API', async () => {
    if (!clonablePackageId) { assert(false, 'no package to delete'); return; }
    const manifestKey = `packages/${clonablePackageId}/manifest`;
    const { body } = await authJson(`/v1/memory/${encodeURIComponent(manifestKey)}`, agentToken, { method: 'DELETE' });
    assert(body.ok === true, `delete manifest: ${JSON.stringify(body.error)}`);
    // Also delete entries
    const entryKey = `packages/${clonablePackageId}/clone-entry`;
    await authJson(`/v1/memory/${encodeURIComponent(entryKey)}`, agentToken, { method: 'DELETE' });
});

// ══════════════════════════════════════════════════════════════════
// TAB 6: Agents Tab
// ══════════════════════════════════════════════════════════════════
console.log('\n--- Agents Tab ---');

await test('GET /v1/agents — list agents', async () => {
    const { body } = await authJson('/v1/agents', agentToken);
    assert(body.ok === true, `agents: ${JSON.stringify(body.error)}`);
    const agents = body.data?.agents || body.data;
    assert(Array.isArray(agents), 'agents is array');
    assert(agents.length >= 1, 'has at least 1 agent');
});

// Both tests used to accept `ok === true || status === 500` — an internal error read as success —
// and neither re-read the agent nor minted a token to see whether the narrowing had taken effect.
// A no-op updateAgent that still echoed the requested scopes would have passed both: the owner is
// told the agent is read-only while it keeps everything it had.
const READONLY_SCOPES = ['memory:read', 'wallet:read', 'work:read'];
/**
 * What this agent is put back to, and what the 39 tests AFTER this block then run with.
 *
 * IT HAS TO COVER THEM, and until 2026-09-07 it did not have to. A token used to keep the
 * permissions it was minted with whatever the owner later did to the record, so narrowing the
 * agent mid-suite cost the tests below nothing. auth/effective-scopes.ts ended that on purpose:
 * an agent's permissions are its RECORD's, resolved per request, so a scope this list leaves out
 * is one the rest of the suite no longer has. app:write, app:manage and social:write are here
 * because the app and board tests below need them -- not to make anything pass, but because
 * `standard` has to mean an agent that can still do what this suite goes on to ask of it.
 * agent:read is here for the same reason: the Chat Sessions tab lists agents as this agent, and
 * GET /v1/agents asks that word from 4.0.0 (x-aimeat-scope, REST_SCOPE_GATES_ENFORCED_IN).
 */
const STANDARD_SCOPES = ['memory:read', 'memory:write', 'memory:delete', 'wallet:read', 'work:read', 'work:request', 'work:accept', 'consent:manage', 'app:write', 'app:manage', 'social:read', 'social:write', 'catalogue:read', 'storage:write', 'agent:read'];

/** A FRESH agent JWT — scopes are copied from the record at mint time, so an old token proves nothing. */
async function mintProfileAgentToken(): Promise<string> {
    const timestamp = new Date().toISOString();
    const signature = await signMsg(agentPrivKey, agentGaii + timestamp);
    const { body } = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii: agentGaii, timestamp, signature }) });
    assert(body.ok === true, `re-mint: ${JSON.stringify(body.error)}`);
    return body.data.token;
}
async function storedScopes(): Promise<string[]> {
    const { body } = await authJson('/v1/agents', ownerToken);
    const agents = body.data?.agents || body.data;
    const mine = (agents as any[]).find(a => a.gaii === agentGaii);
    assert(!!mine, 'the agent is in the owner\'s list');
    return (mine.default_scopes ?? mine.defaultScopes ?? mine.scopes ?? []) as string[];
}

await test('PATCH /v1/agents/:name/scopes — narrowing to read-only takes effect on a fresh token', async () => {
    const { status, body } = await authJson('/v1/agents/profileagent/scopes', ownerToken, {
        method: 'PATCH',
        body: JSON.stringify({ scopes: READONLY_SCOPES }),
    });
    assert(status === 200, `scopes readonly: status ${status}: ${JSON.stringify(body.error)}`);
    const stored = await storedScopes();
    assert(sameJson([...stored].sort(), [...READONLY_SCOPES].sort()),
        `the record must hold exactly what was sent, got ${JSON.stringify(stored)}`);

    // The proof the echo cannot give: a token minted now must be refused where it could write before.
    const narrowToken = await mintProfileAgentToken();
    const write = await authJson('/v1/memory', narrowToken, {
        method: 'POST', body: JSON.stringify({ key: 'profiletabs.scope.probe', value: { ok: true }, visibility: 'owner' }),
    });
    assert(write.status === 403, `a read-only agent must be refused a write, got ${write.status}: ${JSON.stringify(write.body.error)}`);
    const read = await authJson('/v1/memory?limit=1', narrowToken);
    assert(read.status === 200, `…while its reading still works: ${read.status}`);
});

await test('A DIFFERENT owner cannot narrow this agent → 403/404', async () => {
    const { status, body } = await authJson('/v1/agents/profileagent/scopes', owner2Token, {
        method: 'PATCH', body: JSON.stringify({ scopes: ['*'] }),
    });
    assert(status === 403 || status === 404, `cross-owner scope PATCH must 403/404, got ${status}: ${JSON.stringify(body).slice(0, 160)}`);
    const stored = await storedScopes();
    assert(!stored.includes('*'), `the agent must still be read-only: ${JSON.stringify(stored)}`);
});

await test('PATCH /v1/agents/:name/scopes — widening back to standard is stored', async () => {
    const { status, body } = await authJson('/v1/agents/profileagent/scopes', ownerToken, {
        method: 'PATCH',
        body: JSON.stringify({ scopes: STANDARD_SCOPES }),
    });
    assert(status === 200, `scopes standard: status ${status}: ${JSON.stringify(body.error)}`);
    const stored = await storedScopes();
    assert(sameJson([...stored].sort(), [...STANDARD_SCOPES].sort()),
        `the record must hold exactly what was sent, got ${JSON.stringify(stored)}`);
    const wideToken = await mintProfileAgentToken();
    const write = await authJson('/v1/memory', wideToken, {
        method: 'POST', body: JSON.stringify({ key: 'profiletabs.scope.probe', value: { ok: true }, visibility: 'owner' }),
    });
    assert(write.status === 200 || write.status === 201, `the widened agent may write again, got ${write.status}: ${JSON.stringify(write.body.error)}`);

    // The suite's shared token was minted before the narrowing above and is now the WIDEST the
    // record allows rather than what it was issued with, which is the point of
    // auth/effective-scopes.ts. Re-mint it so the 39 tests below run as the agent the record now
    // describes, instead of on a credential this block deliberately reduced.
    agentToken = wideToken;
});

// ══════════════════════════════════════════════════════════════════
// TAB 7: Data Wallet Tab
// ══════════════════════════════════════════════════════════════════
console.log('\n--- Data Wallet Tab ---');

let consentId = '';

await test('POST /v1/consent — grant consent', async () => {
    const { body } = await authJson('/v1/consent', agentToken, {
        method: 'POST',
        body: JSON.stringify({
            data_pattern: 'test/*',
            recipient: 'someone@node',
            purpose: 'E2E testing',
            scope: 'private',
        }),
    });
    assert(body.ok === true, `grant: ${JSON.stringify(body.error)}`);
    consentId = body.data?.consent_id || body.data?.id || '';
    assert(typeof consentId === 'string' && consentId.length > 0, 'got consent id');
});

await test('GET /v1/consent — list consents', async () => {
    const { body } = await authJson('/v1/consent', agentToken);
    assert(body.ok === true, `list consents: ${JSON.stringify(body.error)}`);
    const consents = body.data?.consents || body.data;
    assert(Array.isArray(consents), 'consents is array');
});

await test('GET /v1/consent/audit — audit entries', async () => {
    const { body } = await authJson('/v1/consent/audit?days=7', agentToken);
    assert(body.ok === true, `audit: ${JSON.stringify(body.error)}`);
});

await test('GET /v1/permissions/summary — permissions summary', async () => {
    const { body } = await authJson('/v1/permissions/summary', agentToken);
    assert(body.ok === true, `permissions: ${JSON.stringify(body.error)}`);
});

await test('DELETE /v1/consent/:id — revoke consent', async () => {
    if (!consentId) { assert(false, 'no consent id'); return; }
    const { body } = await authJson(`/v1/consent/${encodeURIComponent(consentId)}`, agentToken, { method: 'DELETE' });
    assert(body.ok === true, `revoke: ${JSON.stringify(body.error)}`);
    const list = await authJson('/v1/consent', agentToken);
    const row = (list.body.data?.consents ?? []).find((c: any) => c.id === consentId);
    assert(!row || row.status === 'revoked', `a revoked consent reads as ${row?.status}`);
});

// Bulk revoke test: grant 2 consents then revoke both
let bulkConsentId1 = '';
let bulkConsentId2 = '';

await test('POST /v1/consent — grant consent for bulk revoke 1', async () => {
    const { body } = await authJson('/v1/consent', agentToken, {
        method: 'POST',
        body: JSON.stringify({ data_pattern: 'bulk-test-1/*', recipient: 'bulk1@node', purpose: 'Bulk revoke test', scope: 'private' }),
    });
    assert(body.ok === true, `grant bulk 1: ${JSON.stringify(body.error)}`);
    bulkConsentId1 = body.data?.consent_id || body.data?.id || '';
});

await test('POST /v1/consent — grant consent for bulk revoke 2', async () => {
    const { body } = await authJson('/v1/consent', agentToken, {
        method: 'POST',
        body: JSON.stringify({ data_pattern: 'bulk-test-2/*', recipient: 'bulk2@node', purpose: 'Bulk revoke test', scope: 'private' }),
    });
    assert(body.ok === true, `grant bulk 2: ${JSON.stringify(body.error)}`);
    bulkConsentId2 = body.data?.consent_id || body.data?.id || '';
});

await test('DELETE bulk consents — revoke multiple', async () => {
    if (bulkConsentId1) {
        const { body } = await authJson(`/v1/consent/${encodeURIComponent(bulkConsentId1)}`, agentToken, { method: 'DELETE' });
        assert(body.ok === true, `bulk revoke 1: ${JSON.stringify(body.error)}`);
    }
    if (bulkConsentId2) {
        const { body } = await authJson(`/v1/consent/${encodeURIComponent(bulkConsentId2)}`, agentToken, { method: 'DELETE' });
        assert(body.ok === true, `bulk revoke 2: ${JSON.stringify(body.error)}`);
    }
});

// The export is the whole account in one response: identity, agents, balance, memberships. It used
// to assert `ok === true || status === 200` and nothing about the content, so an empty body passed —
// and it was never requested by anyone but its own owner.
await test('GET /v1/owners/:name/export — GDPR export carries the account, not an empty envelope', async () => {
    const { status, body } = await authJson(`/v1/owners/${encodeURIComponent(ownerName)}/export`, ownerToken);
    assert(status === 200, `export: status ${status}: ${JSON.stringify(body.error)}`);
    assert(body.data?.owner?.name === ownerName, `the export names its owner: ${JSON.stringify(body.data?.owner)}`);
    assert(body.data?.ghii?.ghii?.startsWith(`${ownerName}@`), `the GHII record is present: ${JSON.stringify(body.data?.ghii?.ghii)}`);
    assert(Array.isArray(body.data?.agents) && body.data.agents.length >= 1, `the owner's agents are in the export: ${JSON.stringify(body.data?.agents?.length)}`);
    assert(typeof body.data?.exported_at === 'string', 'the export is stamped');
});

await test('A DIFFERENT owner cannot export this account → 403', async () => {
    const { status, body } = await authJson(`/v1/owners/${encodeURIComponent(ownerName)}/export`, owner2Token);
    assert(status === 403, `cross-owner export must 403, got ${status}: ${JSON.stringify(body).slice(0, 200)}`);
    assert(body.error?.code === 'ACCESS_DENIED', `expected ACCESS_DENIED, got ${body.error?.code}`);
});

// ══════════════════════════════════════════════════════════════════
// TAB 8: Apps Tab
// ══════════════════════════════════════════════════════════════════
console.log('\n--- Apps Tab ---');

await test('POST /v1/apps — upload app', async () => {
    const content = Buffer.from('<html><body>E2E Test App</body></html>').toString('base64');
    const { body } = await authJson('/v1/apps', agentToken, {
        method: 'POST',
        // A NEW app must carry a description: the catalogue and the landing wall both show one,
        // and there is nowhere to get it from later. Only new apps — a re-publish carries the
        // stored one forward.
        body: JSON.stringify({
            filename: 'e2e-test.html', content, mime_type: 'text/html',
            description: 'A one-page test app used by the profile-tab E2E suite.',
        }),
    });
    assert(body.ok === true, `upload app: ${JSON.stringify(body.error)}`);
});

await test('GET /v1/apps — list apps', async () => {
    const { body } = await authJson('/v1/apps', agentToken);
    assert(body.ok === true, `list apps: ${JSON.stringify(body.error)}`);
    const apps = body.data?.apps || body.data;
    assert(Array.isArray(apps), 'apps is array');
});

// Both PATCH tests used to assert only `status < 500`, which a 403 SCOPE_DENIED also passes, and
// the app was never fetched afterwards — so the owner could be told the app was protected while it
// kept serving to anyone. The code gates OTHER people, so the probe is an anonymous fetch.
await test('PATCH /v1/apps/:filename — set access code, and the app stops serving to strangers', async () => {
    const before = await json(`/v1/apps/${ownerName}/e2e-test.html`);
    assert(before.status === 200, `the app serves anonymously before protection, got ${before.status}`);

    const { status, body } = await authJson('/v1/apps/e2e-test.html', agentToken, {
        method: 'PATCH',
        body: JSON.stringify({ access_code: 'secret123' }),
    });
    assert(status === 200, `set access code: status ${status}: ${JSON.stringify(body.error)}`);

    const locked = await json(`/v1/apps/${ownerName}/e2e-test.html`);
    assert(locked.status === 403, `a protected app must refuse an anonymous fetch, got ${locked.status}`);
    assert(locked.body.error?.code === 'ACCESS_DENIED', `expected ACCESS_DENIED, got ${JSON.stringify(locked.body.error)}`);
    const withCode = await json(`/v1/apps/${ownerName}/e2e-test.html?code=secret123`);
    assert(withCode.status === 200, `the right code opens it, got ${withCode.status}`);
});

await test('PATCH /v1/apps/:filename — remove access code', async () => {
    const { status, body } = await authJson('/v1/apps/e2e-test.html', agentToken, {
        method: 'PATCH',
        body: JSON.stringify({ access_code: '' }),
    });
    assert(status === 200, `remove access code: status ${status}: ${JSON.stringify(body.error)}`);
    const open = await json(`/v1/apps/${ownerName}/e2e-test.html`);
    assert(open.status === 200, `after clearing the code the app serves anonymously again, got ${open.status}`);
});

await test('DELETE /v1/apps/:filename — delete app', async () => {
    const { body } = await authJson('/v1/apps/e2e-test.html', agentToken, { method: 'DELETE' });
    assert(body.ok === true, `delete app: ${JSON.stringify(body.error)}`);
    const gone = await json(`/v1/apps/${ownerName}/e2e-test.html`);
    assert(gone.status === 404, `a deleted app still serves: ${gone.status}`);
});

await test('DELETE /v1/apps/:filename — delete non-existent app (404)', async () => {
    const { status } = await authJson('/v1/apps/nonexistent.html', agentToken, { method: 'DELETE' });
    assert(status === 404, `expected 404, got ${status}`);
});

// ══════════════════════════════════════════════════════════════════
// TAB 9: Boards Tab
// ══════════════════════════════════════════════════════════════════
console.log('\n--- Boards Tab ---');

let boardId = '';
let postId = '';

// Audit H-2 again, one tab further down. This section used to create an operator-only board with the
// agent token and it passed, because POST /v1/auth/token copied the owner's roles onto the agent JWT
// and the agent arrived holding 'operator'. The mint now issues ['agent'] alone (invariant 12: a role
// is granted, never inherited), and both halves of that are asserted here: the operator's board is
// refused, and the board the tab actually gives a normal principal is 'shared'.
//
// The probe is `system`, not `public`, since 2026-08-30. Boards came back as Core (RFC §27) that day
// and a PUBLIC board stopped being the operator's — a notice board someone keeps for their street is
// the shape it exists for, so any account may open one up to config.boardPublicPerOwnerMax. A system
// board, one the node itself speaks through, is still the operator's alone, so it is what carries the
// invariant-12 claim now. This was the third suite asserting the old rule; federation-mesh and
// e2e-mcp-catalogue had the same line.
await test('POST /v1/boards — an agent token cannot create an operator-only board', async () => {
    const { status, body } = await authJson('/v1/boards', agentToken, {
        method: 'POST',
        body: JSON.stringify({ name: 'E2E Operator Board', description: 'Operator-only', visibility: 'system' }),
    });
    assert(status === 403 && body.error?.code === 'ACCESS_DENIED',
        `an agent must not reach the operator's board, got ${status} ${JSON.stringify(body.error)}`);
});

await test('POST /v1/boards — create board', async () => {
    const { body } = await authJson('/v1/boards', agentToken, {
        method: 'POST',
        body: JSON.stringify({ name: 'E2E Test Board', description: 'Testing boards', visibility: 'shared' }),
    });
    assert(body.ok === true, `create board: ${JSON.stringify(body.error)}`);
    boardId = body.data?.board_id || body.data?.id || '';
    assert(typeof boardId === 'string' && boardId.length > 0, 'got board id');
});

await test('GET /v1/boards — list boards', async () => {
    const { body } = await authJson('/v1/boards', agentToken);
    assert(body.ok === true, `list boards: ${JSON.stringify(body.error)}`);
});

await test('GET /v1/boards/subscriptions — list subscriptions', async () => {
    const { body } = await authJson('/v1/boards/subscriptions', agentToken);
    assert(body.ok === true, `subscriptions: ${JSON.stringify(body.error)}`);
});

await test('POST /v1/boards/:id/subscribe — subscribe', async () => {
    if (!boardId) { assert(false, 'no board id'); return; }
    const { body } = await authJson(`/v1/boards/${boardId}/subscribe`, agentToken, { method: 'POST' });
    assert(body.ok === true, `subscribe: ${JSON.stringify(body.error)}`);
    const subs = await authJson('/v1/boards/subscriptions', agentToken);
    assert(JSON.stringify(subs.body.data ?? {}).includes(boardId), `subscription read back: ${JSON.stringify(subs.body.data)}`);
});

await test('POST /v1/boards/:id/posts — create post', async () => {
    if (!boardId) { assert(false, 'no board id'); return; }
    const { body } = await authJson(`/v1/boards/${boardId}/posts`, agentToken, {
        method: 'POST',
        body: JSON.stringify({ title: 'E2E Post', body: 'Test post content' }),
    });
    assert(body.ok === true, `create post: ${JSON.stringify(body.error)}`);
    postId = body.data?.post_id || body.data?.id || '';
});

await test('GET /v1/boards/:id/posts — list posts', async () => {
    if (!boardId) { assert(false, 'no board id'); return; }
    const { body } = await authJson(`/v1/boards/${boardId}/posts`, agentToken);
    assert(body.ok === true, `list posts: ${JSON.stringify(body.error)}`);
    const posts = body.data?.posts || body.data;
    assert(Array.isArray(posts), 'posts is array');
});

await test('POST /v1/boards/:id/posts/:pid/react — react to post', async () => {
    if (!boardId || !postId) { assert(false, 'no board/post id'); return; }
    const { body } = await authJson(`/v1/boards/${boardId}/posts/${postId}/react`, agentToken, {
        method: 'POST',
        body: JSON.stringify({ reaction: 'like' }),
    });
    assert(body.ok === true, `react: ${JSON.stringify(body.error)}`);
});

// Deleting a post: only its author or the board's owner may, and a deleted post is gone on read. The
// one test here accepted 200, 403 and 500 with no read-back, so a crash, a refusal of the author or
// another agent's delete all stayed green (QA audit 2026-10-16, F7c-05).
const postIdsOf = async (): Promise<string[]> => {
    const { body } = await authJson(`/v1/boards/${boardId}/posts`, agentToken);
    const posts = (body.data?.posts || body.data || []) as Array<{ id?: string; post_id?: string }>;
    return posts.map(p => p.post_id || p.id || '');
};

await test('DELETE /v1/boards/:id/posts/:pid — another owner\'s agent is refused, and the post stays', async () => {
    if (!boardId || !postId) { assert(false, 'no board/post id'); return; }
    const { status, body } = await authJson(`/v1/boards/${boardId}/posts/${postId}`, agent2Token, { method: 'DELETE' });
    assert(status === 403 && body.error?.code === 'ACCESS_DENIED', `another owner's agent: expected 403 ACCESS_DENIED, got ${status} ${JSON.stringify(body.error)}`);
    assert((await postIdsOf()).includes(postId), 'the post is still on the board after the refused delete');
});

await test('DELETE /v1/boards/:id/posts/:pid — the author deletes its own post, and it is gone on read', async () => {
    if (!boardId || !postId) { assert(false, 'no board/post id'); return; }
    const { status, body } = await authJson(`/v1/boards/${boardId}/posts/${postId}`, agentToken, { method: 'DELETE' });
    assert(status === 200 && body.data?.deleted === true, `delete own post: ${status} ${JSON.stringify(body.error)}`);
    assert(!(await postIdsOf()).includes(postId), 'the deleted post is still listed');
    const again = await authJson(`/v1/boards/${boardId}/posts/${postId}`, agentToken, { method: 'DELETE' });
    assert(again.status === 404, `a second delete finds nothing: ${again.status}`);
});

await test('DELETE /v1/boards/:id/posts/:pid — the agent that made the board and a sibling holding social:write delete each other\'s post', async () => {
    if (!boardId) { assert(false, 'no board id'); return; }
    for (const [who, writer, deleter] of [['the board\'s agent', agent3Token, agentToken], ['the sibling', agentToken, agent3Token]] as const) {
        const made = await authJson(`/v1/boards/${boardId}/posts`, writer, { method: 'POST', body: JSON.stringify({ title: 'Shared post', body: 'Deleted by the other agent' }) });
        assert(made.body.ok === true, `a post for ${who} to delete: ${made.status} ${JSON.stringify(made.body.error)}`);
        const post = made.body.data?.post_id || made.body.data?.id || '';
        const { status, body } = await authJson(`/v1/boards/${boardId}/posts/${post}`, deleter, { method: 'DELETE' });
        assert(status === 200 && body.data?.deleted === true, `${who} deletes: ${status} ${JSON.stringify(body.error)}`);
        assert(!(await postIdsOf()).includes(post), `the post ${who} deleted is still listed`);
    }
});

// ══════════════════════════════════════════════════════════════════
// TAB 10: Security Tab
// ══════════════════════════════════════════════════════════════════
console.log('\n--- Security Tab ---');

await test('GET /v1/ghii/cors — get CORS settings', async () => {
    const { body } = await authJson('/v1/ghii/cors', ownerToken);
    assert(body.ok === true, `cors: ${JSON.stringify(body.error)}`);
});

await test('PUT /v1/ghii/cors — update CORS', async () => {
    const { body } = await authJson('/v1/ghii/cors', ownerToken, {
        method: 'PUT',
        body: JSON.stringify({ allowed_origins: ['https://example.com'] }),
    });
    assert(body.ok === true, `set cors: ${JSON.stringify(body.error)}`);
});

// Both agent-CORS routes are requireRole('owner'), and the Security tab calls them from an owner
// session. They passed with the agent token only because that token carried the owner's roles
// (audit H-2); the owner token is what the surface under test actually sends.
await test('GET /v1/agents/:name/cors — get agent CORS', async () => {
    const { body } = await authJson('/v1/agents/profileagent/cors', ownerToken);
    assert(body.ok === true, `agent cors: ${JSON.stringify(body.error)}`);
});

await test('PUT /v1/agents/:name/cors — set agent CORS', async () => {
    const { body } = await authJson('/v1/agents/profileagent/cors', ownerToken, { method: 'PUT', body: JSON.stringify({ allowed_origins: ['https://test.example.com'] }) });
    assert(body.ok === true, `set agent cors: ${JSON.stringify(body.error)}`);
    const { body: kept } = await authJson('/v1/agents/profileagent/cors', ownerToken);
    assert(JSON.stringify(kept.data?.allowed_origins) === '["https://test.example.com"]', `stored: ${JSON.stringify(kept.data)}`);
});

await test('GET /v1/agents/:name/cors — refused for an agent token', async () => {
    const { status } = await authJson('/v1/agents/profileagent/cors', agentToken);
    assert(status === 403, `an owner-only door must refuse an agent token, got ${status}`);
});

// The laundering path itself, in the two calls it took: the mirrored token cleared
// requireRole('owner') here, `isOperator` was true so grant_operator was accepted, and the PAT it
// returned resolves to ['owner','operator'] with NO scopes and no agent role, a credential
// requireScope stops applying to at all.
await test('POST /v1/access/tokens — an agent cannot mint an operator token', async () => {
    const { status, body } = await authJson('/v1/access/tokens', agentToken, { method: 'POST', body: JSON.stringify({ label: 'h2-escalation-probe', grant_operator: true }) });
    assert(status === 403, `expected 403, got ${status}: ${JSON.stringify(body)}`);
    const kept = await authJson('/v1/access/tokens', ownerToken);
    assert(kept.status === 200 && !JSON.stringify(kept.body.data).includes('h2-escalation-probe'), 'the refused token was stored');
});

await test('PUT /v1/ghii/cors — reset CORS to defaults (empty array)', async () => {
    const { body } = await authJson('/v1/ghii/cors', ownerToken, {
        method: 'PUT',
        body: JSON.stringify({ allowed_origins: [] }),
    });
    assert(body.ok === true, `reset cors: ${JSON.stringify(body.error)}`);
});

// ══════════════════════════════════════════════════════════════════
// Onboarding gate (audit H-2): who may start and cancel an onboarding
// ══════════════════════════════════════════════════════════════════
// The owner reaches these on the role; an agent reaches its OWN on `agent:write`. Both agents below
// are registered with EXPLICIT scopes, because the node's default set is what the E2E runner sets
// (AIMEAT_DEFAULT_AGENT_SCOPES='*') rather than what a real owner grants, and a wildcard would prove
// nothing about the gate.
console.log('\n--- Onboarding Gate ---');

let writerToken = '';   // profileagent2: agent:write
let narrowToken = '';   // profileagent3: memory:read only

/** Register an agent with exactly these scopes and return a JWT for it. */
async function registerScopedAgent(name: string, scopes: string[]): Promise<string> {
    const { body } = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name, owner: ownerName, scopes }),
    });
    assert(body.ok === true, `register ${name}: ${JSON.stringify(body.error)}`);
    const gaii = body.data.agent.gaii;
    const timestamp = new Date().toISOString();
    const signature = await signMsg(body.data.private_key, gaii + timestamp);
    const { body: tok } = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii, timestamp, signature }),
    });
    assert(tok.ok === true, `token for ${name}: ${JSON.stringify(tok.error)}`);
    return tok.data.token;
}

await test('Register one agent with agent:write and one without', async () => {
    writerToken = await registerScopedAgent('profileagent2', ['memory:read', 'agent:write']);
    narrowToken = await registerScopedAgent('profileagent3', ['memory:read']);
});

await test('POST /v1/agents/:name/onboarding/start — owner starts it', async () => {
    const { status, body } = await authJson('/v1/agents/profileagent/onboarding/start', ownerToken, { method: 'POST' });
    assert(status === 200, `owner start: status ${status}: ${JSON.stringify(body.error)}`);
});

await test('POST /v1/agents/:name/onboarding/start — agent starts its own with agent:write', async () => {
    const { status, body } = await authJson('/v1/agents/profileagent2/onboarding/start', writerToken, { method: 'POST' });
    assert(status === 200, `self start: status ${status}: ${JSON.stringify(body.error)}`);
});

const startOf3 = async () => (await authJson('/v1/agents/profileagent3/onboarding', ownerToken)).body.data.onboarding?.startedAt, started3 = await startOf3();
await test('POST /v1/agents/:name/onboarding/start — refused for a sibling agent', async () => {
    const { status } = await authJson('/v1/agents/profileagent3/onboarding/start', writerToken, { method: 'POST' });
    assert(status === 403, `agent:write must not reach a sibling's onboarding, got ${status}`);
    assert(!!started3 && await startOf3() === started3, 'the refused call changed the onboarding of profileagent3');
});

await test('POST /v1/agents/:name/onboarding/start — refused without agent:write', async () => {
    const { status } = await authJson('/v1/agents/profileagent3/onboarding/start', narrowToken, { method: 'POST' });
    assert(status === 403, `expected 403 for an agent without agent:write, got ${status}`);
    assert(!!started3 && await startOf3() === started3, 'the refused call changed the onboarding of profileagent3');
});

await test('DELETE /v1/agents/:name/onboarding — refused without agent:write', async () => {
    const { status } = await authJson('/v1/agents/profileagent3/onboarding', narrowToken, { method: 'DELETE' });
    assert(status === 403, `expected 403 for an agent without agent:write, got ${status}`);
    assert(!!started3 && await startOf3() === started3, 'the refused call changed the onboarding of profileagent3');
});

await test('DELETE /v1/agents/:name/onboarding — agent cancels its own', async () => {
    const { status, body } = await authJson('/v1/agents/profileagent2/onboarding', writerToken, { method: 'DELETE' });
    assert(status === 200, `self cancel: status ${status}: ${JSON.stringify(body.error)}`);
});

// ══════════════════════════════════════════════════════════════════
// TAB 11: Node Stats Tab
// ══════════════════════════════════════════════════════════════════
console.log('\n--- Node Stats Tab ---');

await test('GET /v1/stats — node statistics', async () => {
    const { body } = await json('/v1/stats');
    assert(body.ok === true, `stats: ${JSON.stringify(body.error)}`);
    assert(typeof body.data === 'object', 'has stats data');
});

// ══════════════════════════════════════════════════════════════════
// TAB 12: Federation Tab
// ══════════════════════════════════════════════════════════════════
console.log('\n--- Federation Tab ---');

await test('GET /v1/federation/directory — federation directory', async () => {
    const { body } = await authJson('/v1/federation/directory', agentToken);
    assert(body.ok === true, `federation: ${JSON.stringify(body.error)}`);
});

// ══════════════════════════════════════════════════════════════════
// TAB 13: Nodes Tab (Personal Anchoring)
// ══════════════════════════════════════════════════════════════════
console.log('\n--- Nodes Tab ---');

await test('GET /v1/personal/status — personal node status', async () => {
    // requireRole('owner') + requireScope('tunnel:connect'), and the Nodes tab is an owner surface.
    // The agent token reached it only through the mirrored owner role (audit H-2).
    const { status, body } = await authJson('/v1/personal/status', ownerToken);
    assert(status === 404 && body.error?.code === 'NOT_FOUND', `no node is anchored yet: ${status} ${JSON.stringify(body)}`);
});

const anchoredNode = `personal-e2e-${Date.now()}`;

await test('POST /v1/personal/anchor — register node', async () => {
    const { status, body } = await authJson('/v1/personal/anchor', ownerToken, {
        method: 'POST',
        body: JSON.stringify({ node_id: anchoredNode, owner_name: ownerName, public_key: 'test-key-base64' }),
    });
    assert(status === 201 && body.data?.node_id === anchoredNode && body.data.visibility === 'private', `anchor: ${status} ${JSON.stringify(body)}`);
});

await test('PATCH /v1/personal/anchor/:nodeId — set visibility', async () => {
    const { status, body } = await authJson(`/v1/personal/anchor/${anchoredNode}`, ownerToken, { method: 'PATCH', body: JSON.stringify({ visibility: 'public' }) });
    assert(status === 200, `visibility: status ${status}: ${JSON.stringify(body.error)}`);
    const read = await authJson('/v1/personal/status', ownerToken);
    assert(read.body.data?.node_id === anchoredNode && read.body.data.visibility === 'public', `the status page shows it: ${JSON.stringify(read.body)}`);
});

await test('DELETE /v1/personal/anchor/:nodeId — detach node', async () => {
    const { status, body } = await authJson(`/v1/personal/anchor/${anchoredNode}`, ownerToken, { method: 'DELETE' });
    assert(status === 200, `detach: status ${status}: ${JSON.stringify(body.error)}`);
    assert((await authJson('/v1/personal/status', ownerToken)).status === 404, 'the detached node still answers a status');
});

// ══════════════════════════════════════════════════════════════════
// TAB 14: Notifications Tab
// ══════════════════════════════════════════════════════════════════
console.log('\n--- Notifications Tab ---');

// Audit H-8: the three push routes now require the `push:manage` scope, and a subscription is keyed
// on (owner, endpoint) so a second browser joins instead of evicting the first. This block used to
// drive all three with the agent token and assert only `status < 500`, which a 403 passes, so it
// went on reporting green while proving nothing. The tab is an owner surface, and requireScope lets
// an owner-role session through on its role, so the owner token is what it is driven with.
//
// The endpoints are loopback: validateOutboundUrl (audit H-8's other half) resolves the host, so a
// name that does not exist would be refused for the wrong reason, and the runner allows private
// egress. Nothing listens there, which is what a delivery attempt is supposed to survive.
const pushEndpointA = 'https://127.0.0.1:28961/push/e2e-device-a';
const pushEndpointB = 'https://127.0.0.1:28961/push/e2e-device-b';
const pushKeys = { p256dh: 'test-key', auth: 'test-auth' };

await test('GET /v1/push/vapid-key — VAPID public key', async () => {
    const { status, body } = await authJson('/v1/push/vapid-key', agentToken);
    // A node without VAPID keys says so; one with them hands the key out. Both are answers.
    assert(status === 200 || (status === 503 && body.error?.code === 'FEATURE_DISABLED'),
        `vapid: ${status} ${JSON.stringify(body)}`);
});

await test('POST /v1/push/subscribe — an agent without push:manage is refused', async () => {
    // narrowToken holds memory:read only. `agentToken` would prove nothing: the E2E runner pins
    // AIMEAT_DEFAULT_AGENT_SCOPES='*', so the tab's own agent arrives holding the wildcard.
    const { status, body } = await authJson('/v1/push/subscribe', narrowToken, {
        method: 'POST',
        body: JSON.stringify({ endpoint: pushEndpointA, keys: pushKeys }),
    });
    assert(status === 403 && body.error?.code === 'SCOPE_DENIED',
        `push:manage must gate this, got ${status} ${JSON.stringify(body.error)}`);
});

await test('POST /v1/push/subscribe — subscribe to push', async () => {
    const { status, body } = await authJson('/v1/push/subscribe', ownerToken, {
        method: 'POST',
        body: JSON.stringify({ endpoint: pushEndpointA, keys: pushKeys }),
    });
    assert(status === 201, `subscribe: status ${status} ${JSON.stringify(body.error)}`);
    assert(body.data?.subscription?.endpoint === pushEndpointA, 'the subscription names the device');
});

await test('POST /v1/push/subscribe — a second device joins instead of replacing the first', async () => {
    const { status } = await authJson('/v1/push/subscribe', ownerToken, {
        method: 'POST',
        body: JSON.stringify({ endpoint: pushEndpointB, keys: pushKeys }),
    });
    assert(status === 201, `second device: status ${status}`);
});

await test('POST /v1/push/test — test push notification', async () => {
    const { status, body } = await authJson('/v1/push/test', ownerToken, { method: 'POST' });
    // Nothing is listening on either endpoint, and the runner's node has no VAPID keys, so it sends
    // nothing at all: 404 ("no device took it"). A 403 would mean the owner's own browser had been
    // locked out of its own tab.
    assert(status === 404 && body.error?.code === 'NOT_FOUND', `push test: status ${status} ${JSON.stringify(body)}`);
    const kept = await authJson('/v1/push/subscriptions', ownerToken);
    assert(JSON.stringify(kept.body.data).includes(pushEndpointA) && JSON.stringify(kept.body.data).includes(pushEndpointB), 'both devices stay subscribed');
});

await test('DELETE /v1/push/subscribe — unsubscribe one device by endpoint', async () => {
    const away = () => authJson('/v1/push/subscribe', ownerToken, { method: 'DELETE', body: JSON.stringify({ endpoint: pushEndpointA }) });
    const { status } = await away();
    assert(status === 200, `unsubscribe A: status ${status}`);
    const kept = JSON.stringify((await authJson('/v1/push/subscriptions', ownerToken)).body.data);
    assert(!kept.includes(pushEndpointA) && kept.includes(pushEndpointB), `only device B is left: ${kept}`);

    // A repeat of the same removal has nothing left to remove.
    const again = await away();
    assert(again.status === 404, `A was already gone, expected 404, got ${again.status}`);
});

await test('DELETE /v1/push/subscribe — the other device survived, and clears on its own', async () => {
    const { status } = await authJson('/v1/push/subscribe', ownerToken, {
        method: 'DELETE',
        body: JSON.stringify({ endpoint: pushEndpointB }),
    });
    assert(status === 200, `device B was taken down with device A, got ${status}`);
});

// ══════════════════════════════════════════════════════════════════
// TAB 15: Extensions (Cortex) Tab
// ══════════════════════════════════════════════════════════════════
console.log('\n--- Extensions Tab ---');

await test('GET /v1/cortex — list extensions', async () => {
    const { body } = await authJson('/v1/cortex', agentToken);
    assert(body.ok === true, `cortex list: ${JSON.stringify(body.error)}`);
});

const cortexManifest = `apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: e2e-test-ext
  namespace: ${ownerName}
  description: E2E Test Extension
  author: ${ownerName}
  tags: [e2e, test]
spec:
  version: "1.0.0"
  components:
    - type: prompt
      name: greeting
      content: "Hello {{name}}"
`;

await test('POST /v1/cortex — install extension (YAML manifest)', async () => {
    const { body } = await authJson('/v1/cortex', ownerToken, {
        method: 'POST',
        body: JSON.stringify({ manifest: cortexManifest }),
    });
    assert(body.ok === true, `install ext: ${JSON.stringify(body.error)}`);
});

await test('GET /v1/cortex/e2e-test-ext — get extension detail', async () => {
    const { body } = await authJson('/v1/cortex/e2e-test-ext', ownerToken);
    assert(body.ok === true, `ext detail: ${JSON.stringify(body.error)}`);
});

/** Rule 2b: the owner's GET /v1/cortex row for e2e-test-ext. */
const testCortexRow = async () => ((await authJson('/v1/cortex', ownerToken)).body.data?.extensions ?? [])
    .find((e: any) => e.name === 'e2e-test-ext' || e.short_name === 'e2e-test-ext');

await test('POST /v1/cortex/e2e-test-ext/activate — activate', async () => {
    const { body } = await authJson('/v1/cortex/e2e-test-ext/activate', ownerToken, { method: 'POST' });
    assert(body.ok === true, `activate: ${JSON.stringify(body.error)}`);
    assert((await testCortexRow())?.status === 'active', 'the cortex does not read as active');
});

await test('POST /v1/cortex/e2e-test-ext/deactivate — deactivate', async () => {
    const { body } = await authJson('/v1/cortex/e2e-test-ext/deactivate', ownerToken, { method: 'POST' });
    assert(body.ok === true, `deactivate: ${JSON.stringify(body.error)}`);
    assert((await testCortexRow())?.status === 'inactive', 'the cortex does not read as inactive');
});

await test('POST /v1/cortex/:name/visibility — toggle visibility', async () => {
    const { body } = await authJson('/v1/cortex/e2e-test-ext/visibility', ownerToken, {
        method: 'POST',
        body: JSON.stringify({ visibility: 'public' }),
    });
    assert(body.ok === true, `visibility: ${JSON.stringify(body.error)}`);
    assert((await testCortexRow())?.visibility === 'public', 'the cortex does not read as public');
});

await test('POST /v1/cortex/:name/visibility — toggle back to private', async () => {
    const { body } = await authJson('/v1/cortex/e2e-test-ext/visibility', ownerToken, {
        method: 'POST',
        body: JSON.stringify({ visibility: 'private' }),
    });
    assert(body.ok === true, `visibility private: ${JSON.stringify(body.error)}`);
    assert((await testCortexRow())?.visibility === 'private', 'the cortex does not read as private');
});

await test('DELETE /v1/cortex/e2e-test-ext — uninstall', async () => {
    const { body } = await authJson('/v1/cortex/e2e-test-ext', ownerToken, { method: 'DELETE' });
    assert(body.ok === true, `uninstall: ${JSON.stringify(body.error)}`);
    const gone = await authJson('/v1/cortex/e2e-test-ext', ownerToken);
    assert(gone.status === 404 && !(await testCortexRow()), `an uninstalled cortex still reads: ${gone.status}`);
});

// ══════════════════════════════════════════════════════════════════
// TAB 16: Chat Sessions Tab (uses agents API)
// ══════════════════════════════════════════════════════════════════
console.log('\n--- Chat Sessions Tab ---');

// Create a session-prefixed agent for chat session tests
let sessionAgentName = '';

await test('POST /v1/agents — create session agent', async () => {
    sessionAgentName = `session-e2e-${Date.now()}`;
    const { body } = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: sessionAgentName, owner: ownerName, capabilities: ['memory'] }),
    });
    assert(body.ok === true, `create session agent: ${JSON.stringify(body.error)}`);
});

await test('GET /v1/agents — list agents (chat sessions filter)', async () => {
    const { body } = await authJson('/v1/agents', agentToken);
    assert(body.ok === true, `agents for chat: ${JSON.stringify(body.error)}`);
    const agents = body.data?.agents || body.data;
    assert(Array.isArray(agents), 'agents is array');
    // Verify session agent appears and can be filtered
    const sessions = agents.filter((a: any) => a.name?.startsWith('session-'));
    assert(sessions.length >= 1, `expected >=1 session agent, got ${sessions.length}`);
});

await test('DELETE /v1/agents/:name — delete session agent', async () => {
    if (!sessionAgentName) { assert(false, 'no session agent'); return; }
    const { status, body } = await authJson(`/v1/agents/${encodeURIComponent(sessionAgentName)}`, ownerToken, { method: 'DELETE' });
    assert(status === 200, `delete session: status ${status}: ${JSON.stringify(body.error)}`);
    const list = await authJson('/v1/agents', ownerToken);
    assert(list.status === 200 && !list.body.data.agents.some((a: any) => a.name === sessionAgentName), 'the deleted session agent is still listed');
});

// ══════════════════════════════════════════════════════════════════
// TAB 17: Portfolio Tab
// ══════════════════════════════════════════════════════════════════
console.log('\n--- Portfolio Tab ---');

await test('GET /v1/portfolio/catalog — load content catalog', async () => {
    const { body } = await authJson('/v1/portfolio/catalog', agentToken);
    assert(body.ok === true, `catalog: ${JSON.stringify(body.error)}`);
    assert(typeof body.data === 'object', 'has catalog data');
});

await test('GET /v1/portfolio/config — get portfolio config', async () => {
    const { status, body } = await authJson('/v1/portfolio/config', agentToken);
    assert(status === 200 && body.data.config === null && body.data.html === null, `nothing saved yet: ${status} ${JSON.stringify(body)}`);
});

await test('PUT /v1/portfolio/config — save portfolio config', async () => {
    const { body } = await authJson('/v1/portfolio/config', agentToken, {
        method: 'PUT',
        body: JSON.stringify({
            enabled: false,
            portfolioType: 'dev',
            designStyle: 'dark',
            authGates: [],
            selectedImages: [],
            tags: ['portfolio'],
        }),
    });
    assert(body.ok === true, `save config: ${JSON.stringify(body.error)}`);
    const back = await authJson('/v1/portfolio/config', agentToken);
    assert(back.body.data?.config?.portfolioType === 'dev' && back.body.data?.config?.designStyle === 'dark',
        `config read back: ${JSON.stringify(back.body.data?.config)}`);
});

/** The stored page, read by the owner where GET /v1/portfolio/config points (served there even while the page is off). */
const storedPage = async (): Promise<string> => {
    const at = (await authJson('/v1/portfolio/config', ownerToken)).body.data?.html?.url as string | undefined;
    return at ? await (await fetch(`${BASE}${at}`, { headers: { Authorization: `Bearer ${ownerToken}` } })).text() : `no page in the config: ${at}`;
};
await test('PUT /v1/portfolio/upload — upload portfolio HTML', async () => {
    const html = '<html><body><h1>E2E Portfolio</h1></body></html>';
    const res = await fetch(`${BASE}/v1/portfolio/upload`, {
        method: 'PUT',
        headers: {
            'Authorization': `Bearer ${agentToken}`,
            'Content-Type': 'text/html',
        },
        body: html,
    });
    const body = await res.json() as any;
    assert(res.ok, `upload HTML: ${JSON.stringify(body.error)}`);
    assert((await storedPage()).includes('E2E Portfolio'), 'the uploaded page does not read back');
});

await test('PUT /v1/portfolio/upload — paste HTML (same endpoint)', async () => {
    const pastedHtml = '<html><body><h1>Pasted Portfolio</h1><p>From AI chat</p></body></html>';
    const res = await fetch(`${BASE}/v1/portfolio/upload`, {
        method: 'PUT',
        headers: {
            'Authorization': `Bearer ${agentToken}`,
            'Content-Type': 'text/html',
        },
        body: pastedHtml,
    });
    const body = await res.json() as any;
    assert(res.ok, `paste HTML: ${JSON.stringify(body.error)}`);
    assert((await storedPage()).includes('Pasted Portfolio'), 'the pasted page does not read back');
});

await test('GET /v1/portfolio/data/:owner — view portfolio', async () => {
    const { status, body } = await json(`/v1/portfolio/data/${encodeURIComponent(ownerName)}`);
    // The config saved above has it switched off, so nobody finds it.
    assert(status === 404 && body.error?.code === 'NOT_FOUND', `view portfolio: status ${status} ${JSON.stringify(body)}`);
});

// ══════════════════════════════════════════════════════════════════
// TAB 18: Auth sessions (Security Tab logout)
// ══════════════════════════════════════════════════════════════════
console.log('\n--- Session Revocation ---');

// The owner's own credential, not the agent's, since 2026-09-04. This is the same correction the
// comment below records for DELETE /v1/owners/:name on 2026-08-11, one door over: the three session
// doors gained requireOwnerPrincipal(), so the agent token this line used to pass is now refused —
// and it should be. What the button does is sign the PERSON out of every device they own; an agent
// carrying the same account name is not the person, which is invariant 11.
await test('DELETE /v1/auth/sessions — revoke sessions', async () => {
    const denied = await authJson('/v1/auth/sessions', agentToken, { method: 'DELETE' });
    assert(denied.status === 403, `an agent signed the human out of every device: ${denied.status}`);

    const { body } = await authJson('/v1/auth/sessions', ownerToken, { method: 'DELETE' });
    assert(body.ok === true, `revoke sessions: ${JSON.stringify(body.error)}`);
});

// Re-auth after session revocation for cleanup.
//
// DELETE /v1/auth/sessions above revokes every session this OWNER holds, which is what the Security
// tab's "log out everywhere" does, so ownerToken died with agentToken. Only the agent was re-minted
// here, and the cleanup below still used the dead owner credential. That went unnoticed while
// DELETE /v1/owners/:name accepted an agent token; it stopped being invisible when that route gained
// requireOwnerPrincipal() on 2026-08-11, because the cleanup then had to use the owner's own
// credential and the owner's own credential was the revoked one.
await test('Re-auth after session revocation', async () => {
    const timestamp = new Date().toISOString();
    const signature = await signMsg(agentPrivKey, agentGaii + timestamp);
    const { body } = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii: agentGaii, timestamp, signature }),
    });
    assert(body.ok === true, `re-auth: ${JSON.stringify(body.error)}`);
    agentToken = body.data.token;

    const owner = await ownerSignIn(BASE, ownerName, 'E2eTest123!');
    assert(owner.body.ok === true, `owner re-auth: ${JSON.stringify(owner.body.error)}`);
    ownerToken = owner.body.data.token;
});

// ══════════════════════════════════════════════════════════════════
// Cleanup: Cascade delete the test owner
// ══════════════════════════════════════════════════════════════════
console.log('\n--- Cleanup ---');

await test('DELETE /v1/owners/:name — cascade delete owner', async () => {
    const { body } = await authJson(`/v1/owners/${encodeURIComponent(ownerName)}`, ownerToken, { method: 'DELETE' });
    assert(body.ok === true, `cleanup owner: ${JSON.stringify(body.error)}`);
});

await test('DELETE /v1/owners/:name — cascade delete owner2', async () => {
    assert(!!owner2Token, 'owner2 was not registered');
    const { body } = await authJson(`/v1/owners/${encodeURIComponent(owner2Name)}`, owner2Token, { method: 'DELETE' });
    assert(body.ok === true, `cleanup owner2: ${JSON.stringify(body.error)}`);
});

// ─── Summary ───
console.log('\n═══════════════════════════════════════════');
console.log(`Results: ${passed} passed, ${failed} failed, ${passed + failed} total`);
if (failed > 0) {
    console.log('\nFailed tests:');
    for (const f of failures) console.log(`  • ${f}`);
    console.log('');
    process.exit(1);
} else {
    console.log('✅ All profile tab API tests passed!');
}
