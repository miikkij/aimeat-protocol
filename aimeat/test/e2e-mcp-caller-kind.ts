/**
 * @file test/e2e-mcp-caller-kind.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who opens an MCP session (security review portion 16, A1c). The node's MCP endpoint admits
 *   a token only when its subject is an agent this node holds (services/mcp/agent-admission.ts), on the
 *   2025 session code and on the 2026-07-28 code path alike. Seven candidates of the unit review assumed
 *   that an ecosystem app's or a hosted app's token reaches the MCP tools and is taken for an agent there
 *   (F-eda888b78f, F-8dcb7321c5, F-316ea2697c, F-4d5e983c49, F-f204c19119, F-6bbb3a83eb, F-2008761f9d);
 *   this suite holds the fact that decided them not real.
 *
 *   Designed use: the owner's agent holding memory:write-reserved proposes a generation rule change and
 *   an AI policy change over MCP and confirms them, and lists the account's ecosystem apps.
 *   Boundary held: an ecosystem app's token and a hosted app's token are refused at the MCP handshake on
 *   both code paths, while REST answers them as their own kind (OWNER_ONLY on the generation rules).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-mcp-caller-kind
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 16, A1c).
 */
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent } from './helpers/mcp-session.js';
import { appGrantToken } from './helpers/purpose-kit.js';
import { generateKeyPair } from '../src/auth/keypair.js';
import { BASE, assert, finish, json, test } from './helpers/harness.js';

const GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const stamp = Date.now().toString(36).slice(-5);
const RULE = 'people-artistic';
const PAGE = '<!doctype html><html><head><title>kind</title></head><body>kind</body></html>';

console.log('\n=== Who opens an MCP session ===\n');

/** Connect an ecosystem app to `owner` with `scopes` (hello, approve, token) and answer its token. */
async function connectEcoApp(owner: RegisteredOwner, app: string, scopes: string[]): Promise<string> {
    const keys = await generateKeyPair();
    const hello = await json('/v1/ecosystem-apps/hello', {
        method: 'POST',
        body: JSON.stringify({ owner: owner.name, app, display_name: `Desk ${app}`, public_key: keys.publicKey, scopes }),
    });
    assert(hello.status === 200 && hello.body.ok, `hello ${hello.status} ${JSON.stringify(hello.body?.error)}`);
    const ok = await json(`/v1/ecosystem-apps/${hello.body.data.user_code}/approve`, {
        method: 'POST', headers: auth(owner.token), body: JSON.stringify({ action: 'approve', scopes }),
    });
    assert(ok.status === 200 && ok.body.data.status === 'approved', `approve ${ok.status} ${JSON.stringify(ok.body)}`);
    const tok = await json('/v1/ecosystem-apps/token', { method: 'POST', body: JSON.stringify({ device_code: hello.body.data.device_code, grant_type: GRANT }) });
    assert(tok.status === 200 && typeof tok.body.access_token === 'string', `token ${tok.status} ${JSON.stringify(tok.body)}`);
    return tok.body.access_token as string;
}

