/**
 * @file test/e2e-capability-reader-view.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for what the capability registry answers somebody who does not own an entry, over
 *   REST and the node MCP (security review portion 33).
 *
 *   WHAT THIS PROVES. Another person's agent reads an entry in its public form; a list without an
 *   account holds published entries only and at most 100 a page; a telemetry ping on a hidden
 *   entry is not counted; an id the node keeps for its own entries is refused on
 *   both surfaces; an entry an agent made is managed by its owner; and what a person left in the
 *   registry is in their export and goes with their account.
 *
 *   AND WHAT STAYS. The owner and the owner's agent read the whole record, another person vouches for
 *   and counts an entry they may read, and the agent still manages what it made.
 * @usage
 *   pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-capability-reader-view
 * @version-history
 *   2026-12-24 — A write on a hidden entry is a 404 on REST and MCP, and the owner's agent changes and
 *     removes an entry the owner made with no approval.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 33).
 */
import { assert, BASE, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'TestAdminPw123!';

/** One request as the holder of a token (none = without an account), with the answer also as one string. */
async function call(path: string, token = '', opts: RequestInit = {}) {
    const res = await json(path, { ...opts, headers: token ? { Authorization: `Bearer ${token}` } : {} });
    return { ...res, text: JSON.stringify(res.body) };
}
const send = (method: string, path: string, token: string, body: unknown = {}) => call(path, token, { method, body: JSON.stringify(body) });

const suffix = Math.random().toString(36).slice(2, 8);
const alice = { name: `capview-a-${suffix}`, token: '' };
const bob = { name: `capview-b-${suffix}`, token: '' };
const operator = { name: `capview-op-${suffix}`, token: '' };
const sharedId = `capview-shared-${suffix}`;
const draftId = `capview-draft-${suffix}`;
const byAgentId = `capview-by-agent-${suffix}`;
let aliceAgent: McpSession;
let aliceAgentToken = '';
let bobAgent: McpSession;

const read = async (id: string, token = '') => (await call(`/v1/capabilities/${encodeURIComponent(id)}`, token));

console.log('\n=== What the capability registry answers a reader ===\n');

await test('Setup: two owners with an agent each, an operator, a published entry and a draft', async () => {
    alice.token = (await registerOwner(BASE, alice.name)).token;
    bob.token = (await registerOwner(BASE, bob.name)).token;
    operator.token = (await setupOperator(BASE, ADMIN_PW, operator.name)).token;
    const a = await makeAgent(BASE, alice, ['work:request', 'capability:write']);
    aliceAgentToken = a.token;
    aliceAgent = await openSession(BASE, a.token, 'capview-alice-agent');
    bobAgent = await openSession(BASE, (await makeAgent(BASE, bob, ['work:request', 'capability:write'])).token, 'capview-bob-agent');
    // 'owner' is the word that opens an entry to signed-in accounts on this self_only node.
    for (const [id, status] of [[sharedId, 'active'], [draftId, 'draft']]) {
        const made = await send('POST', '/v1/capabilities', alice.token, { id, name: id, summary: 'reader view fixture', visibility: 'owner', status, callable: true });
        assert(made.status === 201 && made.body.data?.status === status, `${id}: ${made.status} ${JSON.stringify(made.body.error ?? made.body.data?.status)}`);
    }
});

await test('the text of a failed call is read by the owner\'s side, and not by another person\'s agent, on REST and MCP', async () => {
    // The entry has no webhook to call, so every call of it fails with the node's own text.
    expectRefusal(await send('POST', `/v1/capabilities/${sharedId}/invoke`, alice.token, { input: { q: 'x' } }), 500, 'NO_WEBHOOK');
    const own = await callTool(aliceAgent, 'aimeat_capabilities_get', { id: sharedId });
    assert(!own.isError && own.data?.stats?.lastError === 'Webhook URL not configured', `the owner's agent reads it: ${own.text.slice(0, 200)}`);
    const over = await callTool(bobAgent, 'aimeat_capabilities_get', { id: sharedId });
    assert(!over.isError && over.data?.id === sharedId && over.data?.stats?.errorCount === 1, `another agent reads the entry: ${over.text.slice(0, 200)}`);
    assert(over.data.stats.lastError === null && over.data.has_webhook === false && !over.text.includes('not configured'), `the public form over MCP: ${over.text.slice(0, 400)}`);
    const rest = await read(sharedId, bob.token);
    assert(rest.status === 200 && rest.body.data.has_webhook === false && !rest.text.includes('not configured'), `the public form over REST: ${rest.text.slice(0, 400)}`);
});

await test('a text that the owner reports itself is read by everybody who reads the entry', async () => {
    const ping = await send('POST', `/v1/capabilities/${sharedId}/telemetry`, alice.token, { status: 'error', error: 'closed until noon' });
    assert(ping.status === 204, `the owner's report: ${ping.status}`);
    const over = await callTool(bobAgent, 'aimeat_capabilities_get', { id: sharedId });
    assert(!over.isError && over.data?.stats?.lastError === 'closed until noon', `another agent reads the owner's words: ${over.text.slice(0, 200)}`);
});

await test('a list without an account holds published entries only, at most 100 a page', async () => {
    const pub = `capview-public-${suffix}`;
    const made = await send('POST', '/v1/capabilities', operator.token, { id: pub, name: pub, summary: 'public', visibility: 'public', status: 'draft' });
    assert(made.status === 201, `the operator's public draft: ${made.status} ${JSON.stringify(made.body.error)}`);
    const drafts = await call('/v1/capabilities?status=draft&per_page=1000000');
    assert(drafts.status === 200 && drafts.body.data.capabilities.length === 0, `drafts listed without an account: ${drafts.text.slice(0, 200)}`);
    const live = await send('PUT', `/v1/capabilities/${pub}`, operator.token, { status: 'active' });
    assert(live.status === 200, `publish: ${live.status}`);
    const all = await call(`/v1/capabilities?search=${pub}&per_page=1000000`);
    assert(all.status === 200 && all.body.data.capabilities.map((c: any) => c.id).join() === pub, `the published entry is listed: ${all.text.slice(0, 200)}`);
    const page = await call('/v1/capabilities?per_page=1000000');
    assert(page.status === 200 && page.body.data.capabilities.length <= 100, `a page of ${page.body.data?.capabilities?.length}`);
});

await test('a write on a hidden entry answers as a missing id does, on REST and MCP, and changes nothing', async () => {
    const ping = await send('POST', `/v1/capabilities/${draftId}/telemetry`, bob.token, { status: 'success' });
    expectRefusal(ping, 404, 'NOT_FOUND');
    expectRefusal(await send('PUT', `/v1/capabilities/${draftId}`, bob.token, { summary: 'taken' }), 404, 'NOT_FOUND');
    expectRefusal(await send('DELETE', `/v1/capabilities/${draftId}`, bob.token), 404, 'NOT_FOUND');
    expectRefusal(await send('POST', `/v1/capabilities/${draftId}/vouch`, bob.token, {}), 404, 'NOT_FOUND');
    expectRefusal(await send('DELETE', `/v1/capabilities/${draftId}/vouch`, bob.token), 404, 'NOT_FOUND');
    for (const [tool, args] of [['update', { summary: 'taken' }], ['delete', {}], ['vouch', {}]] as const) {
        const hidden = await callTool(bobAgent, `aimeat_capabilities_${tool}`, { id: draftId, ...args });
        const missing = await callTool(bobAgent, `aimeat_capabilities_${tool}`, { id: `no-such-${suffix}`, ...args });
        assert(hidden.isError && missing.isError && hidden.text === missing.text && /NOT_FOUND/.test(hidden.text), `MCP ${tool}: ${hidden.text.slice(0, 200)} / ${missing.text.slice(0, 200)}`);
    }
    expectRefusal(await send('POST', `/v1/capabilities/no-such-${suffix}/telemetry`, bob.token, { status: 'success' }), 404, 'NOT_FOUND');
    const own = await read(draftId, alice.token);
    assert(own.status === 200 && own.body.data.stats.totalInvocations === 0 && own.body.data.summary !== 'taken' && own.body.data.trust.vouchCount === 0, `the draft is untouched: ${own.text.slice(0, 300)}`);
});

await test('an id the node keeps for its own entries is refused on REST and MCP, and nothing is stored', async () => {
    const id = `ext:${alice.name}-weather:go`;
    expectRefusal(await send('POST', '/v1/capabilities', bob.token, { id, name: 'planted', summary: 's', visibility: 'private' }), 400, 'INVALID_INPUT');
    const m = await callTool(bobAgent, 'aimeat_capabilities_create', { id, name: 'planted', summary: 's', visibility: 'private' });
    assert(m.isError && /belongs to the entry this node makes/.test(m.text), `MCP: ${m.text.slice(0, 200)}`);
    assert((await read(id, operator.token)).status === 404, 'an entry was stored under the id');
});

await test('an entry an agent made is changed and removed by its owner, and not by another person', async () => {
    const made = await callTool(aliceAgent, 'aimeat_capabilities_create', { id: byAgentId, name: 'By the agent', summary: 'made over MCP', visibility: 'private', callable: false });
    assert(!made.isError, `create: ${made.text.slice(0, 200)}`);
    // The MCP tool has no word for "signed-in accounts here"; the owner opens the entry over REST.
    const opened = await send('PUT', `/v1/capabilities/${byAgentId}`, alice.token, { visibility: 'owner', status: 'active' });
    assert(opened.status === 200, `the owner opens it: ${opened.status} ${JSON.stringify(opened.body.error)}`);
    expectRefusal(await send('PUT', `/v1/capabilities/${byAgentId}`, bob.token, { summary: 'taken' }), 403, 'FORBIDDEN');
    assert((await read(byAgentId, alice.token)).body.data.summary === 'made over MCP', 'the refused change was stored');
    const mine = await send('PUT', `/v1/capabilities/${byAgentId}`, alice.token, { summary: 'the owner says' });
    assert(mine.status === 200, `the owner's change: ${mine.status} ${JSON.stringify(mine.body.error)}`);
    const seen = await callTool(aliceAgent, 'aimeat_capabilities_get', { id: byAgentId });
    assert(seen.data?.summary === 'the owner says', `the agent reads it: ${seen.text.slice(0, 200)}`);
    const again = await send('PUT', `/v1/capabilities/${byAgentId}`, aliceAgentToken, { summary: 'the agent says' });
    assert(again.status === 200, `the agent still manages it: ${again.status}`);
    const gone = await send('DELETE', `/v1/capabilities/${byAgentId}`, alice.token);
    assert(gone.status === 200 && (await read(byAgentId, alice.token)).status === 404, `the owner removes it: ${gone.status}`);
});

await test('the owner\'s agent changes and removes an entry the owner made, on REST and MCP, with no approval', async () => {
    for (const [id, over] of [[`capview-own-a-${suffix}`, 'rest'], [`capview-own-b-${suffix}`, 'mcp']] as const) {
        const made = await send('POST', '/v1/capabilities', alice.token, { id, name: id, summary: 'made by the owner', visibility: 'private' });
        assert(made.status === 201, `create: ${made.status} ${JSON.stringify(made.body.error)}`);
        if (over === 'rest') {
            const put = await send('PUT', `/v1/capabilities/${id}`, aliceAgentToken, { summary: 'the agent says' });
            assert(put.status === 200, `the agent's change: ${put.status} ${JSON.stringify(put.body.error)}`);
        } else {
            const put = await callTool(aliceAgent, 'aimeat_capabilities_update', { id, summary: 'the agent says' });
            assert(!put.isError, `the agent's change over MCP: ${put.text.slice(0, 200)}`);
        }
        const own = await read(id, alice.token);
        assert(own.body.data?.summary === 'the agent says' && !String(own.body.data?.ownerGhii).includes('#'), `the owner reads it, still theirs: ${own.text.slice(0, 300)}`);
        if (over === 'rest') {
            const gone = await send('DELETE', `/v1/capabilities/${id}`, aliceAgentToken);
            assert(gone.status === 200, `the agent removes it: ${gone.status} ${JSON.stringify(gone.body.error)}`);
            assert((await read(id, alice.token)).status === 404, 'the entry is still there');
        } else {
            const gone = await callTool(aliceAgent, 'aimeat_capabilities_delete', { id });
            assert(!gone.isError, `the agent removes it over MCP: ${gone.text.slice(0, 200)}`);
            assert((await read(id, alice.token)).status === 404, 'the entry is still there after the MCP removal');
        }
    }
});

await test('a vouch and a call are in the person\'s export, and leave with the account', async () => {
    const vouch = await callTool(bobAgent, 'aimeat_capabilities_vouch', { id: sharedId, comment: `good work ${suffix}` });
    assert(!vouch.isError, `vouch: ${vouch.text.slice(0, 200)}`);
    const kept = await callTool(bobAgent, 'aimeat_capabilities_create', { id: `capview-bobs-${suffix}`, name: 'Bob\'s', summary: 'by bob\'s agent', visibility: 'private', callable: false });
    assert(!kept.isError, `create: ${kept.text.slice(0, 200)}`);
    assert((await read(sharedId, alice.token)).body.data.trust.vouchCount === 1, 'the vouch is counted');
    const out = await call(`/v1/owners/${bob.name}/export`, bob.token);
    assert(out.status === 200 && out.text.includes(`good work ${suffix}`) && out.text.includes(`capview-bobs-${suffix}`), `the export: ${out.status} ${out.text.length}`);
    const mine = await call(`/v1/owners/${alice.name}/export`, alice.token);
    assert(mine.status === 200 && !mine.text.includes(`good work ${suffix}`), 'bob\'s vouch is in alice\'s export');
    const erased = await send('DELETE', `/v1/owners/${bob.name}`, bob.token);
    assert(erased.status === 200, `erase: ${erased.status} ${JSON.stringify(erased.body.error)}`);
    const after = await read(sharedId, alice.token);
    assert(after.status === 200 && after.body.data.trust.vouchCount === 0, `the entry stays without the vouch: ${after.text.slice(0, 200)}`);
    assert((await read(`capview-bobs-${suffix}`, operator.token)).status === 404, 'the entry of the erased account\'s agent stayed');
});

await test('Cleanup', async () => {
    for (const p of [alice, operator]) {
        const r = await send('DELETE', `/v1/owners/${p.name}`, p.token);
        assert(r.status === 200, `${p.name}: ${r.status}`);
    }
});

finish();
