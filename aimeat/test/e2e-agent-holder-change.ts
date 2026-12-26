/**
 * @file test/e2e-agent-holder-change.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A move or a migration of an agent ends every credential of the old holder, and the new
 *   holder works at once (services/agent/credential-cut.ts endAgentCredentials, called by
 *   routes/agents-v2/enrolment.ts).
 *
 *   WHAT THIS PROVES (security review portion 18, F-86b592ac49 and coherence C3).
 *   - A move to another connector ends the agent's MCP OAuth grant: the access token minted before it
 *     opens no MCP session (401) and the refresh grant mints nothing. Before the fix the move ended
 *     only the session rows, which an MCP OAuth access token does not have, and the refresh tokens
 *     were never deleted, so an AI connected as the agent on the old machine kept acting as it.
 *   - A move ends the delivery targets the old machine registered: a turn sent to the agent after the
 *     move does not reach the old address, and the owner's list for the agent is empty. Before, every
 *     turn went on to the old machine's address with its token.
 *   - A migration of a v1 agent to a key and a card ends its v1 bearer and its MCP OAuth grant, which
 *     went on working beside the new key.
 *   USE KEPT. The new key mints a token at once and opens an MCP session with it; one new consent
 *   connects the AI again; a delivery target the new holder registers receives the next turn; the
 *   migrated agent signs in with its new key; the published card names the new key.
 *
 *   THIS SUITE OPENS REAL TUNNELS, as e2e-agent-connector-move-stream does: the test is the connector,
 *   on a WebSocket to /v1/connect/tunnel, answering the node's enrolment offer with signed cards.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=agent-holder-change
 * @version-history
 *   2026-12-26 — The waits that prove nothing comes, or how soon it does, keep their time (helpers/whole-wait.ts).
 *   2026-12-16 — Initial (security review portion 18, F-86b592ac49, coherence C3).
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { wholeWait } from './helpers/whole-wait.js';
import {
    openDaemon, keysByAgent, mintWith, tokenOf, until, mcpOauthCredential, mcpInitialize, mcpCall, refreshMcp,
    startWebhook, type McpOauthCredential,
} from './helpers/enrol-daemon.js';

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const ALWAYS = 'hc-always';
const SPAWN_ONLY = 'hc-spawn-only';
const DEF = {
    agent_name: 'placeholder',
    agents: [{ role: 'Walker', goal: 'walk', backstory: 'You walk.', allow_delegation: false, tools: ['memory'] }],
    tasks: [{ id: 'walk', description: 'Walk this: {{ctx.prompt}}', expected_output: 'notes', agent: 'Walker' }],
};

console.log('\n=== A move or a migration ends the old holder\'s credentials, and the new holder works ===\n');

const daemons: { close(): void }[] = [];
const hook = await startWebhook();
let alice!: { name: string; token: string };
let seatToken = '';
const authA = () => ({ Authorization: `Bearer ${alice.token}` });
const gaiiOf = (name: string) => `${name}#${alice.name}@${NODE_ID}`;
const connectorOf = async (id: string) => ((await json('/v1/agents/v2/connectors', { headers: authA() })).body?.data?.connectors as any[] ?? []).find(c => c.id === id);
const targetsOf = async (gaii: string) => (await json(`/v1/agents/v2/push-config?principal=${encodeURIComponent(gaii)}`, { headers: authA() })).body?.data?.push_configs as any[] ?? [];
const memoryStatus = async (token: string) => (await json('/v1/memory?limit=1', { headers: { Authorization: `Bearer ${token}` } })).status;
/** A sibling sends `text` to the agent; answers how many deliveries carrying `token` arrived. */
async function sendAndCount(to: string, text: string, token: string, waitMs: number): Promise<number> {
    const sent = await json('/v1/agents/v2/messages', { method: 'POST', headers: { Authorization: `Bearer ${seatToken}` }, body: JSON.stringify({ to, parts: [{ kind: 'text', text }] }) });
    assert(sent.status === 201, `send ${sent.status}: ${JSON.stringify(sent.body?.error)}`);
    const count = () => hook.received.filter(r => r.body?.token === token && r.body?.message?.parts?.[0]?.text === text).length;
    const end = Date.now() + waitMs;
    while (Date.now() < end && count() === 0) await new Promise(r => setTimeout(r, 100));
    return count();
}

