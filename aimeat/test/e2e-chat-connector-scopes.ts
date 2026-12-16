/**
 * @file e2e-chat-connector-scopes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for what a chat connector's agent may do, made the way the MCP consent page
 *   (public/oauth-consent.html) makes it: a public client registered as "Claude" with claude.ai's
 *   callback, a new agent in the workstation mode (POST /v1/agents), the preselected level saved before
 *   the code is issued (PATCH /v1/agents/:name/scopes with workAccessFor, the page's own function from
 *   scope-model.js), the owner's consent with PKCE, the code exchanged.
 *
 *   Happy path: over MCP with that token the agent declares how a text was made (ai_provenance, which
 *   the write tools ask for), writes into the owner's own memory (owner_scope, which the packages'
 *   skills use), and its `home.welcome` acknowledgement ends the owner's welcome on GET /v1/home/state.
 *
 *   Failure mode: an agent left on the shipped default list (config.ts SHIPPED_DEFAULT_AGENT_SCOPES), as
 *   a client that skips the page's level step leaves it, is refused SCOPE_DENIED for both words and the
 *   refusal names the word.
 * @usage
 *   cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx \
 *     test/run-e2e-ci.ts --test=e2e-chat-connector-scopes
 * @version-history
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-15 — Rule 2b: 5 reads both refused writes back as absent.
 *   v1.0.0 — 2026-12-13 — Initial (wish-claude-chatin-liittimen-agentti-saa-oikeudet-joita-ty-kalut-).
 */
import { BASE, test, assert, json, finish } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { authorizeParams, mcpPkce, tokenParams } from './helpers/mcp-oauth-pkce.js';
// @ts-expect-error a browser module under public/ with no declaration file
import { workAccessFor } from '../public/views/profile/agents/scope-model.js';
import { SHIPPED_DEFAULT_AGENT_SCOPES } from '../src/config.js';

const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const stamp = Date.now().toString(36).slice(-6);
const short = (v: unknown) => JSON.stringify(v).slice(0, 300);
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

let owner: RegisteredOwner;
let clientId = '';

/** The agent and its MCP token, made as the consent page makes them; `level` false skips the level step. */
async function connect(name: string, level: boolean): Promise<{ gaii: string; token: string; scopes: string[] }> {
    const made = await json('/v1/agents', {
        method: 'POST', headers: bearer(owner.token),
        body: JSON.stringify({ name, owner: owner.name, display_name: 'Claude', mode: 'workstation' }),
    });
    assert(made.status === 201, `create: ${made.status} ${short(made.body)}`);
    const gaii = made.body.data.agent.gaii as string;
    // The test node gives a new agent `*`; a shipped node gives SHIPPED_DEFAULT_AGENT_SCOPES, and a
    // store place the words its tools ask. The skipped level step is held to the shipped list.
    const scopes = level ? workAccessFor(made.body.data.agent.scopes) : SHIPPED_DEFAULT_AGENT_SCOPES.split(',');
    const saved = await json(`/v1/agents/${name}/scopes`, { method: 'PATCH', headers: bearer(owner.token), body: JSON.stringify({ scopes }) });
    assert(saved.status === 200, `level: ${saved.status} ${short(saved.body)}`);
    const pkce = mcpPkce(BASE);
    const consent = await json('/v1/mcp/authorize-consent', {
        method: 'POST',
        body: JSON.stringify({ client_id: clientId, client_name: 'Claude', redirect_uri: CALLBACK, state: 's', gaii, owner_token: owner.token, ...authorizeParams(pkce) }),
    });
    assert(consent.status === 200 && consent.body.redirect_url, `consent: ${consent.status} ${short(consent.body)}`);
    const code = new URL(consent.body.redirect_url).searchParams.get('code');
    const tok = await json('/v1/mcp/token', {
        method: 'POST',
        body: JSON.stringify({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: CALLBACK, ...tokenParams(pkce) }),
    });
    assert(tok.status === 200 && tok.body.access_token, `token: ${tok.status} ${short(tok.body)}`);
    const agent = (await json(`/v1/agents?owner=${owner.name}`, { headers: bearer(owner.token) })).body.data;
    const rec = (agent.agents ?? agent).find((a: any) => a.gaii === gaii);
    return { gaii, token: tok.body.access_token, scopes: rec?.default_scopes ?? [] };
}

console.log('\n=== Chat connector scopes E2E (the consent page\'s agent saves as the person) ===\n');

let chat: McpSession;
let chatGaii = '';
let bare: McpSession;