/** One MCP request on the 2026-07-28 code path (no session): the JSON-RPC answer and the HTTP status. */
async function modernCall(token: string, name: string, args: Record<string, unknown>): Promise<{ status: number; text: string }> {
    const res = await fetch(`${BASE}/v1/mcp`, {
        method: 'POST',
        headers: { ...auth(token), 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2026-07-28' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    return { status: res.status, text: await res.text() };
}

const ruleOn = async (owner: RegisteredOwner): Promise<boolean | null> => {
    const g = await json('/v1/ai/gen-rules', { headers: auth(owner.token) });
    assert(g.status === 200, `the owner reads the rules: ${g.status} ${JSON.stringify(g.body?.error)}`);
    return (g.body.data.rules as Array<{ id: string; on: boolean | null }>).find(r => r.id === RULE)?.on ?? null;
};

let alice: RegisteredOwner;
let admin: McpAgent;
let ecoToken = '';
let appToken = '';

await test('0. setup: an owner, an agent of theirs, an ecosystem app and a hosted app', async () => {
    alice = await registerOwner(BASE, `kind${stamp}`);
    admin = await makeAgent(BASE, alice, ['memory:read', 'memory:write-reserved', 'ai:use', 'account:security'], `kindadm${stamp}`);
    ecoToken = await connectEcoApp(alice, `kinddesk${stamp}`, ['memory:read', 'memory:write-reserved', 'ai:use']);
    appToken = await appGrantToken({ name: alice.name, token: alice.token }, `kind${stamp}.html`, 'memory:read ai:use', PAGE, BASE);
    assert(ecoToken.length > 0 && appToken.length > 0, 'both tokens minted');
});

await test('1. REST answers the ecosystem app as its own kind: OWNER_ONLY on the generation rules, and the rule stays', async () => {
    const before = await ruleOn(alice);
    const viaRest = await json('/v1/ai/gen-rules', { method: 'PUT', headers: auth(ecoToken), body: JSON.stringify({ gen_rules: { rules: { [RULE]: !before } } }) });
    assert(viaRest.status === 403 && viaRest.body.error?.code === 'OWNER_ONLY', `REST: ${viaRest.status} ${JSON.stringify(viaRest.body?.error)}`);
    assert(await ruleOn(alice) === before, 'the rule is unchanged');
});

await test('2. the ecosystem app and the hosted app are refused at the MCP handshake (2025 sessions)', async () => {
    for (const [who, token] of [['the ecosystem app', ecoToken], ['the hosted app', appToken]] as const) {
        let refused = '';
        try { await openSession(BASE, token, `kind-${who}`); } catch (e) { refused = String(e); }
        assert(refused.includes('Agent not found'), `${who} opened an MCP session: ${refused.slice(0, 300)}`);
    }
});

await test('3. the same two are refused on the 2026-07-28 code path, and the rule stays', async () => {
    const before = await ruleOn(alice);
    for (const [who, token] of [['the ecosystem app', ecoToken], ['the hosted app', appToken]] as const) {
        const r = await modernCall(token, 'aimeat_ai_gen_rules_set', { gen_rules: { rules: { [RULE]: !before } } });
        assert(r.status === 401 && r.text.includes('Agent not found'), `${who} on the 2026-07-28 path: ${r.status} ${r.text.slice(0, 300)}`);
    }
    assert(await ruleOn(alice) === before, 'the rule is unchanged');
});

await test('4. the owner\'s agent proposes and confirms both changes over MCP, and lists the apps', async () => {
    const s = await openSession(BASE, admin.token, 'kind-agent');
    const before = await ruleOn(alice);
    const change = { rules: { [RULE]: !before } };
    const p = await callTool(s, 'aimeat_ai_gen_rules_set', { gen_rules: change });
    assert(!p.isError && p.data.mode === 'proposal' && p.data.confirm_token, `proposal ${p.text.slice(0, 300)}`);
    const c = await callTool(s, 'aimeat_ai_gen_rules_set', { gen_rules: change, confirm_token: p.data.confirm_token });
    assert(!c.isError && c.data.mode === 'applied', `confirm ${c.text.slice(0, 300)}`);
    assert(await ruleOn(alice) === !before, 'the rule changed after the agent confirmed');
    const pp = await callTool(s, 'aimeat_ai_policy_set', { policy: { mode: 'open' } });
    assert(!pp.isError && pp.data.confirm_token, `policy proposal ${pp.text.slice(0, 300)}`);
    const list = await callTool(s, 'aimeat_ecosystem_app_list', {});
    assert(!list.isError && JSON.stringify(list.data).includes(`kinddesk${stamp}`), `the agent lists the apps: ${list.text.slice(0, 300)}`);
});

finish();