try {
    await test('setup: alice with two connectors and a key-and-card agent on the first', async () => {
        const a = await registerOwner(BASE, `alicehc${Date.now().toString(36)}`);
        alice = { name: a.name, token: a.token };
        const seatAlways = await makeAgent(BASE, alice, ['*'], 'hc-seat-always');
        seatToken = seatAlways.token;
        const seatSpawn = await makeAgent(BASE, alice, ['*'], 'hc-seat-spawn');
        daemons.push(await openDaemon(BASE, seatAlways.token, { owner: alice.name, nodeId: NODE_ID, installId: ALWAYS, installName: 'Kone A', runModes: 'spawn,resident' }));
        daemons.push(await openDaemon(BASE, seatSpawn.token, { owner: alice.name, nodeId: NODE_ID, installId: SPAWN_ONLY, installName: 'Kone B', runModes: 'spawn' }));
        await until('both connectors to be listed', async () => !!(await connectorOf(ALWAYS)) && !!(await connectorOf(SPAWN_ONLY)));
        const p = await json('/v1/agents/v2/agent-proposals', {
            method: 'POST', headers: authA(),
            body: JSON.stringify({ name: 'roamer', purpose: 'Walks between machines and keeps notes.', scopes: ['memory:read', 'agent:write', 'messages:read'], crew_def: DEF, connector: ALWAYS, run_mode: 'spawn' }),
        });
        assert(p.status === 201, `propose ${p.status}: ${JSON.stringify(p.body?.error)}`);
        const r = await json(`/v1/agents/v2/agent-proposals/${p.body.data.proposal.id}/approve`, { method: 'POST', headers: authA(), body: '{}' });
        assert(r.status === 200 && r.body.data.attached === true, `approve ${r.status}: ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
        assert(keysByAgent.has('roamer'), 'the first connector enrolled roamer with a key of its own');
    });

    let oldOauth!: McpOauthCredential;
    let keyBefore = '';
    await test('before the move: roamer\'s MCP OAuth grant works and its delivery target on the first machine hears its turns', async () => {
        const gaii = gaiiOf('roamer');
        oldOauth = await mcpOauthCredential(BASE, alice.token, gaii);
        const init = await mcpInitialize(BASE, oldOauth.accessToken, 'hc-old');
        assert(init.status === 200, `the MCP OAuth bearer opens a session before the move: ${init.status}`);
        const token = tokenOf(await mintWith(BASE, NODE_ID, gaii, keysByAgent.get('roamer')!));
        assert(typeof token === 'string', 'roamer\'s key mints a token');
        const put = await json('/v1/agents/v2/push-config', { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ url: hook.url, token: 'machine-a' }) });
        assert(put.status === 201, `roamer registers its delivery target: ${put.status} ${JSON.stringify(put.body?.error)}`);
        assert((await targetsOf(gaii)).length === 1, 'the owner sees the one target');
        assert(await sendAndCount(gaii, 'before the move', 'machine-a', 5000) === 1, 'a turn reaches the first machine\'s address');
        keyBefore = keysByAgent.get('roamer')!.kid;
    });

    await test('a move to the second connector ends the MCP OAuth access token and its refresh grant', async () => {
        const moved = await json('/v1/agents/v2/agents/roamer/move', { method: 'POST', headers: authA(), body: JSON.stringify({ install_id: SPAWN_ONLY }) });
        assert(moved.status === 200, `move ${moved.status}: ${JSON.stringify(moved.body?.error)}`);
        assert(keysByAgent.get('roamer')!.kid !== keyBefore, 'the second connector made a key of its own');
        const init = await mcpInitialize(BASE, oldOauth.accessToken, 'hc-old-after');
        assert(init.status === 401, `the MCP OAuth bearer minted before the move must be refused, got ${init.status}`);
        const refreshed = await refreshMcp(BASE, oldOauth);
        assert(refreshed.status === 400 && refreshed.body?.error === 'invalid_grant', `the refresh grant must mint nothing, got ${refreshed.status}: ${JSON.stringify(refreshed.body)}`);
        // Read: the agent is on the second connector, and the refusals changed nothing else.
        assert(((await connectorOf(SPAWN_ONLY))?.agents as string[] ?? []).includes('roamer'), 'the second connector lists roamer');
    });

    await test('a move ends the delivery targets the first machine registered: a turn no longer reaches its address', async () => {
        const gaii = gaiiOf('roamer');
        assert((await targetsOf(gaii)).length === 0, `the owner sees no target left for roamer, got ${JSON.stringify(await targetsOf(gaii))}`);
        assert(await wholeWait(() => sendAndCount(gaii, 'after the move', 'machine-a', 1500)) === 0, 'a turn sent after the move must not reach the first machine\'s address');
    });

    await test('use kept: the new key mints at once, opens an MCP session, and one new consent connects the AI again', async () => {
        const gaii = gaiiOf('roamer');
        const minted = await mintWith(BASE, NODE_ID, gaii, keysByAgent.get('roamer')!);
        const token = tokenOf(minted);
        assert(minted.status === 200 && typeof token === 'string', `the new key mints: ${minted.status} ${JSON.stringify(minted.body?.error)}`);
        const init = await mcpInitialize(BASE, token!, 'hc-new');
        assert(init.status === 200 && typeof init.sessionId === 'string', `the new token opens an MCP session: ${init.status}`);
        const call = await mcpCall(BASE, token!, 'tools/call', { name: 'aimeat_memory_list', arguments: {} }, init.sessionId!);
        assert(call.status === 200 && call.body?.result?.isError !== true, `a tool call on it works: ${call.status} ${JSON.stringify(call.body?.result ?? call.body)}`);
        const again = await mcpOauthCredential(BASE, alice.token, gaii);
        const reinit = await mcpInitialize(BASE, again.accessToken, 'hc-reconsent');
        assert(reinit.status === 200, `one new consent connects the AI again: ${reinit.status}`);
        const card = await json(`/v1/agents/${encodeURIComponent(gaii)}/jwks.json`);
        assert(card.status === 200 && card.body?.keys?.[0]?.x === keysByAgent.get('roamer')!.publicKey, `the published key is the new one: ${card.status}`);
    });

    await test('use kept: a delivery target the new holder registers hears the next turn', async () => {
        const gaii = gaiiOf('roamer');
        const token = tokenOf(await mintWith(BASE, NODE_ID, gaii, keysByAgent.get('roamer')!))!;
        const put = await json('/v1/agents/v2/push-config', { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ url: hook.url, token: 'machine-b' }) });
        assert(put.status === 201, `the new holder registers its target: ${put.status} ${JSON.stringify(put.body?.error)}`);
        const listed = await targetsOf(gaii);
        assert(listed.length === 1 && listed[0].token === 'machine-b', `the owner sees the new target: ${JSON.stringify(listed)}`);
        assert(await sendAndCount(gaii, 'to the new machine', 'machine-b', 5000) === 1, 'a turn reaches the new holder\'s address');
    });

    let veteran!: { gaii: string; token: string };
    let veteranOauth!: McpOauthCredential;
    await test('a migration of a v1 agent ends its v1 bearer and its MCP OAuth grant', async () => {
        const v = await makeAgent(BASE, alice, ['memory:read'], 'hc-veteran');
        veteran = { gaii: v.gaii, token: v.token };
        veteranOauth = await mcpOauthCredential(BASE, alice.token, v.gaii);
        assert(await memoryStatus(v.token) === 200, 'the v1 bearer works before the migration');
        assert((await mcpInitialize(BASE, veteranOauth.accessToken, 'hc-vet-old')).status === 200, 'and so does the MCP OAuth bearer');
        const r = await json('/v1/agents/v2/migrate', { method: 'POST', headers: authA(), body: JSON.stringify({ agents: ['hc-veteran'], install_id: ALWAYS }) });
        assert(r.status === 200 && (r.body.data.moved as string[]).includes('hc-veteran'), `migrate ${r.status}: ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
        const old = await json('/v1/memory?limit=1', { headers: { Authorization: `Bearer ${v.token}` } });
        expectRefusal(old, 401);
        const init = await mcpInitialize(BASE, veteranOauth.accessToken, 'hc-vet-after');
        assert(init.status === 401, `the MCP OAuth bearer minted before the migration must be refused, got ${init.status}`);
        const refreshed = await refreshMcp(BASE, veteranOauth);
        assert(refreshed.status === 400 && refreshed.body?.error === 'invalid_grant', `the refresh grant must mint nothing, got ${refreshed.status}`);
        // Read: the agent is a key-and-card agent now.
        const list = await json('/v1/agents?include=credentials', { headers: authA() });
        const row = (list.body.data.agents as any[]).find(x => x.name === 'hc-veteran');
        assert(row?.identity_version === 2 && row.credential.state === 'ok', `migrated and able to sign in: ${JSON.stringify(row?.credential)}`);
    });

    await test('use kept: the migrated agent signs in with its new key, and one new consent connects the AI again', async () => {
        const minted = await mintWith(BASE, NODE_ID, veteran.gaii, keysByAgent.get('hc-veteran')!);
        const token = tokenOf(minted);
        assert(minted.status === 200 && typeof token === 'string', `the new key mints: ${minted.status} ${JSON.stringify(minted.body?.error)}`);
        assert(await memoryStatus(token!) === 200, 'the new token works at once');
        const again = await mcpOauthCredential(BASE, alice.token, veteran.gaii);
        assert((await mcpInitialize(BASE, again.accessToken, 'hc-vet-new')).status === 200, 'one new consent connects the AI again');
    });
} finally {
    for (const d of daemons) d.close();
    await hook.stop();
}

finish();