await test('setup: an owner and a public client registered as Claude with claude.ai\'s callback', async () => {
    await registerOwner(BASE, `ccsop${stamp}`); // the first owner is the operator
    owner = await registerOwner(BASE, `ccs${stamp}`);
    const reg = await json('/v1/mcp/register', {
        method: 'POST',
        body: JSON.stringify({ client_name: 'Claude', redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none' }),
    });
    assert(reg.status === 201 && typeof reg.body.client_id === 'string', `register: ${reg.status} ${short(reg.body)}`);
    clientId = reg.body.client_id;
});

await test('1. the agent the consent page makes holds both words, and its token reaches MCP', async () => {
    const c = await connect(`claude-${stamp}`, true);
    assert(c.scopes.includes('provenance:write') && c.scopes.includes('memory:write-as-owner'), `both words: ${short(c.scopes)}`);
    chat = await openSession(BASE, c.token, 'chat-connector');
    chatGaii = c.gaii;
});

await test('2. it says the person wrote the text, and the record carries that', async () => {
    const r = await callTool(chat, 'aimeat_memory_write', {
        key: `notes.ccs.${stamp}`, value: { text: 'Written by the person' }, ai_provenance: { level: 'original' },
    });
    assert(!r.isError, `refused: ${r.text.slice(0, 300)}`);
    assert(r.data?.ai_provenance?.record?.level === 'original', `the record says a person wrote it: ${r.text.slice(0, 300)}`);
});

await test('3. it writes into the owner\'s own memory, and the owner reads it as theirs', async () => {
    const key = `progress.ccs.${stamp}`;
    const r = await callTool(chat, 'aimeat_memory_write', { key, value: { step: 1 }, owner_scope: true });
    assert(!r.isError, `refused: ${r.text.slice(0, 300)}`);
    const read = await json(`/v1/memory/${encodeURIComponent(key)}`, { headers: bearer(owner.token) });
    assert(read.status === 200 && read.body.data?.value?.step === 1, `owner reads it: ${read.status} ${short(read.body)}`);
});

await test('4. its home.welcome acknowledgement ends the owner\'s welcome', async () => {
    const before = await json('/v1/home/state', { headers: bearer(owner.token) });
    assert(before.body.data?.state?.welcome?.open === true, `open first: ${short(before.body.data?.state?.welcome)}`);
    const r = await callTool(chat, 'aimeat_memory_write', {
        key: 'home.welcome', value: { acknowledged: true, acknowledged_at: new Date().toISOString() }, owner_scope: true,
    });
    assert(!r.isError, `refused: ${r.text.slice(0, 300)}`);
    const after = await json('/v1/home/state', { headers: bearer(owner.token) });
    const w = after.body.data?.state?.welcome;
    assert(w?.open === false, `closed: ${short(w)}`);
    // Written with owner_scope, the record is the owner's own, not the agent's.
    assert(w.acknowledgedBy === owner.ghii && w.acknowledgedBy !== chatGaii, `the owner's own record: ${short(w)}`);
});

await test('5. an agent left on the node defaults is refused both words, naming each', async () => {
    const c = await connect(`claude-bare-${stamp}`, false);
    assert(!c.scopes.includes('provenance:write') && !c.scopes.includes('memory:write-as-owner'), `defaults hold neither: ${short(c.scopes)}`);
    bare = await openSession(BASE, c.token, 'chat-connector-bare');
    const prov = await callTool(bare, 'aimeat_memory_write', { key: `notes.bare.${stamp}`, value: 'x', ai_provenance: { level: 'original' } });
    assert(prov.isError && prov.text.includes('provenance:write'), `refused naming provenance:write: ${prov.text.slice(0, 300)}`);
    const own = await callTool(bare, 'aimeat_memory_write', { key: `progress.bare.${stamp}`, value: 1, owner_scope: true });
    assert(own.isError && own.text.includes('memory:write-as-owner'), `refused naming memory:write-as-owner: ${own.text.slice(0, 300)}`);
    const ownRead = await json(`/v1/memory/${encodeURIComponent(`progress.bare.${stamp}`)}?owner_scope=true`, { headers: bearer(owner.token) });
    assert(ownRead.status === 404, `the refused owner-scope write is in the owner's memory: ${ownRead.status}`);
    const provRead = await callTool(bare, 'aimeat_memory_read', { key: `notes.bare.${stamp}` });
    assert(provRead.isError || !provRead.text.includes('"x"'), `the refused provenance write was stored: ${provRead.text.slice(0, 200)}`);
});

await test('cleanup: the owner this suite made is gone', async () => {
    const r = await json(`/v1/owners/${owner.name}`, { method: 'DELETE', headers: bearer(owner.token) });
    assert(r.status === 200, `delete: ${r.status} ${short(r.body)}`);
});

finish();
